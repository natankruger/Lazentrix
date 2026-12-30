use fs2::FileExt;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::{fs::{self, File, OpenOptions}, io::Write, path::{Path, PathBuf}, time::{SystemTime, UNIX_EPOCH}};

#[derive(Debug, Serialize)]
pub struct LibraryError { code: &'static str, message: String }
type Result<T> = std::result::Result<T, LibraryError>;
fn error(code: &'static str, message: impl Into<String>) -> LibraryError { LibraryError { code, message: message.into() } }
fn invalid() -> LibraryError { error("invalid", "Biblioteca de materiais inválida. Os dados foram preservados.") }
fn io_error(e: impl std::fmt::Display) -> LibraryError { error("io", format!("Não foi possível acessar a biblioteca de materiais: {e}")) }

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MaterialLibrary {
    schema_version: u64,
    revision: u64,
    presets: Vec<Value>,
    migrated_sources: Vec<String>,
    #[serde(flatten)]
    extra: Map<String, Value>,
}
impl Default for MaterialLibrary {
    fn default() -> Self { Self { schema_version: 1, revision: 0, presets: vec![], migrated_sources: vec![], extra: Map::new() } }
}

#[derive(Serialize)]
pub struct LibraryResponse { library: MaterialLibrary, warning: Option<String> }
#[derive(Deserialize)]
pub struct MigrationSource { source: String, presets: Vec<Value> }

fn normalize_preset(mut value: Value) -> Result<Value> {
    let item = value.as_object_mut().ok_or_else(invalid)?;
    for key in ["id", "material"] {
        if item.get(key).and_then(Value::as_str).is_none_or(|s| s.trim().is_empty()) { return Err(invalid()); }
    }
    let operation = item.get("operation").and_then(Value::as_str).ok_or_else(invalid)?.to_string();
    if !["line", "fill", "image"].contains(&operation.as_str()) { return Err(invalid()); }
    item.entry("description").or_insert(json!(""));
    item.entry("updatedAt").or_insert(json!(""));
    item.entry("thicknessMm").or_insert(Value::Null);
    if !item["description"].is_string() || !item["updatedAt"].is_string() { return Err(invalid()); }
    if !item["thicknessMm"].is_null() && item["thicknessMm"].as_f64().is_none_or(|n| !n.is_finite() || n < 0.) { return Err(invalid()); }
    let settings = item.get_mut("settings").and_then(Value::as_object_mut).ok_or_else(invalid)?;
    let defaults = json!({"feedRate": if operation == "line" {1200} else {1500}, "minPowerPct":0,
        "maxPowerPct":if operation == "line" {100} else {80}, "passes":1, "lineSpacing":0.1, "linesPerMm":10,
        "dpi":254, "dither":false, "conversionTool":if operation == "image" {"scanline"} else {"vector"},
        "ditherAlgorithm":"floyd-steinberg", "scanDirection":"horizontal"});
    for (key, value) in defaults.as_object().unwrap() { settings.entry(key.clone()).or_insert(value.clone()); }
    for key in ["feedRate", "passes", "lineSpacing", "linesPerMm", "dpi"] {
        if settings[key].as_f64().is_none_or(|n| !n.is_finite() || n <= 0.) { return Err(invalid()); }
    }
    if settings["passes"].as_f64().unwrap().fract() != 0. { return Err(invalid()); }
    for key in ["minPowerPct", "maxPowerPct"] {
        if settings[key].as_f64().is_none_or(|n| !n.is_finite() || !(0. ..=100.).contains(&n)) { return Err(invalid()); }
    }
    if let Some(mode) = settings.get("laserMode") {
        if mode != "dynamic" && mode != "constant" { return Err(invalid()); }
        if mode == "dynamic" && settings["minPowerPct"].as_f64() > settings["maxPowerPct"].as_f64() { return Err(invalid()); }
    }
    if !settings["dither"].is_boolean() { return Err(invalid()); }
    for (key, allowed) in [
        ("conversionTool", &["scanline", "dither", "crosshatch", "vector"][..]),
        ("ditherAlgorithm", &["floyd-steinberg", "atkinson", "stucki", "jarvis"][..]),
        ("scanDirection", &["horizontal", "vertical", "crosshatch"][..]),
    ] {
        if settings[key].as_str().is_none_or(|v| !allowed.contains(&v)) { return Err(invalid()); }
    }
    Ok(value)
}

fn parse_library(bytes: &[u8]) -> Result<MaterialLibrary> {
    let value: Value = serde_json::from_slice(bytes).map_err(|_| invalid())?;
    if value.get("schemaVersion").and_then(Value::as_f64).is_some_and(|version| version > 1.) {
        return Err(error("unsupported", "Esta biblioteca foi criada por uma versão mais nova. Atualize o aplicativo; os dados foram preservados."));
    }
    let version = value.get("schemaVersion").and_then(Value::as_u64).ok_or_else(invalid)?;
    if version != 1 { return Err(invalid()); }
    let mut library: MaterialLibrary = serde_json::from_value(value).map_err(|_| invalid())?;
    if library.revision > 9_007_199_254_740_991 { return Err(invalid()); }
    library.presets = normalize_presets(library.presets)?;
    Ok(library)
}

fn normalize_presets(presets: Vec<Value>) -> Result<Vec<Value>> {
    let values: Vec<Value> = presets.into_iter().map(normalize_preset).collect::<Result<_>>()?;
    let mut ids = std::collections::HashSet::new();
    for preset in &values { if !ids.insert(preset["id"].as_str().unwrap()) { return Err(invalid()); } }
    Ok(values)
}

fn stamp() -> u128 { SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_nanos() }

fn atomic_write(path: &Path, bytes: &[u8]) -> Result<()> {
    let temporary = path.with_extension(format!("{}.{}.tmp", std::process::id(), stamp()));
    let result = (|| {
        let mut file = OpenOptions::new().write(true).create_new(true).open(&temporary).map_err(io_error)?;
        file.write_all(bytes).map_err(io_error)?;
        file.sync_all().map_err(io_error)?;
        drop(file);
        fs::rename(&temporary, path).map_err(io_error)
    })();
    if result.is_err() { let _ = fs::remove_file(&temporary); }
    result
}

struct Repository { path: PathBuf }
impl Repository {
    fn lock(&self) -> Result<File> {
        fs::create_dir_all(self.path.parent().ok_or_else(invalid)?).map_err(io_error)?;
        let file = OpenOptions::new().read(true).write(true).create(true).truncate(false).open(self.path.with_extension("lock")).map_err(io_error)?;
        FileExt::lock_exclusive(&file).map_err(io_error)?;
        Ok(file)
    }

    fn read(&self) -> Result<LibraryResponse> {
        let primary = match fs::read(&self.path) {
            Ok(bytes) => Some(bytes),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
            Err(e) => return Err(io_error(e)),
        };
        if let Some(bytes) = &primary {
            match parse_library(bytes) {
                Ok(library) => return Ok(LibraryResponse { library, warning: None }),
                Err(e) if e.code == "unsupported" => return Err(e),
                Err(_) => (),
            }
        }
        let backup = match fs::read(self.path.with_extension("json.bak")) {
            Ok(bytes) => bytes,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound && primary.is_none() => return Ok(LibraryResponse { library: MaterialLibrary::default(), warning: None }),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Err(invalid()),
            Err(e) => return Err(io_error(e)),
        };
        let library = parse_library(&backup)?;
        if let Some(bytes) = primary { atomic_write(&self.path.with_extension(format!("corrupt-{}.json", stamp())), &bytes)?; }
        atomic_write(&self.path, &backup)?;
        Ok(LibraryResponse { library, warning: Some("Biblioteca de materiais recuperada do backup. O arquivo problemático foi preservado.".into()) })
    }

    fn write(&self, library: &mut MaterialLibrary) -> Result<()> {
        library.revision = library.revision.checked_add(1).filter(|n| *n <= 9_007_199_254_740_991).ok_or_else(invalid)?;
        let bytes = serde_json::to_vec_pretty(library).map_err(io_error)?;
        parse_library(&bytes)?;
        match fs::read(&self.path) {
            Ok(previous) => { parse_library(&previous)?; atomic_write(&self.path.with_extension("json.bak"), &previous)?; }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
            Err(e) => return Err(io_error(e)),
        }
        atomic_write(&self.path, &bytes)
    }

    fn load(&self) -> Result<LibraryResponse> { let _lock = self.lock()?; self.read() }

    fn migrate(&self, sources: Vec<MigrationSource>) -> Result<LibraryResponse> {
        let _lock = self.lock()?;
        let mut response = self.read()?;
        let mut changed = false;
        for source in sources {
            if response.library.migrated_sources.contains(&source.source) { continue; }
            if source.source.is_empty() { return Err(invalid()); }
            for preset in normalize_presets(source.presets)? {
                if !response.library.presets.iter().any(|p| p["id"] == preset["id"]) { response.library.presets.push(preset); }
            }
            response.library.migrated_sources.push(source.source);
            changed = true;
        }
        if changed { self.write(&mut response.library)?; }
        Ok(response)
    }

    fn mutate(&self, expected_revision: u64, preset: Option<Value>, id: Option<String>) -> Result<LibraryResponse> {
        let _lock = self.lock()?;
        let mut response = self.read()?;
        if response.library.revision != expected_revision {
            return Err(error("conflict", "A biblioteca mudou em outra instância. Revise os dados e salve novamente."));
        }
        if let Some(preset) = preset {
            let mut preset = normalize_preset(preset)?;
            if let Some(existing) = response.library.presets.iter_mut().find(|p| p["id"] == preset["id"]) {
                let mut merged = existing.as_object().unwrap().clone();
                let mut settings = existing["settings"].as_object().unwrap().clone();
                settings.extend(preset["settings"].as_object().unwrap().clone());
                merged.extend(preset.as_object().unwrap().clone());
                merged.insert("settings".into(), Value::Object(settings));
                preset = Value::Object(merged);
                *existing = preset;
            } else { response.library.presets.push(preset); }
        } else if let Some(id) = id {
            let count = response.library.presets.len();
            response.library.presets.retain(|p| p["id"] != id);
            if count == response.library.presets.len() { return Ok(response); }
        }
        self.write(&mut response.library)?;
        Ok(response)
    }
}

fn repository(app: &tauri::AppHandle) -> Result<Repository> {
    let directory = app.path_resolver().app_local_data_dir().ok_or_else(|| io_error("Diretório do aplicativo indisponível."))?;
    Ok(Repository { path: directory.join("material-presets.json") })
}

#[tauri::command]
pub async fn load_material_library(app: tauri::AppHandle) -> Result<LibraryResponse> {
    let repo = repository(&app)?;
    tauri::async_runtime::spawn_blocking(move || repo.load()).await.map_err(io_error)?
}
#[tauri::command]
pub async fn migrate_material_presets(app: tauri::AppHandle, sources: Vec<MigrationSource>) -> Result<LibraryResponse> {
    let repo = repository(&app)?;
    tauri::async_runtime::spawn_blocking(move || repo.migrate(sources)).await.map_err(io_error)?
}
#[tauri::command]
pub async fn upsert_material_preset(app: tauri::AppHandle, preset: Value, expected_revision: u64) -> Result<LibraryResponse> {
    let repo = repository(&app)?;
    tauri::async_runtime::spawn_blocking(move || repo.mutate(expected_revision, Some(preset), None)).await.map_err(io_error)?
}
#[tauri::command]
pub async fn delete_material_preset(app: tauri::AppHandle, id: String, expected_revision: u64) -> Result<LibraryResponse> {
    let repo = repository(&app)?;
    tauri::async_runtime::spawn_blocking(move || repo.mutate(expected_revision, None, Some(id))).await.map_err(io_error)?
}

#[cfg(test)]
mod tests {
    use super::*;
    struct TestDirectory(PathBuf);
    impl TestDirectory {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!("lazentrix-material-tests-{}-{}", std::process::id(), stamp()));
            fs::create_dir_all(&path).unwrap(); Self(path)
        }
        fn repo(&self) -> Repository { Repository { path: self.0.join("material-presets.json") } }
    }
    impl Drop for TestDirectory { fn drop(&mut self) { let _ = fs::remove_dir_all(&self.0); } }
    fn preset(id: &str) -> Value { json!({"id":id,"material":"MDF","operation":"line","settings":{"feedRate":650,"minPowerPct":10,"maxPowerPct":92,"passes":3,"futureSetting":true},"futureField":42}) }

    #[test]
    fn favorites_and_copies_round_trip_without_upgrading_v1() {
        let dir = TestDirectory::new();
        let repo = dir.repo();
        let original = repo.mutate(0, Some(preset("one")), None).unwrap().library;
        let mut favorite = original.presets[0].clone();
        favorite["favorite"] = json!(true);
        favorite["thicknessMm"] = json!(2.5);
        let saved = repo.mutate(original.revision, Some(favorite), None).unwrap().library;
        let mut copy = saved.presets[0].clone();
        copy["id"] = json!("two");
        copy.as_object_mut().unwrap().remove("favorite");
        repo.mutate(saved.revision, Some(copy), None).unwrap();
        let loaded = dir.repo().load().unwrap().library;
        assert_eq!(loaded.schema_version, 1);
        assert_eq!(loaded.presets.len(), 2);
        assert_eq!(loaded.presets[0]["favorite"], true);
        assert!(loaded.presets[1].get("favorite").is_none());
        for record in loaded.presets {
            assert_eq!(record["thicknessMm"], 2.5);
            assert_eq!(record["futureField"], 42);
            assert_eq!(record["settings"]["futureSetting"], true);
            assert!(record["settings"].get("laserMode").is_none());
        }
    }

    #[test]
    fn saves_immediately_preserves_fields_and_reopens() {
        let dir = TestDirectory::new(); let repo = dir.repo();
        let saved = repo.mutate(0, Some(preset("one")), None).unwrap();
        let loaded = dir.repo().load().unwrap();
        assert_eq!(loaded.library.presets, saved.library.presets);
        assert_eq!(loaded.library.presets[0]["settings"]["futureSetting"], true);
        assert!(loaded.library.presets[0]["settings"].get("laserMode").is_none());
        let mut edited = preset("one"); edited["material"] = json!("Novo nome");
        edited.as_object_mut().unwrap().remove("futureField"); edited["settings"].as_object_mut().unwrap().remove("futureSetting");
        repo.mutate(saved.library.revision, Some(edited), None).unwrap();
        let loaded = repo.load().unwrap();
        assert_eq!(loaded.library.presets[0]["futureField"], 42);
        assert_eq!(loaded.library.presets[0]["settings"]["futureSetting"], true);
        assert!(repo.path.with_extension("json.bak").exists());
    }

    #[test]
    fn migrations_are_idempotent_and_deleted_records_stay_deleted() {
        let dir = TestDirectory::new(); let repo = dir.repo();
        let sources = || vec![MigrationSource { source:"installed|legacy".into(), presets:vec![preset("one")] }];
        let imported = repo.migrate(sources()).unwrap();
        let repeated = repo.migrate(sources()).unwrap();
        assert_eq!(imported.library.revision, repeated.library.revision);
        let deleted = repo.mutate(imported.library.revision, None, Some("one".into())).unwrap();
        let reloaded = repo.migrate(sources()).unwrap();
        assert!(reloaded.library.presets.is_empty());
        assert_eq!(reloaded.library.revision, deleted.library.revision);
    }

    #[test]
    fn current_records_win_by_id_and_equal_names_are_not_merged() {
        let dir = TestDirectory::new(); let repo = dir.repo();
        let mut edited = preset("one"); edited["material"] = json!("Editado");
        repo.mutate(0, Some(edited), None).unwrap();
        let result = repo.migrate(vec![MigrationSource { source:"new-origin|legacy".into(), presets:vec![preset("one"), preset("two")] }]).unwrap();
        assert_eq!(result.library.presets.len(), 2);
        assert_eq!(result.library.presets[0]["material"], "Editado");
    }

    #[test]
    fn corrupted_primary_is_preserved_and_valid_backup_is_restored() {
        let dir = TestDirectory::new(); let repo = dir.repo();
        let first = repo.mutate(0, Some(preset("one")), None).unwrap();
        repo.mutate(first.library.revision, Some(preset("two")), None).unwrap();
        fs::write(&repo.path, b"broken").unwrap();
        let recovered = repo.load().unwrap();
        assert_eq!(recovered.library.presets, first.library.presets);
        assert!(recovered.warning.is_some());
        assert!(fs::read_dir(&dir.0).unwrap().any(|entry| entry.unwrap().file_name().to_string_lossy().contains("corrupt-")));
        assert!(parse_library(&fs::read(&repo.path).unwrap()).is_ok());
    }

    #[test]
    fn future_format_and_corruption_without_backup_are_not_overwritten() {
        let dir = TestDirectory::new(); let repo = dir.repo();
        for (bytes, code) in [(br#"{"schemaVersion":2,"future":true}"#.as_slice(), "unsupported"), (b"broken".as_slice(), "invalid")] {
            fs::write(&repo.path, bytes).unwrap();
            assert_eq!(repo.load().err().unwrap().code, code);
            assert_eq!(repo.mutate(0, Some(preset("one")), None).err().unwrap().code, code);
            assert_eq!(fs::read(&repo.path).unwrap(), bytes);
        }
    }

    #[test]
    fn invalid_migration_does_not_write_partial_data() {
        let dir = TestDirectory::new(); let repo = dir.repo();
        let sources = vec![MigrationSource { source:"valid".into(), presets:vec![preset("one")] }, MigrationSource { source:"invalid".into(), presets:vec![preset("same"),preset("same")] }];
        assert!(repo.migrate(sources).is_err());
        assert!(!repo.path.exists());
    }

    #[test]
    fn failed_commit_keeps_primary_and_backup_intact() {
        let dir = TestDirectory::new(); let repo = dir.repo();
        let first = repo.mutate(0, Some(preset("one")), None).unwrap();
        let original = fs::read(&repo.path).unwrap();
        fs::create_dir(repo.path.with_extension("json.bak")).unwrap();
        assert!(repo.mutate(first.library.revision, Some(preset("two")), None).is_err());
        assert_eq!(fs::read(&repo.path).unwrap(), original);
        assert_eq!(repo.load().unwrap().library.presets.len(), 1);
    }

    #[test]
    fn simultaneous_instances_detect_stale_revisions_without_losing_data() {
        let dir = TestDirectory::new(); let barrier = std::sync::Arc::new(std::sync::Barrier::new(2));
        let handles: Vec<_> = ["one", "two"].into_iter().map(|id| {
            let path = dir.repo().path; let barrier = barrier.clone();
            std::thread::spawn(move || { barrier.wait(); Repository { path }.mutate(0, Some(preset(id)), None) })
        }).collect();
        let results: Vec<_> = handles.into_iter().map(|h| h.join().unwrap()).collect();
        assert_eq!(results.iter().filter(|r| r.is_ok()).count(), 1);
        assert_eq!(results.iter().filter(|r| r.as_ref().err().is_some_and(|e| e.code == "conflict")).count(), 1);
        assert_eq!(dir.repo().load().unwrap().library.presets.len(), 1);
    }
}

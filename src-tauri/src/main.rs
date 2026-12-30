#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod serial;
mod cut_outline;
mod material_library;
use material_library::{load_material_library, migrate_material_presets, upsert_material_preset, delete_material_preset};
#[cfg(test)]
mod cut_outline_regression;

use serde::Serialize;
use serial::{SerialManager, SharedSerial};
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::Window;

#[tauri::command]
async fn create_cut_outline_v2(
    width: usize, height: usize, pixels: Vec<u8>, width_mm: f64, height_mm: f64,
    detection_sensitivity: f64, spacing_mm: f64, smoothing_mm: f64,
) -> Result<cut_outline::CutOutlineResult, cut_outline::OutlineError> {
    tauri::async_runtime::spawn_blocking(move || {
        cut_outline::generate(width, height, pixels, width_mm, height_mm,
            detection_sensitivity, spacing_mm, smoothing_mm)
    }).await.map_err(|_| cut_outline::OutlineError::processing("Falha no processamento do contorno."))?
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ConnectionHandshake {
    message: String,
    startup_messages: Vec<String>,
    identity: String,
    settings: String,
    serial_overhead_seconds: f64,
}

fn timed_handshake_query(
    state: &SharedSerial,
    command: &str,
    baud: u32,
) -> Result<(String, f64), String> {
    let start = Instant::now();
    let response = serial::send_and_wait(state, command)?;
    let elapsed = start.elapsed().as_secs_f64();
    // The request ends in LF and send_and_wait trims the last CRLF from the response.
    let wire_bytes = command.len() + 1 + response.len() + 2;
    let wire_seconds = wire_bytes as f64 * 10.0 / f64::from(baud);
    Ok((response, (elapsed - wire_seconds).max(0.0)))
}

#[tauri::command]
fn connect_serial(
    state: tauri::State<SharedSerial>,
    port: String,
    baud: u32,
) -> Result<ConnectionHandshake, String> {
    serial::open_port(&state, &port, baud)?;
    let handshake = (|| {
        let startup_messages = serial::drain_startup(&state, Duration::from_secs(2))?;
        let (identity, identity_overhead) = timed_handshake_query(&state, "$I", baud)?;
        let (settings, settings_overhead) = timed_handshake_query(&state, "$$", baud)?;
        Ok::<ConnectionHandshake, String>(ConnectionHandshake {
            message: format!("Connected to {} at {} baud", port, baud),
            startup_messages,
            identity,
            settings,
            serial_overhead_seconds: identity_overhead.min(settings_overhead),
        })
    })();
    if handshake.is_err() {
        let _ = serial::close_port(&state);
    }
    handshake
}

#[tauri::command]
fn disconnect_serial(state: tauri::State<SharedSerial>) -> Result<String, String> {
    serial::close_port(&state)?;
    Ok("Disconnected".to_string())
}

#[tauri::command]
fn get_connection_status(state: tauri::State<SharedSerial>) -> bool {
    state.is_connected()
}

fn reject_during_stream(state: &SharedSerial) -> Result<(), String> {
    if state.is_streaming.load(Ordering::SeqCst) {
        Err("Manual commands are disabled while a job is running".to_string())
    } else {
        Ok(())
    }
}

fn require_running_stream(state: &SharedSerial) -> Result<(), String> {
    if state.is_streaming.load(Ordering::SeqCst) {
        Ok(())
    } else {
        Err("No G-code job is running".to_string())
    }
}

#[tauri::command]
fn send_gcode_line(state: tauri::State<SharedSerial>, line: String) -> Result<String, String> {
    match line.trim() {
        "!" => {
            require_running_stream(&state)?;
            serial::send_realtime(&state, b"!")?;
            Ok("Feed hold sent".to_string())
        }
        "~" => {
            require_running_stream(&state)?;
            serial::send_realtime(&state, b"~")?;
            Ok("Cycle start sent".to_string())
        }
        command => {
            reject_during_stream(&state)?;
            match command {
                "?" => serial::query_status(&state),
                command => serial::send_and_wait(&state, command),
            }
        }
    }
}

#[tauri::command]
fn send_gcode_wait(state: tauri::State<SharedSerial>, line: String) -> Result<String, String> {
    reject_during_stream(&state)?;
    serial::send_and_wait(&state, &line)
}

struct StreamingGuard(SharedSerial);

impl Drop for StreamingGuard {
    fn drop(&mut self) {
        self.0.is_streaming.store(false, Ordering::SeqCst);
    }
}

#[tauri::command]
async fn stream_gcode(
    state: tauri::State<'_, SharedSerial>,
    window: Window,
    gcode: String,
) -> Result<String, String> {
    if state
        .is_streaming
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err("A G-code job is already running".to_string());
    }

    state.abort_streaming.store(false, Ordering::SeqCst);

    let lines: Vec<String> = gcode
        .lines()
        .filter_map(|line| {
            let command = line.split(';').next().unwrap_or_default().trim();
            (!command.is_empty()).then(|| command.to_string())
        })
        .collect();

    if lines.is_empty() {
        state.is_streaming.store(false, Ordering::SeqCst);
        return Err("G-code contains no executable commands".to_string());
    }

    let total = lines.len();
    let state_clone = Arc::clone(&state);

    tokio::task::spawn_blocking(move || {
        let _guard = StreamingGuard(Arc::clone(&state_clone));

        let execution = (|| {
            for (i, line) in lines.iter().enumerate() {
                if state_clone.abort_streaming.load(Ordering::SeqCst) {
                    return Err("Streaming aborted by user".to_string());
                }

                let response = serial::send_and_wait_streaming(&state_clone, line)
                    .map_err(|error| format!("Line {}/{} '{}': {}", i + 1, total, line, error))?;

                let percent = ((i + 1) as f64 / total as f64 * 100.0) as u32;
                let _ = window.emit(
                    "gcode-progress",
                    serde_json::json!({
                        "current": i + 1,
                        "total": total,
                        "response": response,
                        "percent": percent,
                    }),
                );
            }

            loop {
                if state_clone.abort_streaming.load(Ordering::SeqCst) {
                    return Err("Streaming aborted by user".to_string());
                }

                let status = serial::query_status(&state_clone)?;
                if serial::is_idle_status(&status) {
                    return Ok::<String, String>("G-code streaming complete".to_string());
                }
                if serial::is_alarm_status(&status) {
                    return Err(format!("GRBL entered alarm state: {}", status));
                }

                std::thread::sleep(Duration::from_millis(150));
            }
        })();

        if execution.is_err() && !state_clone.abort_streaming.load(Ordering::SeqCst) {
            let stop_result = serial::send_realtime(&state_clone, &[b'!', 0x18]);
            return execution.map_err(|error| match stop_result {
                Ok(()) => format!(
                    "{}. Safe stop sent; the machine must be homed again.",
                    error
                ),
                Err(stop_error) => format!("{}. Safe stop also failed: {}", error, stop_error),
            });
        }
        execution
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn emergency_stop(state: tauri::State<SharedSerial>) -> Result<String, String> {
    require_running_stream(&state)?;
    state.abort_streaming.store(true, Ordering::SeqCst);
    serial::send_realtime(&state, &[b'!', 0x18])?;
    Ok("Feed hold and GRBL soft reset sent".to_string())
}

#[tauri::command]
fn feed_hold(state: tauri::State<SharedSerial>) -> Result<String, String> {
    require_running_stream(&state)?;
    serial::send_realtime(&state, b"!")?;
    Ok("Feed hold sent".to_string())
}

#[tauri::command]
fn cycle_start(state: tauri::State<SharedSerial>) -> Result<String, String> {
    require_running_stream(&state)?;
    serial::send_realtime(&state, b"~")?;
    Ok("Cycle start sent".to_string())
}

#[tauri::command]
fn unlock_machine(state: tauri::State<SharedSerial>) -> Result<String, String> {
    reject_during_stream(&state)?;
    serial::send_and_wait(&state, "$X")
}

#[tauri::command]
fn go_to_work_origin(state: tauri::State<SharedSerial>) -> Result<String, String> {
    reject_during_stream(&state)?;
    serial::send_and_wait(&state, "M5")?;
    serial::send_and_wait(&state, "G90 G21 G0 X0 Y0")
}

#[tauri::command]
fn jog_machine(
    state: tauri::State<SharedSerial>,
    x: f64,
    y: f64,
    feed: f64,
) -> Result<String, String> {
    reject_during_stream(&state)?;
    if !x.is_finite() || !y.is_finite() || !feed.is_finite() {
        return Err("Jog values must be finite numbers".to_string());
    }
    if x.abs() > 50.0 || y.abs() > 50.0 || !(1.0..=10_000.0).contains(&feed) {
        return Err("Jog exceeds the allowed step or feed range".to_string());
    }
    if x == 0.0 && y == 0.0 {
        return Err("Jog distance cannot be zero".to_string());
    }

    let cmd = format!("$J=G91 G21 X{:.3} Y{:.3} F{:.0}", x, y, feed);
    let response = serial::send_and_wait(&state, &cmd)?;
    Ok(format!("{} -> {}", cmd, response))
}

#[tauri::command]
fn home_machine(
    state: tauri::State<SharedSerial>,
    work_x: f64,
    work_y: f64,
) -> Result<String, String> {
    reject_during_stream(&state)?;
    if !work_x.is_finite()
        || !work_y.is_finite()
        || work_x.abs() > 10_000.0
        || work_y.abs() > 10_000.0
    {
        return Err("Work coordinates at home are invalid".to_string());
    }
    serial::send_and_wait_timeout(&state, "$H", Duration::from_secs(120))?;
    serial::send_and_wait(&state, "M5")?;
    serial::send_and_wait(&state, "G92.1")?;
    serial::send_and_wait(&state, "G54")?;
    serial::send_and_wait(&state, &format!("G10 L20 P1 X{:.3} Y{:.3}", work_x, work_y))?;
    serial::send_and_wait(&state, "G90 G21")?;
    let status = serial::query_status(&state)?;
    if !serial::is_idle_status(&status) {
        return Err(format!("GRBL did not become Idle after homing: {}", status));
    }
    Ok(format!(
        "Homing complete; work coordinates referenced at X{:.3} Y{:.3}",
        work_x, work_y
    ))
}

#[tauri::command]
fn list_serial_ports() -> Vec<serde_json::Value> {
    serial::list_ports()
        .into_iter()
        .map(|p| {
            serde_json::json!({
                "port_name": p.port_name,
                "port_type": format!("{:?}", p.port_type),
            })
        })
        .collect()
}

#[tauri::command]
fn get_serial_log(state: tauri::State<SharedSerial>) -> Vec<String> {
    state.log_snapshot()
}

fn main() {
    let serial_state: SharedSerial = Arc::new(SerialManager::new());

    tauri::Builder::default()
        .manage(serial_state)
        .invoke_handler(tauri::generate_handler![
            connect_serial,
            disconnect_serial,
            get_connection_status,
            send_gcode_line,
            send_gcode_wait,
            stream_gcode,
            emergency_stop,
            feed_hold,
            cycle_start,
            unlock_machine,
            go_to_work_origin,
            jog_machine,
            home_machine,
            list_serial_ports,
            get_serial_log,
            create_cut_outline_v2,
            load_material_library,
            migrate_material_presets,
            upsert_material_preset,
            delete_material_preset,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

import { invoke } from '@tauri-apps/api/tauri'
import type { MaterialLibrary, MaterialMigrationSource, MaterialPreset } from '@/types'

export const MATERIAL_LIBRARY_KEY = 'lazentrix.material-presets'
export const MATERIAL_PREFERENCE_KEYS = ['lazentrix.preferences.v2', 'lasercnc.preferences.v2'] as const
const BACKUP_KEY = `${MATERIAL_LIBRARY_KEY}.bak`
export interface MaterialLibraryResult { library: MaterialLibrary; warning?: string | null }

export class MaterialLibraryError extends Error {
  constructor(public code: string, message: string) { super(message) }
}

function fail(message = 'Biblioteca de materiais inválida. Os dados foram preservados.'): never {
  throw new MaterialLibraryError('invalid', message)
}

export function emptyMaterialLibrary(): MaterialLibrary {
  return { schemaVersion: 1, revision: 0, presets: [], migratedSources: [] }
}

export function normalizeMaterialPreset(value: unknown): MaterialPreset {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail()
  const item = value as Record<string, any>
  if (typeof item.id !== 'string' || !item.id || typeof item.material !== 'string' || !item.material.trim() || !['line', 'fill', 'image'].includes(item.operation)) fail()
  if (!item.settings || typeof item.settings !== 'object' || Array.isArray(item.settings)) fail()
  const settings = {
    feedRate: item.operation === 'line' ? 1200 : 1500, minPowerPct: 0, maxPowerPct: item.operation === 'line' ? 100 : 80,
    passes: 1, lineSpacing: 0.1, linesPerMm: 10, dpi: 254, dither: false,
    conversionTool: item.operation === 'image' ? 'scanline' : 'vector', ditherAlgorithm: 'floyd-steinberg', scanDirection: 'horizontal',
    ...item.settings,
  }
  if (![settings.feedRate, settings.passes, settings.lineSpacing, settings.linesPerMm, settings.dpi].every(n => typeof n === 'number' && Number.isFinite(n) && n > 0)) fail()
  if (!Number.isInteger(settings.passes) || ![settings.minPowerPct, settings.maxPowerPct].every(n => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 100)) fail()
  if (settings.laserMode !== undefined && !['constant', 'dynamic'].includes(settings.laserMode)) fail()
  if (settings.laserMode === 'dynamic' && settings.minPowerPct > settings.maxPowerPct) fail()
  if (typeof settings.dither !== 'boolean' || !['scanline', 'dither', 'crosshatch', 'vector'].includes(settings.conversionTool)
    || !['floyd-steinberg', 'atkinson', 'stucki', 'jarvis'].includes(settings.ditherAlgorithm)
    || !['horizontal', 'vertical', 'crosshatch'].includes(settings.scanDirection)) fail()
  const result = { thicknessMm: null, description: '', updatedAt: '', ...item, settings }
  if (typeof result.description !== 'string' || typeof result.updatedAt !== 'string'
    || (result.thicknessMm !== null && !(typeof result.thicknessMm === 'number' && Number.isFinite(result.thicknessMm) && result.thicknessMm >= 0))) fail()
  return result as MaterialPreset
}

export function parseMaterialLibrary(value: unknown): MaterialLibrary {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail()
  const library = value as MaterialLibrary
  if (typeof library.schemaVersion === 'number' && library.schemaVersion > 1) {
    throw new MaterialLibraryError('unsupported', 'Esta biblioteca foi criada por uma versão mais nova. Atualize o aplicativo; os dados foram preservados.')
  }
  if (library.schemaVersion !== 1 || !Number.isSafeInteger(library.revision) || library.revision < 0 || !Array.isArray(library.presets)
    || !Array.isArray(library.migratedSources) || !library.migratedSources.every(source => typeof source === 'string')) fail()
  const presets = library.presets.map(normalizeMaterialPreset)
  if (new Set(presets.map(preset => preset.id)).size !== presets.length) fail('A biblioteca contém IDs de materiais repetidos. Os dados foram preservados.')
  return { ...library, presets }
}

export function materialMigrationSources(storage: Storage, origin: string): MaterialMigrationSource[] {
  return MATERIAL_PREFERENCE_KEYS.flatMap(key => {
    const raw = storage.getItem(key)
    if (raw === null) return []
    let value
    try { value = JSON.parse(raw) } catch { fail(`Não foi possível ler os materiais de ${key}. Os dados foram preservados.`) }
    if (!value || typeof value !== 'object' || Array.isArray(value)) fail()
    if (value.presets === undefined) return []
    if (!Array.isArray(value.presets)) fail()
    const presets = value.presets.map(normalizeMaterialPreset)
    if (new Set(presets.map((preset: MaterialPreset) => preset.id)).size !== presets.length) fail()
    return [{ source: `${origin}|${key}`, presets }]
  })
}

function mergeSources(library: MaterialLibrary, sources: MaterialMigrationSource[]): MaterialLibrary {
  const next = structuredClone(library)
  for (const source of sources) {
    if (next.migratedSources.includes(source.source)) continue
    for (const preset of source.presets) if (!next.presets.some(existing => existing.id === preset.id)) next.presets.push(preset)
    next.migratedSources.push(source.source)
  }
  return next
}

function readBrowserLibrary(storage: Storage): MaterialLibraryResult {
  const raw = storage.getItem(MATERIAL_LIBRARY_KEY)
  const backup = storage.getItem(BACKUP_KEY)
  if (raw === null && backup === null) return { library: emptyMaterialLibrary() }
  try {
    if (raw === null) fail()
    return { library: parseMaterialLibrary(JSON.parse(raw)) }
  } catch (error) {
    if (error instanceof MaterialLibraryError && error.code === 'unsupported') throw error
    if (backup === null) throw error
    const library = parseMaterialLibrary(JSON.parse(backup))
    if (raw !== null) storage.setItem(`${MATERIAL_LIBRARY_KEY}.corrupt.${Date.now()}`, raw)
    storage.setItem(MATERIAL_LIBRARY_KEY, JSON.stringify(library))
    return { library, warning: 'Biblioteca de materiais recuperada do backup. O arquivo problemático foi preservado.' }
  }
}

function writeBrowserLibrary(storage: Storage, previous: MaterialLibrary, next: MaterialLibrary): MaterialLibraryResult {
  const library = parseMaterialLibrary({ ...next, revision: previous.revision + 1 })
  if (storage.getItem(MATERIAL_LIBRARY_KEY) !== null) storage.setItem(BACKUP_KEY, JSON.stringify(previous))
  storage.setItem(MATERIAL_LIBRARY_KEY, JSON.stringify(library))
  return { library }
}

export function createMaterialLibraryClient(options?: { storage?: Storage; origin?: string; native?: boolean; call?: typeof invoke }) {
  const storage = options?.storage ?? localStorage
  const origin = options?.origin ?? (typeof location === 'undefined' ? 'test' : location.origin)
  const native = options?.native ?? (typeof window !== 'undefined' && typeof (window as unknown as { __TAURI_IPC__?: unknown }).__TAURI_IPC__ === 'function')
  const call = options?.call ?? invoke
  async function request(command: string, args?: Record<string, unknown>): Promise<MaterialLibraryResult> {
    try {
      const result = await call<MaterialLibraryResult>(command, args)
      return { ...result, library: parseMaterialLibrary(result.library) }
    } catch (error) {
      if (error instanceof MaterialLibraryError) throw error
      const value = error as { code?: string; message?: string }
      throw new MaterialLibraryError(value?.code ?? 'io', value?.message ?? String(error))
    }
  }
  function checkRevision(library: MaterialLibrary, expected: number) {
    if (library.revision !== expected) throw new MaterialLibraryError('conflict', 'A biblioteca mudou em outra instância. Revise os dados e salve novamente.')
  }
  return {
    async load(): Promise<MaterialLibraryResult> {
      return native ? request('load_material_library') : readBrowserLibrary(storage)
    },
    async migrate(library: MaterialLibrary): Promise<MaterialLibraryResult> {
      const pending = MATERIAL_PREFERENCE_KEYS.filter(key => !library.migratedSources.includes(`${origin}|${key}`))
      const sources = materialMigrationSources({ getItem: key => pending.includes(key as typeof MATERIAL_PREFERENCE_KEYS[number]) ? storage.getItem(key) : null } as Storage, origin)
      if (!sources.length) return { library }
      if (native) return request('migrate_material_presets', { sources })
      const previous = readBrowserLibrary(storage).library
      const next = mergeSources(previous, sources)
      return next.migratedSources.length === previous.migratedSources.length ? { library: previous } : writeBrowserLibrary(storage, previous, next)
    },
    async upsert(preset: MaterialPreset, expectedRevision: number): Promise<MaterialLibraryResult> {
      const normalized = normalizeMaterialPreset(preset)
      if (native) return request('upsert_material_preset', { preset: normalized, expectedRevision })
      const previous = readBrowserLibrary(storage).library
      checkRevision(previous, expectedRevision)
      const existing = previous.presets.find(item => item.id === preset.id)
      const updated = existing ? { ...existing, ...normalized, settings: { ...existing.settings, ...normalized.settings } } : normalized
      const presets = existing ? previous.presets.map(item => item.id === updated.id ? updated : item) : [...previous.presets, updated]
      return writeBrowserLibrary(storage, previous, { ...previous, presets })
    },
    async remove(id: string, expectedRevision: number): Promise<MaterialLibraryResult> {
      if (native) return request('delete_material_preset', { id, expectedRevision })
      const previous = readBrowserLibrary(storage).library
      checkRevision(previous, expectedRevision)
      const presets = previous.presets.filter(preset => preset.id !== id)
      return presets.length === previous.presets.length ? { library: previous } : writeBrowserLibrary(storage, previous, { ...previous, presets })
    },
  }
}

import { computed, readonly, ref, watch } from 'vue'
import { defineStore } from 'pinia'
import type {
  Plate, PlateMaterial, PlateSnapshot, PlateRuntime, RunningJob, GcodeStats,
  ConsoleMessage,
  ConsoleMessageType,
  ControllerProfile,
  CutOutlineResult,
  DesignObject,
  GroupDesignObject,
  ImportResult,
  LaserMode,
  LayerMode,
  LayerSettings,
  LeafDesignObject,
  MachineSettings,
  MaterialPreset,
  MaterialLibrary,
  MaterialLibraryStatus,
  OriginAlignment,
  SerialConfig,
  StreamProgress,
  VectorDesignObject,
  VectorizationResult,
} from '@/types'
import { DEFAULT_MACHINE_SETTINGS } from '@/types'
import { getObjectBounds, isLayerCompatible, transformLocalPoint } from '@/utils/designGeometry'
import { isLaserMode } from '@/utils/laserMode'
import { initializeImportedSize, scaledObjectGeometry, type ScaleAxis } from '@/utils/objectScale'
import { createMaterialLibraryClient, emptyMaterialLibrary, MaterialLibraryError, type MaterialLibraryResult } from '@/utils/materialLibrary'
import { workPositionAtHome } from '@/utils/controllerProfile'
import { analyzeGcode, type GcodeEstimate } from '@/utils/gcodeAnalysis'

export interface Point2D { x: number; y: number }

export interface MaterialPresetDraft {
  id?: string
  duplicateOf?: string
  material: string
  thicknessMm?: number | null
  description: string
  operation: LayerMode
  laserMode: LaserMode | 'inherit'
  feedRate: number
  minPowerPct: number
  maxPowerPct: number
  passes: number
}

export function validateMaterialPresetDraft(value: MaterialPresetDraft): string[] {
  const errors: string[] = []
  if (!value.material.trim()) errors.push('Informe o nome do material.')
  else if (value.material.trim().length > 80) errors.push('O nome deve ter no máximo 80 caracteres.')
  if (value.description.length > 500) errors.push('A descrição deve ter no máximo 500 caracteres.')
  if (value.thicknessMm != null && (!Number.isFinite(value.thicknessMm) || value.thicknessMm < 0)) errors.push('Informe uma espessura válida em mm.')
  if (!['image', 'line', 'fill'].includes(value.operation)) errors.push('Selecione uma operação válida.')
  if (!isLaserMode(value.laserMode) && value.laserMode !== 'inherit') errors.push('Selecione M3 constante ou M4 dinâmico para o disparo do laser.')
  if (!Number.isFinite(value.minPowerPct) || value.minPowerPct < 0 || value.minPowerPct > 100) errors.push('A potência mínima deve ficar entre 0% e 100%.')
  if (!Number.isFinite(value.maxPowerPct) || value.maxPowerPct < 0 || value.maxPowerPct > 100) errors.push('A potência deve ficar entre 0% e 100%.')
  if (value.laserMode === 'dynamic' && value.minPowerPct > value.maxPowerPct) errors.push('A potência mínima não pode ser maior que a máxima no modo dinâmico.')
  if (!Number.isFinite(value.feedRate) || value.feedRate < 1 || value.feedRate > 10_000) errors.push('A velocidade deve ficar entre 1 e 10.000 mm/min.')
  if (!Number.isInteger(value.passes) || value.passes < 1 || value.passes > 100) errors.push('O número de passadas deve ser um inteiro entre 1 e 100.')
  return errors
}

const PALETTE = ['#111827', '#2563eb', '#dc2626', '#16a34a', '#ea580c', '#9333ea', '#0891b2', '#db2777']
const PREFERENCES_KEY = 'lazentrix.preferences.v2'
const LEGACY_PREFERENCES_KEY = 'lasercnc.preferences.v2'

export function cloneData<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

export function makeId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
}

export function createLayer(mode: LayerMode = 'image', color = PALETTE[0], index = 0, laserMode: LaserMode = DEFAULT_MACHINE_SETTINGS.laserMode): LayerSettings {
  return {
    id: makeId('layer'),
    materialPresetId: null,
    color,
    name: mode === 'image' ? `Gravação ${index + 1}` : mode === 'line' ? `Corte ${index + 1}` : `Preenchimento ${index + 1}`,
    mode,
    laserMode,
    feedRate: mode === 'line' ? 1200 : 1500,
    minPowerPct: 0,
    maxPowerPct: mode === 'line' ? 100 : 80,
    passes: 1,
    lineSpacing: 0.1,
    linesPerMm: 10,
    dpi: 254,
    dither: false,
    conversionTool: mode === 'image' ? 'scanline' : 'vector',
    ditherAlgorithm: 'floyd-steinberg',
    scanDirection: 'horizontal',
    output: true,
    visible: true,
  }
}

export function migrateLayer(value: any, index: number, defaultLaserMode: LaserMode): LayerSettings {
  const mode: LayerMode = ['image', 'line', 'fill'].includes(value?.mode) ? value.mode : 'image'
  const base = createLayer(mode, value?.color || PALETTE[index % PALETTE.length], index)
  return {
    ...base,
    ...value,
    laserMode: isLaserMode(value?.laserMode) ? value.laserMode : defaultLaserMode,
    id: typeof value?.id === 'string' ? value.id : makeId('layer'),
    materialPresetId: typeof value?.materialPresetId === 'string' ? value.materialPresetId : null,
    minPowerPct: Number.isFinite(value?.minPowerPct) ? value.minPowerPct : Math.max(0, Math.min(100, Number(value?.minPower ?? 0) / 10)),
    maxPowerPct: Number.isFinite(value?.maxPowerPct) ? value.maxPowerPct : Math.max(0, Math.min(100, Number(value?.maxPower ?? 800) / 10)),
  }
}

function loadPreferences(): { machine?: Partial<MachineSettings>; layers?: any[]; presets?: MaterialPreset[]; canvasTheme?: 'light' | 'dark' } {
  try {
    const current = localStorage.getItem(PREFERENCES_KEY)
    const legacy = current ? null : localStorage.getItem(LEGACY_PREFERENCES_KEY)
    const stored = current ?? legacy
    if (!stored) return {}
    const preferences = JSON.parse(stored)
    return preferences
  } catch {
    return {}
  }
}

function serializableObjects(objects: DesignObject[]): DesignObject[] {
  return objects.map(object => {
    if (object.kind !== 'raster') return cloneData(object)
    return { ...object, imagePixelData: null, processedDataUrl: null }
  })
}

export function toMachineCoords(
  xCanvas: number,
  yCanvas: number,
  workArea: { widthMm: number; heightMm: number },
  alignment: OriginAlignment
): Point2D {
  if (alignment === 'centro') return { x: xCanvas - workArea.widthMm / 2, y: workArea.heightMm / 2 - yCanvas }
  if (alignment === 'direita') return { x: xCanvas - workArea.widthMm, y: workArea.heightMm - yCanvas }
  return { x: xCanvas, y: workArea.heightMm - yCanvas }
}

export function toCanvasCoords(
  xMachine: number,
  yMachine: number,
  workArea: { widthMm: number; heightMm: number },
  alignment: OriginAlignment
): Point2D {
  if (alignment === 'centro') return { x: xMachine + workArea.widthMm / 2, y: workArea.heightMm / 2 - yMachine }
  if (alignment === 'direita') return { x: xMachine + workArea.widthMm, y: workArea.heightMm - yMachine }
  return { x: xMachine, y: workArea.heightMm - yMachine }
}

export function getRotatedBounds(object: LeafDesignObject) {
  return getObjectBounds(object)
}

type HistorySnapshot = PlateSnapshot

export function defaultMaterial(machine: Pick<MachineSettings, 'widthMm' | 'heightMm'>): PlateMaterial {
  return { name: 'Material', x: 0, y: 0, widthMm: machine.widthMm, heightMm: machine.heightMm }
}

export const useAppStore = defineStore('app', () => {
  const preferences = loadPreferences()
  const machineState = ref<MachineSettings>({ ...DEFAULT_MACHINE_SETTINGS, ...preferences.machine })
  const runningJob = ref<RunningJob | null>(null)
  const machine = computed({
    get: () => (runningJob.value ? readonly(machineState.value) : machineState.value) as MachineSettings,
    set: (value: MachineSettings) => { if (!runningJob.value) machineState.value = value },
  })
  const plates = ref<Plate[]>([])
  const plateRuntimes = ref<Record<string, PlateRuntime>>({})
  const activePlateId = ref('')
  const activePlate = computed(() => {
    const plate = plates.value.find(p => p.id === activePlateId.value)!
    return (runningJob.value?.plateId === plate?.id ? readonly(plate) : plate) as Plate
  })
  const activeRuntime = computed(() => plateRuntimes.value[activePlateId.value])
  const canEditActivePlate = computed(() => runningJob.value?.plateId !== activePlateId.value)
  function assertEditable(id = activePlateId.value) {
    if (runningJob.value?.plateId === id) throw new Error('A mesa em execução está bloqueada.')
  }
  function assertProjectReplaceable() {
    if (runningJob.value || isStreaming.value || isHoming.value) throw new Error('Aguarde o término do trabalho antes de substituir o projeto.')
  }
  const layers = computed({ get: () => activePlate.value.layers, set: (value: LayerSettings[]) => { assertEditable(); activePlate.value.layers = value } })
  const designObjects = computed({ get: () => activePlate.value.objects, set: (value: DesignObject[]) => { assertEditable(); activePlate.value.objects = value } })
  const selectedIds = computed({ get: () => activeRuntime.value.selectedIds, set: (value: string[]) => { activeRuntime.value.selectedIds = value } })
  const activeLayerId = computed({ get: () => activeRuntime.value.activeLayerId, set: (value: string) => { activeRuntime.value.activeLayerId = value } })
  const materialPresets = ref<MaterialPreset[]>([])
  const materialLibrary = ref<MaterialLibrary>(emptyMaterialLibrary())
  const materialLibraryStatus = ref<MaterialLibraryStatus>('loading')
  const materialLibraryError = ref('')
  const materialLibraryWarning = ref('')
  const materialLibraryClient = createMaterialLibraryClient()
  let materialInitialization: Promise<void> | null = null

  function acceptMaterialLibrary(result: MaterialLibraryResult) {
    materialLibrary.value = result.library
    materialPresets.value = result.library.presets
    if (result.warning) materialLibraryWarning.value = result.warning
  }

  function initializeMaterialLibrary(force = false): Promise<void> {
    if (materialInitialization) return materialInitialization
    if (!force && materialLibraryStatus.value === 'ready') return Promise.resolve()
    materialLibraryStatus.value = 'loading'
    materialLibraryError.value = ''
    materialInitialization = (async () => {
      try {
        const loaded = await materialLibraryClient.load()
        acceptMaterialLibrary(loaded)
        acceptMaterialLibrary(await materialLibraryClient.migrate(loaded.library))
        materialLibraryStatus.value = 'ready'
        synchronizeLinkedLayers()
        replaceHistoryHead()
      } catch (error) {
        materialLibraryStatus.value = 'error'
        materialLibraryError.value = error instanceof Error ? error.message : String(error)
      } finally { materialInitialization = null }
    })()
    return materialInitialization
  }

  async function persistMaterialChange(action: () => Promise<MaterialLibraryResult>) {
    if (materialLibraryStatus.value !== 'ready') throw new Error(materialLibraryError.value || 'Aguarde o carregamento ou a gravação dos materiais.')
    materialLibraryStatus.value = 'saving'
    materialLibraryError.value = ''
    try {
      acceptMaterialLibrary(await action())
      materialLibraryStatus.value = 'ready'
    } catch (error) {
      materialLibraryStatus.value = 'ready'
      if (error instanceof MaterialLibraryError && error.code === 'conflict') {
        try { acceptMaterialLibrary(await materialLibraryClient.load()) } catch { materialLibraryStatus.value = 'error' }
      } else if (error instanceof MaterialLibraryError && ['unsupported', 'invalid'].includes(error.code)) materialLibraryStatus.value = 'error'
      materialLibraryError.value = error instanceof Error ? error.message : String(error)
      throw error
    }
  }
  const canvasTheme = ref<'light' | 'dark'>(preferences.canvasTheme ?? 'light')
  const canvasRevision = ref(0)
  const selectionRevision = ref(0)
  const snapEnabled = ref(true)
  const transformAnchor = ref('bl')
  const aspectLocked = ref(true)
  const projectName = ref('Sem título')
  const projectDirty = ref(false)
  const importMessages = ref<Array<{ id: string; type: 'success' | 'warning' | 'error'; text: string }>>([])

  const isConnected = ref(false)
  const controllerProfile = ref<ControllerProfile | null>(null)
  const workCoordinatesReady = ref(false)
  const isHoming = ref(false)
  const isStreaming = ref(false)
  const streamProgress = ref<StreamProgress | null>(null)
  const generatedGcode = computed({ get: () => activeRuntime.value.generatedGcode, set: (value: string) => { activeRuntime.value.generatedGcode = value } })
  const gcodeStats = computed({ get: () => activeRuntime.value.gcodeStats, set: (value: GcodeStats | null) => { activeRuntime.value.gcodeStats = value } })
  const gcodeDirty = computed({ get: () => activeRuntime.value.gcodeDirty, set: (value: boolean) => { activeRuntime.value.gcodeDirty = value } })
  const consoleMessages = ref<ConsoleMessage[]>([])
  const showGcodePreview = ref(false)
  const showGcodeModal = ref(false)
  let msgCounter = 0

  const workArea = computed({
    get: () => ({ widthMm: machine.value.widthMm, heightMm: machine.value.heightMm }),
    set: value => { machine.value.widthMm = value.widthMm; machine.value.heightMm = value.heightMm },
  })
  const originAlignment = computed({
    get: () => machine.value.originAlignment,
    set: value => { machine.value.originAlignment = value },
  })
  const serialConfig = computed<SerialConfig>({
    get: () => ({ port: machine.value.port, baud: machine.value.baud }),
    set: value => { machine.value.port = value.port; machine.value.baud = value.baud },
  })
  const laserSettings = computed(() => ({
    feedRate: activeLayer.value?.feedRate ?? 1500,
    travelSpeed: machine.value.travelSpeed,
    minPower: Math.round((activeLayer.value?.minPowerPct ?? 0) * machine.value.maxS / 100),
    maxPower: Math.round((activeLayer.value?.maxPowerPct ?? 80) * machine.value.maxS / 100),
    laserMode: activeLayer.value?.laserMode ?? machine.value.laserMode,
    passCount: activeLayer.value?.passes ?? 1,
    lineSpacing: activeLayer.value?.lineSpacing ?? 0.1,
    dpi: activeLayer.value?.dpi ?? 254,
    bidirectional: machine.value.bidirectional,
    invertImage: machine.value.invertImage,
  }))
  const activeLayer = computed(() => layers.value.find(layer => layer.id === activeLayerId.value) ?? layers.value[0])
  const activeLayerColor = computed({
    get: () => activeLayer.value?.color ?? PALETTE[0],
    set: color => {
      const layer = layers.value.find(item => item.color.toLowerCase() === color.toLowerCase())
      if (layer) activeLayerId.value = layer.id
    },
  })

  function getObject(id: string): DesignObject | undefined {
    return designObjects.value.find(object => object.id === id)
  }

  function descendantLeafIds(id: string): string[] {
    const object = getObject(id)
    if (!object) return []
    if (object.kind !== 'group') return [object.id]
    return object.childIds.flatMap(descendantLeafIds)
  }

  const selectedLeafIds = computed(() => [...new Set(selectedIds.value.flatMap(descendantLeafIds))])
  const selectedObjects = computed(() => selectedLeafIds.value.map(getObject).filter((object): object is LeafDesignObject => !!object && object.kind !== 'group'))
  const canScaleSelection = computed(() => canEditActivePlate.value && selectedObjects.value.length > 0 && selectedObjects.value.every(object => {
    if (!layers.value.some(layer => layer.id === object.layerId && layer.visible)) return false
    let current: DesignObject | undefined = object
    while (current) {
      if (current.locked || !current.visible) return false
      current = current.parentId ? getObject(current.parentId) : undefined
    }
    return true
  }))

  function scaleSelection(percent: number, axis: ScaleAxis = 'both') {
    assertEditable()
    if (!canScaleSelection.value) throw new Error('A seleção está bloqueada ou indisponível para edição.')
    const changes = selectedObjects.value.map(object => ({ object, geometry: scaledObjectGeometry(object, percent, axis) }))
    for (const { object, geometry } of changes) {
      initializeImportedSize(object)
      Object.assign(object, geometry)
    }
    commitHistory()
    requestCanvasRender()
  }
  const selectedObject = computed(() => selectedIds.value.length === 1 ? getObject(selectedIds.value[0]) ?? null : null)
  const selectedObjectId = computed({
    get: () => selectedIds.value.length === 1 ? selectedIds.value[0] : null,
    set: value => setSelection(value ? [value] : []),
  })
  const canvasObjects = designObjects
  const hasImage = computed(() => designObjects.value.some(object => object.kind !== 'group'))
  const hasGcode = computed(() => generatedGcode.value.length > 0 && !gcodeDirty.value)
  const gcodeEstimate = computed<GcodeEstimate | null>(() => {
    const stats = gcodeStats.value
    if (!hasGcode.value || !stats) return null
    const profile = isConnected.value ? controllerProfile.value : null
    if (!profile?.motion) return { minutes: stats.estimatedTimeMin, source: 'theoretical' }

    const { estimatedTimeMin } = analyzeGcode(generatedGcode.value, {
      motion: profile.motion,
      startPosition: workPositionAtHome(profile, originAlignment.value),
      serial: profile.serialTiming,
    })
    return { minutes: estimatedTimeMin, source: 'grbl' }
  })

  const selectionBounds = computed(() => {
    if (!selectedObjects.value.length) return null
    const bounds = selectedObjects.value.map(getRotatedBounds)
    const minX = Math.min(...bounds.map(item => item.minX))
    const minY = Math.min(...bounds.map(item => item.minY))
    const maxX = Math.max(...bounds.map(item => item.maxX))
    const maxY = Math.max(...bounds.map(item => item.maxY))
    return { x: minX, y: minY, width: maxX - minX, height: maxY - minY, maxX, maxY }
  })

  function setSelection(ids: string[]) {
    selectedIds.value = ids.filter(id => !!getObject(id))
    const leaf = selectedObjects.value[0]
    if (leaf) activeLayerId.value = leaf.layerId
    selectionRevision.value++
  }

  function requestCanvasRender() { canvasRevision.value++ }

  function applyControllerProfile(profile: ControllerProfile) {
    if (runningJob.value) throw new Error('A máquina está em execução.')
    Object.assign(machine.value, { widthMm: profile.widthMm, heightMm: profile.heightMm, maxS: profile.maxS })
    workCoordinatesReady.value = false
    projectDirty.value = true
    gcodeDirty.value = true
    requestCanvasRender()
  }

  const history = computed({ get: () => activeRuntime.value.history, set: (value: HistorySnapshot[]) => { activeRuntime.value.history = value } })
  const redoHistory = computed({ get: () => activeRuntime.value.redoHistory, set: (value: HistorySnapshot[]) => { activeRuntime.value.redoHistory = value } })

  function snapshot(): HistorySnapshot {
    return plateSnapshot(activePlate.value)
  }

  function snapshotKey(value: HistorySnapshot): string {
    return JSON.stringify(value)
  }

  function resetHistory() {
    history.value = [snapshot()]
    redoHistory.value = []
  }

  function commitHistory(markProjectDirty = true) {
    assertEditable()
    const next = snapshot()
    if (snapshotKey(history.value[history.value.length - 1] ?? { objects: [], layers: [], material: activePlate.value.material }) !== snapshotKey(next)) {
      history.value.push(next)
      if (history.value.length > 50) history.value.shift()
      redoHistory.value = []
    }
    if (markProjectDirty) projectDirty.value = true
    gcodeDirty.value = true
  }

  function applyMaterialValues(layer: LayerSettings, preset: MaterialPreset) {
    layer.feedRate = preset.settings.feedRate
    layer.minPowerPct = preset.settings.minPowerPct
    layer.maxPowerPct = preset.settings.maxPowerPct
    layer.passes = preset.settings.passes
    if (isLaserMode(preset.settings.laserMode)) layer.laserMode = preset.settings.laserMode
  }

  function synchronizeLinkedLayers() {
    if (materialLibraryStatus.value !== 'ready') return 0
    let changed = 0
    for (const layer of layers.value) {
      if (!layer.materialPresetId) continue
      const preset = materialPresets.value.find(item => item.id === layer.materialPresetId && item.operation === layer.mode)
      if (!preset) {
        layer.materialPresetId = null
        changed++
        continue
      }

    }
    return changed
  }

  function replaceHistoryHead() {
    if (history.value.length) history.value[history.value.length - 1] = snapshot()
  }

  function applyMaterialToLayer(layerId: string, presetId: string | null): boolean {
    assertEditable()
    if (materialLibraryStatus.value !== 'ready') return false
    const layer = layers.value.find(item => item.id === layerId)
    if (!layer) return false
    if (!presetId) {
      if (!layer.materialPresetId) return true
      layer.materialPresetId = null
    } else {
      const preset = materialPresets.value.find(item => item.id === presetId && item.operation === layer.mode)
      if (!preset) return false
      layer.materialPresetId = preset.id
      applyMaterialValues(layer, preset)
    }
    commitHistory()
    return true
  }

  function unlinkLayerMaterial(layerId: string): boolean {
    assertEditable()
    const layer = layers.value.find(item => item.id === layerId)
    if (!layer?.materialPresetId) return false
    layer.materialPresetId = null
    return true
  }

  async function saveMaterialPreset(draft: MaterialPresetDraft, layerId?: string): Promise<MaterialPreset> {
    if (materialLibraryStatus.value === 'saving') throw new Error('Aguarde a gravação dos materiais.')
    await initializeMaterialLibrary()
    if (layerId) assertEditable()
    const errors = validateMaterialPresetDraft(draft)
    if (errors.length) throw new Error(errors[0])
    if (draft.id && draft.duplicateOf) throw new Error('Uma cópia precisa de um novo identificador.')
    const sourceLayer = layerId ? layers.value.find(item => item.id === layerId && item.mode === draft.operation) : undefined
    if (layerId && !sourceLayer) throw new Error('A camada selecionada não é compatível com este material.')
    const sourceId = draft.id ?? draft.duplicateOf
    const source = materialPresets.value.find(item => item.id === sourceId)
    if (sourceId && !source) throw new Error('O material não existe mais. Reabra o cadastro.')
    if (source && source.operation !== draft.operation) throw new Error('A operação do perfil mudou. Reabra o cadastro.')
    if (draft.laserMode === 'inherit' && (!source || source.settings.laserMode)) throw new Error('Revise o disparo do perfil antes de salvar.')
    const sourcePlateId = activePlateId.value
    const defaults = source?.settings ?? sourceLayer ?? createLayer(draft.operation)
    const preset: MaterialPreset = {
      ...(source ? cloneData(source) : {}),
      id: draft.id ?? makeId('preset'), material: draft.material.trim(),
      thicknessMm: draft.thicknessMm === undefined ? source?.thicknessMm ?? null : draft.thicknessMm,
      operation: draft.operation, description: draft.description.trim(),
      settings: {
        lineSpacing: defaults.lineSpacing, linesPerMm: defaults.linesPerMm, dpi: defaults.dpi,
        dither: defaults.dither, conversionTool: defaults.conversionTool,
        ditherAlgorithm: defaults.ditherAlgorithm, scanDirection: defaults.scanDirection,
        ...(source ? cloneData(source.settings) : {}),
        ...(draft.laserMode === 'inherit' ? {} : { laserMode: draft.laserMode }),
        feedRate: draft.feedRate, minPowerPct: draft.minPowerPct, maxPowerPct: draft.maxPowerPct,
        passes: draft.passes,
      },
      updatedAt: new Date().toISOString(),
    }
    if (draft.duplicateOf && typeof preset.favorite === 'boolean') delete preset.favorite
    await persistMaterialChange(() => materialLibraryClient.upsert(preset, materialLibrary.value.revision))
    if (!source && sourceLayer) {
      if (activePlateId.value === sourcePlateId && canEditActivePlate.value && layers.value.includes(sourceLayer)) applyMaterialToLayer(sourceLayer.id, preset.id)
      else materialLibraryWarning.value = 'Material salvo. A mesa mudou; aplique o material manualmente.'
    }
    return materialPresets.value.find(item => item.id === preset.id)!
  }

  async function toggleMaterialFavorite(id: string) {
    const preset = materialPresets.value.find(item => item.id === id)
    if (!preset) throw new Error('O perfil não existe mais.')
    if (preset.favorite !== undefined && typeof preset.favorite !== 'boolean') throw new Error('O campo de favorito deste perfil tem formato desconhecido e foi preservado.')
    const updated = { ...cloneData(preset), favorite: preset.favorite !== true }
    await persistMaterialChange(() => materialLibraryClient.upsert(updated, materialLibrary.value.revision))
  }

  async function deleteMaterialPreset(id: string): Promise<boolean> {
    if (materialLibraryStatus.value === 'saving') throw new Error('Aguarde a gravação dos materiais.')
    await initializeMaterialLibrary()
    if (!materialPresets.value.some(item => item.id === id)) return false
    await persistMaterialChange(() => materialLibraryClient.remove(id, materialLibrary.value.revision))
    return true
  }

  function restoreSnapshot(value: HistorySnapshot) {
    const retainedSelection = selectedIds.value.filter(id => value.objects.some(object => object.id === id))
    designObjects.value = serializableObjects(value.objects)
    layers.value = cloneData(value.layers)
    activePlate.value.material = cloneData(value.material)
    if (!layers.value.some(layer => layer.id === activeLayerId.value)) activeLayerId.value = layers.value[0]?.id ?? ''
    selectedIds.value = retainedSelection
    selectionRevision.value++
    projectDirty.value = true
    gcodeDirty.value = true
    requestCanvasRender()
  }

  function undo() {
    assertEditable()
    if (history.value.length <= 1) return
    redoHistory.value.push(history.value.pop()!)
    restoreSnapshot(history.value[history.value.length - 1])
  }

  function redo() {
    assertEditable()
    const next = redoHistory.value.pop()
    if (!next) return
    history.value.push(next)
    restoreSnapshot(next)
  }

  function ensureLayer(mode: LayerMode, color?: string, name?: string): LayerSettings {
    assertEditable()
    const normalized = color?.toLowerCase()
    let layer = layers.value.find(item => item.mode === mode && normalized && item.color.toLowerCase() === normalized)
    if (!layer) {
      const emptyCompatible = layers.value.find(item => item.mode === mode && !designObjects.value.some(object => object.kind !== 'group' && object.layerId === item.id))
      if (emptyCompatible) {
        layer = emptyCompatible
        if (color) layer.color = color
        if (name) layer.name = name
      } else {
        layer = createLayer(mode, color ?? PALETTE[layers.value.length % PALETTE.length], layers.value.length, machine.value.laserMode)
        if (name) layer.name = name
        layers.value.push(layer)
      }
    }
    return layer
  }

  function addLayer(mode: LayerMode = 'image') {
    assertEditable()
    const layer = createLayer(mode, PALETTE[layers.value.length % PALETTE.length], layers.value.length, machine.value.laserMode)
    layers.value.push(layer)
    activeLayerId.value = layer.id
    commitHistory()
    return layer
  }

  function duplicateLayer(id: string) {
    assertEditable()
    const source = layers.value.find(layer => layer.id === id)
    if (!source) return
    const copy = { ...cloneData(source), id: makeId('layer'), name: `${source.name} cópia`, color: PALETTE[layers.value.length % PALETTE.length] }
    layers.value.splice(layers.value.indexOf(source) + 1, 0, copy)
    activeLayerId.value = copy.id
    commitHistory()
  }

  function removeLayer(id: string) {
    assertEditable()
    if (layers.value.length <= 1 || designObjects.value.some(object => object.kind !== 'group' && object.layerId === id)) return false
    layers.value = layers.value.filter(layer => layer.id !== id)
    activeLayerId.value = layers.value[0]?.id ?? ''
    commitHistory()
    return true
  }

  function reorderLayer(from: number, to: number) {
    assertEditable()
    if (from === to || from < 0 || to < 0 || from >= layers.value.length || to >= layers.value.length) return
    const [layer] = layers.value.splice(from, 1)
    layers.value.splice(to, 0, layer)
    commitHistory()
  }

  function importIntoPlate(plate: Plate, result: ImportResult) {
    const layerMap = new Map<string, string>()
    for (const hint of result.suggestedLayers) {
      let layer = plate.layers.find(l => l.mode === hint.mode && l.color.toLowerCase() === hint.color.toLowerCase())
      if (!layer) {
        layer = createLayer(hint.mode, hint.color, plate.layers.length, machine.value.laserMode)
        layer.name = hint.name
        plate.layers.push(layer)
      }
      layerMap.set(hint.key, layer.id)
    }
    const objects = cloneData(serializableObjects(result.objects))
    for (const object of objects) {
      if (object.kind !== 'group') {
        const layerId = layerMap.get(object.layerId)
        if (!layerId) throw new Error('Camada da arte importada não encontrada.')
        object.layerId = layerId
        object.importedWidthMm = object.widthMm
        object.importedHeightMm = object.heightMm
      }
    }
    plate.objects.push(...objects)
    return objects.filter(o => !o.parentId).map(o => o.id)
  }

  function addImportResult(result: ImportResult, targetId = activePlateId.value) {
    assertEditable(targetId)
    const target = plates.value.find(p => p.id === targetId)
    if (!target) throw new Error('A mesa de destino não existe mais.')
    // Stage the complete batch before inserting any objects or plates.
    const targetCopy = cloneData(target)
    const hasContent = result.objects.length > 0 || result.suggestedLayers.length > 0
    const selected = hasContent ? importIntoPlate(targetCopy, result) : []
    const additions = (result.plates ?? []).map(item => {
      const plate = makePlate(item.name)
      plate.material = cloneData(item.material)
      plate.layers = []
      importIntoPlate(plate, item.content)
      if (!plate.layers.length) plate.layers.push(createLayer())
      return plate
    })
    const reuse = additions.length && !result.objects.length && plates.value.length === 1 && !target.objects.length && !projectDirty.value && !runningJob.value
    if (hasContent) {
      Object.assign(target, targetCopy)
      const runtime = plateRuntimes.value[targetId]
      runtime.selectedIds = selected
      pushPlateHistory(target)
    }
    if (reuse) replacePlates(additions)
    else for (const plate of additions) { registerPlate(plate); plates.value.push(plate) }
    if (additions.length && activePlateId.value === targetId) switchPlate(additions[0].id)
    for (const warning of [...result.warnings, ...(result.plates ?? []).flatMap(p => p.content.warnings.map(warning => `${p.name}: ${warning}`))]) addImportMessage('warning', warning)
    projectDirty.value = true
    requestCanvasRender()
    selectionRevision.value++
  }

  function assignSelectionToLayer(layerId: string): { changedIds: string[]; ignoredIds: string[] } {
    assertEditable()
    const layer = layers.value.find(item => item.id === layerId)
    if (!layer) return { changedIds: [], ignoredIds: [...selectedLeafIds.value] }
    const changedIds: string[] = []
    const ignoredIds: string[] = []
    for (const object of selectedObjects.value) {
      if (!isLayerCompatible(object, layer)) ignoredIds.push(object.id)
      else if (object.layerId !== layer.id) {
        object.layerId = layer.id
        changedIds.push(object.id)
      }
    }
    activeLayerId.value = layer.id
    if (changedIds.length) {
      commitHistory()
      requestCanvasRender()
    }
    return { changedIds, ignoredIds }
  }

  function applyVectorization(sourceId: string, result: VectorizationResult, targetLayerId?: string): VectorDesignObject {
    assertEditable()
    const source = getObject(sourceId)
    if (!source || source.kind !== 'raster') throw new Error('A imagem original não está mais disponível.')
    let layer = layers.value.find(item => item.id === targetLayerId && item.mode === 'line')
    if (!layer) layer = layers.value.find(item => item.mode === 'line')
    if (!layer) {
      layer = createLayer('line', '#dc2626', layers.value.length, machine.value.laserMode)
      layer.name = 'Corte vetorizado'
      layers.value.push(layer)
    }
    const vector: VectorDesignObject = {
      id: makeId('vector'), kind: 'vector', name: `${source.name} — vetor`, layerId: layer.id, parentId: null,
      x: source.x, y: source.y, widthMm: source.widthMm, heightMm: source.heightMm,
      sourceWidthMm: result.sourceWidthMm, sourceHeightMm: result.sourceHeightMm,
      importedWidthMm: source.widthMm, importedHeightMm: source.heightMm,
      rotation: source.rotation, flipX: false, flipY: false, visible: true, locked: false,
      sourceColor: layer.color, contours: cloneData(result.contours), sourceRasterId: source.id,
    }
    source.referenceOnly = true
    source.visible = false
    designObjects.value.push(vector)
    setSelection([vector.id])
    commitHistory()
    requestCanvasRender()
    return vector
  }

  function applyCutOutline(sourceId: string, result: CutOutlineResult): VectorDesignObject {
    assertEditable()
    const source = getObject(sourceId)
    if (!source || source.kind !== 'raster') throw new Error('A imagem original não está mais disponível.')
    let layer = layers.value.find(item => item.mode === 'line' && item.name === 'Corte destacado')
    if (!layer) {
      layer = createLayer('line', '#dc2626', layers.value.length, machine.value.laserMode)
      layer.name = 'Corte destacado'
      layers.value.push(layer)
    }
    const center = transformLocalPoint({ ...source, flipX: false, flipY: false }, { x: result.centerXmm, y: result.centerYmm })
    const vector: VectorDesignObject = {
      id: makeId('vector'), kind: 'vector', name: `${source.name} — corte destacado`, layerId: layer.id, parentId: null,
      x: center.x - result.widthMm / 2, y: center.y - result.heightMm / 2, widthMm: result.widthMm, heightMm: result.heightMm,
      sourceWidthMm: result.widthMm, sourceHeightMm: result.heightMm,
      importedWidthMm: result.widthMm, importedHeightMm: result.heightMm,
      rotation: source.rotation, flipX: false, flipY: false, visible: true, locked: false,
      sourceColor: layer.color, contours: cloneData(result.contours),
    }
    designObjects.value.push(vector)
    setSelection([vector.id])
    commitHistory()
    requestCanvasRender()
    return vector
  }

  function updateObject(id: string, patch: Partial<LeafDesignObject>) {
    assertEditable()
    const object = getObject(id)
    if (!object || object.kind === 'group') return
    Object.assign(object, patch)
  }

  function removeObjects(ids: string[]) {
    assertEditable()
    const expanded = new Set(ids.flatMap(descendantLeafIds))
    const groups = new Set(ids.filter(id => getObject(id)?.kind === 'group'))
    const sourceIdsToRestore = designObjects.value
      .filter((object): object is VectorDesignObject => object.kind === 'vector' && expanded.has(object.id) && !!object.sourceRasterId)
      .map(object => object.sourceRasterId!)
    designObjects.value = designObjects.value.filter(object => !expanded.has(object.id) && !groups.has(object.id))
    for (const object of designObjects.value) {
      if (object.kind === 'group') object.childIds = object.childIds.filter(id => !expanded.has(id) && !groups.has(id))
      else if (object.parentId && groups.has(object.parentId)) object.parentId = null
    }
    designObjects.value = designObjects.value.filter(object => object.kind !== 'group' || object.childIds.length > 0)
    for (const object of designObjects.value) {
      if (object.kind === 'vector' && object.sourceRasterId && expanded.has(object.sourceRasterId)) delete object.sourceRasterId
    }
    for (const sourceId of sourceIdsToRestore) {
      const stillReferenced = designObjects.value.some(object => object.kind === 'vector' && object.sourceRasterId === sourceId)
      const source = getObject(sourceId)
      if (!stillReferenced && source?.kind === 'raster') {
        source.referenceOnly = false
        source.visible = true
      }
    }
    setSelection([])
    commitHistory()
    requestCanvasRender()
  }

  function groupSelection() {
    assertEditable()
    const leafIds = selectedLeafIds.value
    if (leafIds.length < 2) return
    const selectedGroups = selectedIds.value.filter(id => getObject(id)?.kind === 'group')
    designObjects.value = designObjects.value.filter(object => !selectedGroups.includes(object.id))
    const group: GroupDesignObject = { id: makeId('group'), kind: 'group', name: `Grupo ${designObjects.value.filter(item => item.kind === 'group').length + 1}`, parentId: null, childIds: leafIds, visible: true, locked: false }
    for (const id of leafIds) {
      const child = getObject(id)
      if (child && child.kind !== 'group') child.parentId = group.id
    }
    designObjects.value.push(group)
    setSelection([group.id])
    commitHistory()
  }

  function ungroupSelection() {
    assertEditable()
    const groupIds = new Set(selectedIds.value.flatMap(id => {
      const object = getObject(id)
      if (object?.kind === 'group') return [id]
      return object?.parentId ? [object.parentId] : []
    }))
    if (!groupIds.size) return
    const children: string[] = []
    for (const groupId of groupIds) {
      const group = getObject(groupId)
      if (!group || group.kind !== 'group') continue
      children.push(...group.childIds)
      for (const childId of group.childIds) {
        const child = getObject(childId)
        if (child) child.parentId = group.parentId
      }
    }
    designObjects.value = designObjects.value.filter(object => !groupIds.has(object.id))
    setSelection(children)
    commitHistory()
  }

  function addConsoleMessage(type: ConsoleMessageType, text: string) {
    consoleMessages.value.push({ id: ++msgCounter, type, text, timestamp: new Date() })
    if (consoleMessages.value.length > 500) consoleMessages.value.splice(0, consoleMessages.value.length - 500)
  }
  function clearConsole() { consoleMessages.value = [] }

  function addImportMessage(type: 'success' | 'warning' | 'error', text: string) {
    const message = { id: makeId('notice'), type, text }
    importMessages.value.push(message)
    window.setTimeout(() => { importMessages.value = importMessages.value.filter(item => item.id !== message.id) }, 6000)
  }

  function clearProject() {
    assertProjectReplaceable()
    replacePlates([makePlate('Mesa 1')])
    projectName.value = 'Sem título'
    projectDirty.value = false
  }

  function toggleCanvasTheme() { canvasTheme.value = canvasTheme.value === 'light' ? 'dark' : 'light' }

  function plateSnapshot(plate: Plate): PlateSnapshot {
    return { objects: cloneData(serializableObjects(plate.objects)), layers: cloneData(plate.layers), material: cloneData(plate.material) }
  }

  function makePlate(name: string): Plate {
    return { id: makeId('plate'), name, material: defaultMaterial(machine.value), objects: [], layers: [createLayer('image', PALETTE[0], 0, machine.value.laserMode)] }
  }

  const stopPlateWatches = new Map<string, () => void>()
  function registerPlate(plate: Plate) {
    for (const object of plate.objects) if (object.kind !== 'group') initializeImportedSize(object)
    plateRuntimes.value[plate.id] = { selectedIds: [], activeLayerId: plate.layers[0]?.id ?? '', history: [plateSnapshot(plate)], redoHistory: [], viewport: null, revision: 0, generatedGcode: '', gcodeStats: null, gcodeDirty: true }
    stopPlateWatches.set(plate.id, watch(() => {
      const current = plates.value.find(p => p.id === plate.id)
      return current ? JSON.stringify(plateSnapshot(current)) : ''
    }, (value, previous) => {
      if (!previous || !value) return
      const runtime = plateRuntimes.value[plate.id]
      if (!runtime) return
      runtime.revision++
      runtime.gcodeDirty = true
      projectDirty.value = true
    }, { flush: 'sync' }))
  }

  function replacePlates(next: Plate[], selectedId = next[0]?.id) {
    assertProjectReplaceable()
    if (!next.length) throw new Error('O projeto precisa conter uma mesa.')
    stopPlateWatches.forEach(stop => stop())
    stopPlateWatches.clear()
    plateRuntimes.value = {}
    plates.value = next
    next.forEach(registerPlate)
    activePlateId.value = next.some(p => p.id === selectedId) ? selectedId! : next[0].id
    requestCanvasRender()
    selectionRevision.value++
  }

  function switchPlate(id: string) {
    if (!plates.value.some(p => p.id === id) || id === activePlateId.value) return
    activePlateId.value = id
    selectionRevision.value++
    requestCanvasRender()
  }

  function createPlate() {
    const plate = makePlate(`Mesa ${plates.value.length + 1}`)
    plates.value.push(plate)
    registerPlate(plate)
    switchPlate(plate.id)
    projectDirty.value = true
    return plate
  }

  function renamePlate(id: string, name: string) {
    assertEditable(id)
    const plate = plates.value.find(p => p.id === id)
    if (plate && name.trim()) { plate.name = name.trim().slice(0, 80); projectDirty.value = true }
  }

  function remapObjects(objects: DesignObject[], layerMap: Map<string, string>) {
    const ids = new Map(objects.map(o => [o.id, makeId(o.kind)]))
    return cloneData(serializableObjects(objects)).map(object => {
      object.id = ids.get(object.id)!
      object.parentId = object.parentId ? ids.get(object.parentId) ?? null : null
      if (object.kind === 'group') object.childIds = object.childIds.flatMap(id => ids.has(id) ? [ids.get(id)!] : [])
      else object.layerId = layerMap.get(object.layerId)!
      if (object.kind === 'vector' && object.sourceRasterId) object.sourceRasterId = ids.get(object.sourceRasterId)
      return object
    })
  }

  function duplicatePlate(id: string) {
    const source = plates.value.find(p => p.id === id)
    if (!source) return
    const plate = cloneData(source)
    plate.id = makeId('plate'); plate.name = `${source.name} cópia`
    const layerMap = new Map(plate.layers.map(l => [l.id, makeId('layer')]))
    plate.layers.forEach(l => { l.id = layerMap.get(l.id)! })
    plate.objects = remapObjects(plate.objects, layerMap)
    plates.value.splice(plates.value.indexOf(source) + 1, 0, plate)
    registerPlate(plate); switchPlate(plate.id); projectDirty.value = true
    return plate
  }

  function removePlate(id: string) {
    assertEditable(id)
    const index = plates.value.findIndex(p => p.id === id)
    if (plates.value.length <= 1 || index < 0) return false
    stopPlateWatches.get(id)?.(); stopPlateWatches.delete(id)
    if (activePlateId.value === id) switchPlate(plates.value[index === 0 ? 1 : index - 1].id)
    plates.value = plates.value.filter(p => p.id !== id); delete plateRuntimes.value[id]
    projectDirty.value = true
    return true
  }

  function reorderPlate(id: string, direction: number) {
    reorderPlateTo(id, plates.value.findIndex(p => p.id === id) + direction)
  }

  function reorderPlateTo(id: string, destination: number) {
    const index = plates.value.findIndex(p => p.id === id)
    if (index < 0 || !Number.isInteger(destination) || destination < 0 || destination >= plates.value.length || index === destination) return
    const next = [...plates.value]
    const [plate] = next.splice(index, 1)
    next.splice(destination, 0, plate)
    plates.value = next
    projectDirty.value = true
  }

  function updatePlateMaterial(material: PlateMaterial, id = activePlateId.value, expectedRevision?: number) {
    assertEditable(id)
    const plate = plates.value.find(p => p.id === id), runtime = plateRuntimes.value[id]
    if (!plate || !runtime) throw new Error('A mesa não existe mais.')
    if (expectedRevision != null && runtime.revision !== expectedRevision) throw new Error('A mesa mudou. Reabra as configurações antes de salvar.')
    if (typeof material.name !== 'string' || ![material.x, material.y, material.widthMm, material.heightMm].every(Number.isFinite) || material.widthMm <= 0 || material.heightMm <= 0) throw new Error('Informe dimensões positivas e coordenadas válidas.')
    if (JSON.stringify(plate.material) === JSON.stringify(material)) return
    plate.material = cloneData(material)
    pushPlateHistory(plate)
    projectDirty.value = true
    requestCanvasRender()
  }

  function pushPlateHistory(plate: Plate, reset = false) {
    const runtime = plateRuntimes.value[plate.id]
    runtime.history = reset ? [plateSnapshot(plate)] : [...runtime.history, plateSnapshot(plate)].slice(-50)
    runtime.redoHistory = []
    runtime.gcodeDirty = true
  }

  function transferObjects(destinationId: string, move: boolean, sourceId = activePlateId.value, selected = selectedIds.value) {
    assertEditable(sourceId); assertEditable(destinationId)
    const source = plates.value.find(p => p.id === sourceId), destination = plates.value.find(p => p.id === destinationId)
    if (!source || !destination || source === destination) throw new Error('Escolha outra mesa de destino.')
    const included = new Set<string>()
    const include = (id: string) => {
      if (included.has(id)) return
      const object = source.objects.find(o => o.id === id)
      if (!object) return
      included.add(id)
      if (object.kind === 'group') object.childIds.forEach(include)
    }
    selected.forEach(include)
    if (!included.size) return
    const objects = source.objects.filter(o => included.has(o.id))
    const destinationCopy = cloneData(destination)
    const layerMap = new Map<string, string>()
    const equivalent = (layer: LayerSettings) => { const { id, ...settings } = layer; return JSON.stringify(settings) }
    for (const object of objects) {
      if (object.kind === 'group' || layerMap.has(object.layerId)) continue
      const layer = source.layers.find(l => l.id === object.layerId)
      if (!layer) throw new Error('Camada de origem não encontrada.')
      let target = destinationCopy.layers.find(l => equivalent(l) === equivalent(layer))
      if (!target) { target = { ...cloneData(layer), id: makeId('layer') }; destinationCopy.layers.push(target) }
      layerMap.set(layer.id, target.id)
    }
    const copies = remapObjects(objects, layerMap)
    destinationCopy.objects.push(...copies)
    Object.assign(destination, destinationCopy)
    if (move) {
      source.objects = source.objects.filter(o => !included.has(o.id))
      let removed = true
      while (removed) {
        const remaining = new Set(source.objects.map(o => o.id))
        for (const object of source.objects) {
          if (object.kind === 'group') object.childIds = object.childIds.filter(id => remaining.has(id))
          if (object.kind === 'vector' && object.sourceRasterId && !remaining.has(object.sourceRasterId)) delete object.sourceRasterId
        }
        const count = source.objects.length
        source.objects = source.objects.filter(o => o.kind !== 'group' || o.childIds.length)
        removed = source.objects.length !== count
      }
      for (const object of source.objects) {
        if (object.kind === 'raster' && object.referenceOnly && !source.objects.some(o => o.kind === 'vector' && o.sourceRasterId === object.id)) { object.referenceOnly = false; object.visible = true }
      }
      plateRuntimes.value[sourceId].selectedIds = []
      pushPlateHistory(source, true)
    }
    pushPlateHistory(destination, move)
    plateRuntimes.value[destinationId].selectedIds = copies.filter(o => !o.parentId).map(o => o.id)
    projectDirty.value = true; selectionRevision.value++; requestCanvasRender()
  }

  const initial = makePlate('Mesa 1')
  if (Array.isArray(preferences.layers) && preferences.layers.length) initial.layers = preferences.layers.slice(0, 32).map((l, i) => migrateLayer(l, i, machine.value.laserMode))
  replacePlates([initial])
  watch(machineState, () => {
    for (const runtime of Object.values(plateRuntimes.value)) { runtime.gcodeDirty = true; runtime.revision++ }
    projectDirty.value = true
  }, { deep: true, flush: 'sync' })

  let persistTimer: ReturnType<typeof setTimeout> | null = null
  watch([machine, layers, canvasTheme], () => {
    if (persistTimer) clearTimeout(persistTimer)
    persistTimer = setTimeout(() => {
      if (materialLibraryStatus.value !== 'ready') return
      try {
        const current = localStorage.getItem(PREFERENCES_KEY)
        const previous = current ? JSON.parse(current) : {}
        localStorage.setItem(PREFERENCES_KEY, JSON.stringify({ ...previous, machine: machine.value, layers: layers.value, canvasTheme: canvasTheme.value }))
      }
      catch { materialLibraryWarning.value = 'Não foi possível salvar as preferências locais. A biblioteca de materiais permanece separada.' }
    }, 200)
  }, { deep: true })

  resetHistory()

  return {
    plates, activePlateId, activePlate, activeRuntime, plateRuntimes, runningJob, canEditActivePlate,
    assertEditable, assertProjectReplaceable, replacePlates, switchPlate, createPlate, renamePlate, duplicatePlate, removePlate, reorderPlate, reorderPlateTo, updatePlateMaterial, transferObjects,
    machine, layers, materialPresets, designObjects, canvasObjects, selectedIds, selectedLeafIds, selectedObjects,
    selectedObject, selectedObjectId, activeLayerId, activeLayer, activeLayerColor, canvasTheme, canvasRevision,
    selectionRevision, snapEnabled, transformAnchor, aspectLocked, projectName, projectDirty, importMessages,
    workArea, originAlignment, serialConfig, laserSettings, isConnected, controllerProfile, workCoordinatesReady, isHoming, isStreaming, streamProgress,
    generatedGcode, gcodeStats, gcodeEstimate, gcodeDirty, consoleMessages, showGcodePreview, showGcodeModal,
    hasImage, hasGcode, selectionBounds, history, redoHistory,
    getObject, descendantLeafIds, setSelection, canScaleSelection, scaleSelection, requestCanvasRender, applyControllerProfile, commitHistory, resetHistory, undo, redo,
    synchronizeLinkedLayers, applyMaterialToLayer, unlinkLayerMaterial, saveMaterialPreset, deleteMaterialPreset, toggleMaterialFavorite,
    initializeMaterialLibrary, materialLibraryStatus, materialLibraryError, materialLibraryWarning,
    ensureLayer, addLayer, duplicateLayer, removeLayer, reorderLayer, addImportResult, assignSelectionToLayer, applyVectorization, applyCutOutline, updateObject, removeObjects,
    groupSelection, ungroupSelection, addConsoleMessage, clearConsole, addImportMessage, clearProject, toggleCanvasTheme,
  }
})

import { computed, ref, watch } from 'vue'
import { defineStore } from 'pinia'
import type {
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
  OriginAlignment,
  SerialConfig,
  StreamProgress,
  VectorDesignObject,
  VectorizationResult,
} from '@/types'
import { DEFAULT_MACHINE_SETTINGS } from '@/types'
import { getObjectBounds, isLayerCompatible, transformLocalPoint } from '@/utils/designGeometry'
import { isLaserMode } from '@/utils/laserMode'

export interface Point2D { x: number; y: number }

export interface MaterialPresetDraft {
  id?: string
  material: string
  description: string
  operation: LayerMode
  laserMode: LaserMode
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
  if (!isLaserMode(value.laserMode)) errors.push('Selecione M3 constante ou M4 dinâmico para o disparo do laser.')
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
    if (legacy) {
      try { localStorage.setItem(PREFERENCES_KEY, legacy) } catch {}
    }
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

type HistorySnapshot = { objects: DesignObject[]; layers: LayerSettings[] }

export const useAppStore = defineStore('app', () => {
  const preferences = loadPreferences()
  const machine = ref<MachineSettings>({ ...DEFAULT_MACHINE_SETTINGS, ...preferences.machine })
  const layers = ref<LayerSettings[]>(
    Array.isArray(preferences.layers) && preferences.layers.length
      ? preferences.layers.slice(0, 32).map((layer, index) => migrateLayer(layer, index, machine.value.laserMode))
      : [createLayer('image', PALETTE[0], 0, machine.value.laserMode)]
  )
  const materialPresets = ref<MaterialPreset[]>(Array.isArray(preferences.presets) ? preferences.presets : [])
  const designObjects = ref<DesignObject[]>([])
  const selectedIds = ref<string[]>([])
  const activeLayerId = ref(layers.value[0]?.id ?? '')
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
  const generatedGcode = ref('')
  const gcodeStats = ref<{ lineCount: number; estimatedTimeMin: number; moveCount: number; minX: number; minY: number; maxX: number; maxY: number; widthMm: number; heightMm: number } | null>(null)
  const gcodeDirty = ref(true)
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
  const selectedObject = computed(() => selectedIds.value.length === 1 ? getObject(selectedIds.value[0]) ?? null : null)
  const selectedObjectId = computed({
    get: () => selectedIds.value.length === 1 ? selectedIds.value[0] : null,
    set: value => setSelection(value ? [value] : []),
  })
  const canvasObjects = designObjects
  const hasImage = computed(() => designObjects.value.some(object => object.kind !== 'group'))
  const hasGcode = computed(() => generatedGcode.value.length > 0 && !gcodeDirty.value)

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
    Object.assign(machine.value, { widthMm: profile.widthMm, heightMm: profile.heightMm, maxS: profile.maxS })
    workCoordinatesReady.value = false
    projectDirty.value = true
    gcodeDirty.value = true
    requestCanvasRender()
  }

  const history = ref<HistorySnapshot[]>([])
  const redoHistory = ref<HistorySnapshot[]>([])

  function snapshot(): HistorySnapshot {
    return { objects: serializableObjects(designObjects.value), layers: cloneData(layers.value) }
  }

  function snapshotKey(value: HistorySnapshot): string {
    return JSON.stringify(value)
  }

  function resetHistory() {
    history.value = [snapshot()]
    redoHistory.value = []
  }

  function commitHistory(markProjectDirty = true) {
    const next = snapshot()
    if (snapshotKey(history.value[history.value.length - 1] ?? { objects: [], layers: [] }) !== snapshotKey(next)) {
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
    let changed = 0
    for (const layer of layers.value) {
      if (!layer.materialPresetId) continue
      const preset = materialPresets.value.find(item => item.id === layer.materialPresetId && item.operation === layer.mode)
      if (!preset) {
        layer.materialPresetId = null
        changed++
        continue
      }
      const before = `${layer.feedRate}:${layer.minPowerPct}:${layer.maxPowerPct}:${layer.passes}:${layer.laserMode}`
      applyMaterialValues(layer, preset)
      if (before !== `${layer.feedRate}:${layer.minPowerPct}:${layer.maxPowerPct}:${layer.passes}:${layer.laserMode}`) changed++
    }
    return changed
  }

  function replaceHistoryHead() {
    if (history.value.length) history.value[history.value.length - 1] = snapshot()
  }

  function applyMaterialToLayer(layerId: string, presetId: string | null): boolean {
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
    const layer = layers.value.find(item => item.id === layerId)
    if (!layer?.materialPresetId) return false
    layer.materialPresetId = null
    return true
  }

  function saveMaterialPreset(draft: MaterialPresetDraft, layerId: string): MaterialPreset {
    const errors = validateMaterialPresetDraft(draft)
    if (errors.length) throw new Error(errors[0])
    const sourceLayer = layers.value.find(item => item.id === layerId && item.mode === draft.operation)
    if (!sourceLayer) throw new Error('A camada selecionada não é compatível com este material.')
    const existing = draft.id ? materialPresets.value.find(item => item.id === draft.id) : undefined
    if (existing) {
      existing.material = draft.material.trim()
      existing.description = draft.description.trim()
      existing.settings.feedRate = draft.feedRate
      existing.settings.minPowerPct = draft.minPowerPct
      existing.settings.maxPowerPct = draft.maxPowerPct
      existing.settings.passes = draft.passes
      existing.settings.laserMode = draft.laserMode
      existing.updatedAt = new Date().toISOString()
      const linked = layers.value.filter(layer => layer.materialPresetId === existing.id && layer.mode === existing.operation)
      linked.forEach(layer => applyMaterialValues(layer, existing))
      if (linked.length) {
        projectDirty.value = true
        gcodeDirty.value = true
        replaceHistoryHead()
      }
      return existing
    }
    const preset: MaterialPreset = {
      id: makeId('preset'), material: draft.material.trim(), thicknessMm: null,
      operation: draft.operation, description: draft.description.trim(),
      settings: {
        laserMode: draft.laserMode,
        feedRate: draft.feedRate, minPowerPct: draft.minPowerPct, maxPowerPct: draft.maxPowerPct,
        passes: draft.passes, lineSpacing: sourceLayer.lineSpacing, linesPerMm: sourceLayer.linesPerMm,
        dpi: sourceLayer.dpi, dither: sourceLayer.dither, conversionTool: sourceLayer.conversionTool,
        ditherAlgorithm: sourceLayer.ditherAlgorithm, scanDirection: sourceLayer.scanDirection,
      },
      updatedAt: new Date().toISOString(),
    }
    materialPresets.value.push(preset)
    applyMaterialToLayer(sourceLayer.id, preset.id)
    return preset
  }

  function deleteMaterialPreset(id: string): boolean {
    const index = materialPresets.value.findIndex(item => item.id === id)
    if (index < 0) return false
    materialPresets.value.splice(index, 1)
    const linked = layers.value.filter(layer => layer.materialPresetId === id)
    linked.forEach(layer => { layer.materialPresetId = null })
    if (linked.length) {
      projectDirty.value = true
      gcodeDirty.value = true
      replaceHistoryHead()
    }
    return true
  }

  function restoreSnapshot(value: HistorySnapshot) {
    const retainedSelection = selectedIds.value.filter(id => value.objects.some(object => object.id === id))
    designObjects.value = serializableObjects(value.objects)
    layers.value = cloneData(value.layers)
    synchronizeLinkedLayers()
    if (!layers.value.some(layer => layer.id === activeLayerId.value)) activeLayerId.value = layers.value[0]?.id ?? ''
    selectedIds.value = retainedSelection
    selectionRevision.value++
    projectDirty.value = true
    gcodeDirty.value = true
    requestCanvasRender()
  }

  function undo() {
    if (history.value.length <= 1) return
    redoHistory.value.push(history.value.pop()!)
    restoreSnapshot(history.value[history.value.length - 1])
  }

  function redo() {
    const next = redoHistory.value.pop()
    if (!next) return
    history.value.push(next)
    restoreSnapshot(next)
  }

  function ensureLayer(mode: LayerMode, color?: string, name?: string): LayerSettings {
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
    const layer = createLayer(mode, PALETTE[layers.value.length % PALETTE.length], layers.value.length, machine.value.laserMode)
    layers.value.push(layer)
    activeLayerId.value = layer.id
    commitHistory()
    return layer
  }

  function duplicateLayer(id: string) {
    const source = layers.value.find(layer => layer.id === id)
    if (!source) return
    const copy = { ...cloneData(source), id: makeId('layer'), name: `${source.name} cópia`, color: PALETTE[layers.value.length % PALETTE.length] }
    layers.value.splice(layers.value.indexOf(source) + 1, 0, copy)
    activeLayerId.value = copy.id
    commitHistory()
  }

  function removeLayer(id: string) {
    if (layers.value.length <= 1 || designObjects.value.some(object => object.kind !== 'group' && object.layerId === id)) return false
    layers.value = layers.value.filter(layer => layer.id !== id)
    activeLayerId.value = layers.value[0]?.id ?? ''
    commitHistory()
    return true
  }

  function reorderLayer(from: number, to: number) {
    if (from === to || from < 0 || to < 0 || from >= layers.value.length || to >= layers.value.length) return
    const [layer] = layers.value.splice(from, 1)
    layers.value.splice(to, 0, layer)
    commitHistory()
  }

  function addImportResult(result: ImportResult) {
    const layerMap = new Map<string, string>()
    result.suggestedLayers.forEach(suggestion => {
      layerMap.set(suggestion.key, ensureLayer(suggestion.mode, suggestion.color, suggestion.name).id)
    })
    for (const object of result.objects) {
      if (object.kind !== 'group') object.layerId = layerMap.get(object.layerId) ?? ensureLayer(object.kind === 'raster' ? 'image' : 'line', object.sourceColor).id
      designObjects.value.push(object)
    }
    const roots = result.objects.filter(object => !object.parentId).map(object => object.id)
    setSelection(roots.length === 1 ? roots : result.objects.filter(object => object.kind !== 'group').map(object => object.id))
    result.warnings.forEach(text => addImportMessage('warning', text))
    commitHistory()
    requestCanvasRender()
  }

  function assignSelectionToLayer(layerId: string): { changedIds: string[]; ignoredIds: string[] } {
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
    const object = getObject(id)
    if (!object || object.kind === 'group') return
    Object.assign(object, patch)
  }

  function removeObjects(ids: string[]) {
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
    designObjects.value = []
    selectedIds.value = []
    projectName.value = 'Sem título'
    generatedGcode.value = ''
    gcodeDirty.value = true
    projectDirty.value = false
    requestCanvasRender()
    resetHistory()
  }

  function toggleCanvasTheme() { canvasTheme.value = canvasTheme.value === 'light' ? 'dark' : 'light' }

  let persistTimer: ReturnType<typeof setTimeout> | null = null
  watch([machine, layers, materialPresets, canvasTheme], () => {
    if (persistTimer) clearTimeout(persistTimer)
    persistTimer = setTimeout(() => {
      try { localStorage.setItem(PREFERENCES_KEY, JSON.stringify({ machine: machine.value, layers: layers.value, presets: materialPresets.value, canvasTheme: canvasTheme.value })) } catch {}
    }, 200)
  }, { deep: true })

  synchronizeLinkedLayers()
  resetHistory()

  return {
    machine, layers, materialPresets, designObjects, canvasObjects, selectedIds, selectedLeafIds, selectedObjects,
    selectedObject, selectedObjectId, activeLayerId, activeLayer, activeLayerColor, canvasTheme, canvasRevision,
    selectionRevision, snapEnabled, transformAnchor, aspectLocked, projectName, projectDirty, importMessages,
    workArea, originAlignment, serialConfig, laserSettings, isConnected, controllerProfile, workCoordinatesReady, isHoming, isStreaming, streamProgress,
    generatedGcode, gcodeStats, gcodeDirty, consoleMessages, showGcodePreview, showGcodeModal,
    hasImage, hasGcode, selectionBounds, history, redoHistory,
    getObject, descendantLeafIds, setSelection, requestCanvasRender, applyControllerProfile, commitHistory, resetHistory, undo, redo,
    synchronizeLinkedLayers, applyMaterialToLayer, unlinkLayerMaterial, saveMaterialPreset, deleteMaterialPreset,
    ensureLayer, addLayer, duplicateLayer, removeLayer, reorderLayer, addImportResult, assignSelectionToLayer, applyVectorization, applyCutOutline, updateObject, removeObjects,
    groupSelection, ungroupSelection, addConsoleMessage, clearConsole, addImportMessage, clearProject, toggleCanvasTheme,
  }
})

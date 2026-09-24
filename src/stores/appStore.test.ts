import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import type { CutOutlineResult, RasterDesignObject, VectorDesignObject } from '@/types'
import { createLayer, toCanvasCoords, toMachineCoords, useAppStore, validateMaterialPresetDraft } from './appStore'

Object.defineProperty(globalThis, 'localStorage', {
  value: { getItem: () => null, setItem: () => undefined },
  configurable: true,
})

describe('atribuição de camada', () => {
  beforeEach(() => setActivePinia(createPinia()))

  it('altera só objetos compatíveis e preserva a seleção em uma seleção mista', () => {
    const store = useAppStore()
    const imageLayer = { ...createLayer('image'), id: 'image' }
    const lineLayer = { ...createLayer('line'), id: 'line' }
    store.layers = [imageLayer, lineLayer]
    const common = { parentId: null, x: 1, y: 1, widthMm: 10, heightMm: 10, sourceWidthMm: 10, sourceHeightMm: 10, rotation: 0, flipX: false, flipY: false, visible: true, locked: false }
    const raster = { ...common, id: 'raster', kind: 'raster', name: 'Imagem', layerId: 'image' } as RasterDesignObject
    const vector = { ...common, id: 'vector', kind: 'vector', name: 'Vetor', layerId: 'image', contours: [] } as VectorDesignObject
    store.designObjects = [raster, vector]
    store.setSelection(['raster', 'vector'])
    store.resetHistory()

    const result = store.assignSelectionToLayer('line')

    expect(result).toEqual({ changedIds: ['vector'], ignoredIds: ['raster'] })
    expect(raster.layerId).toBe('image')
    expect(vector.layerId).toBe('line')
    expect(store.selectedIds).toEqual(['raster', 'vector'])
    expect(store.history).toHaveLength(2)
  })

  it('mantém IDs selecionados no undo e redo quando os objetos continuam existindo', () => {
    const store = useAppStore()
    const layer = { ...createLayer('image'), id: 'image' }
    store.layers = [layer]
    const raster = { id: 'raster', kind: 'raster', name: 'Imagem', layerId: 'image', parentId: null, x: 1, y: 1, widthMm: 10, heightMm: 10, sourceWidthMm: 10, sourceHeightMm: 10, rotation: 0, flipX: false, flipY: false, visible: true, locked: false } as RasterDesignObject
    store.designObjects = [raster]
    store.setSelection(['raster'])
    store.resetHistory()
    raster.x = 8
    store.commitHistory()

    store.undo()
    expect(store.selectedIds).toEqual(['raster'])
    expect((store.getObject('raster') as RasterDesignObject).x).toBe(1)

    store.redo()
    expect(store.selectedIds).toEqual(['raster'])
    expect((store.getObject('raster') as RasterDesignObject).x).toBe(8)
  })

  it('aplica a vetorização em um único histórico e recupera a fonte ao excluir o último vetor', () => {
    const store = useAppStore()
    store.machine.laserMode = 'constant'
    const imageLayer = { ...createLayer('image'), id: 'image' }
    store.layers = [imageLayer]
    const raster = { id: 'raster', kind: 'raster', name: 'Logo', layerId: 'image', parentId: null, x: 2, y: 3, widthMm: 20, heightMm: 10, sourceWidthMm: 20, sourceHeightMm: 10, rotation: 15, flipX: true, flipY: false, visible: true, locked: false } as RasterDesignObject
    store.designObjects = [raster]
    store.setSelection(['raster'])
    store.resetHistory()

    const vector = store.applyVectorization('raster', {
      contours: [{ points: [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 10 }, { x: 0, y: 10 }], closed: true, fill: null, stroke: '#111827', fillRule: 'evenodd' }],
      sourceWidthMm: 20,
      sourceHeightMm: 10,
      stats: { contourCount: 1, pointCount: 4 },
      warnings: [],
    })

    expect(store.history).toHaveLength(2)
    expect(store.selectedIds).toEqual([vector.id])
    expect(vector.sourceRasterId).toBe('raster')
    expect(vector.rotation).toBe(15)
    expect(raster.referenceOnly).toBe(true)
    expect(raster.visible).toBe(false)
    expect(store.layers.find(layer => layer.id === vector.layerId)?.mode).toBe('line')
    expect(store.layers.find(layer => layer.id === vector.layerId)?.laserMode).toBe('constant')

    store.removeObjects([vector.id])
    expect(store.getObject('raster')).toMatchObject({ referenceOnly: false, visible: true })
  })

  it('cria corte destacado independente em camada de linha e preserva a imagem', () => {
    const store = useAppStore()
    const imageLayer = { ...createLayer('image'), id: 'image' }
    store.layers = [imageLayer]
    const raster = { id: 'raster', kind: 'raster', name: 'Arte', layerId: 'image', parentId: null, x: 10, y: 20, widthMm: 30, heightMm: 20, sourceWidthMm: 30, sourceHeightMm: 20, rotation: 0, flipX: false, flipY: false, visible: true, locked: false } as RasterDesignObject
    store.designObjects = [raster]
    store.setSelection(['raster'])
    store.resetHistory()
    store.gcodeDirty = false
    const result: CutOutlineResult = {
      contours: [{ points: [{ x: 0, y: 0 }, { x: 14, y: 0 }, { x: 14, y: 12 }, { x: 0, y: 12 }], closed: true, fill: null, stroke: '#dc2626', fillRule: 'nonzero' }],
      widthMm: 14, heightMm: 12, centerXmm: 7, centerYmm: 6,
    }

    const vector = store.applyCutOutline('raster', result)

    expect(store.history).toHaveLength(2)
    expect(store.selectedIds).toEqual([vector.id])
    expect(raster).toMatchObject({ visible: true })
    expect(raster.referenceOnly).toBeUndefined()
    expect(vector).toMatchObject({ x: 10, y: 20, widthMm: 14, heightMm: 12, rotation: 0 })
    expect(vector.sourceRasterId).toBeUndefined()
    expect(store.layers.find(layer => layer.id === vector.layerId)).toMatchObject({ name: 'Corte destacado', mode: 'line' })
    expect(store.gcodeDirty).toBe(true)

    store.undo()
    expect(store.getObject(vector.id)).toBeUndefined()
    expect(store.getObject('raster')).toMatchObject({ visible: true })
    store.redo()
    expect(store.getObject(vector.id)).toMatchObject({ name: 'Arte — corte destacado' })
  })

  it('mantém o vetor e remove o vínculo quando a referência é excluída explicitamente', () => {
    const store = useAppStore()
    store.layers = [{ ...createLayer('image'), id: 'image' }, { ...createLayer('line'), id: 'line' }]
    const raster = { id: 'raster', kind: 'raster', name: 'Fonte', layerId: 'image', parentId: null, x: 0, y: 0, widthMm: 10, heightMm: 10, sourceWidthMm: 10, sourceHeightMm: 10, rotation: 0, flipX: false, flipY: false, visible: false, locked: false, referenceOnly: true } as RasterDesignObject
    const vector = { id: 'vector', kind: 'vector', name: 'Corte', layerId: 'line', parentId: null, x: 0, y: 0, widthMm: 10, heightMm: 10, sourceWidthMm: 10, sourceHeightMm: 10, rotation: 0, flipX: false, flipY: false, visible: true, locked: false, contours: [], sourceRasterId: 'raster' } as VectorDesignObject
    store.designObjects = [raster, vector]
    store.resetHistory()

    store.removeObjects(['raster'])

    expect(store.getObject('raster')).toBeUndefined()
    expect(store.getObject('vector')).toMatchObject({ id: 'vector' })
    expect((store.getObject('vector') as VectorDesignObject).sourceRasterId).toBeUndefined()
  })

  it('cria um material, vincula e aplica seus valores à camada', () => {
    const store = useAppStore()
    const layer = { ...createLayer('line'), id: 'line' }
    store.layers = [layer]
    store.resetHistory()

    const preset = store.saveMaterialPreset({ material: 'MDF 3 mm', description: 'Corte limpo', operation: 'line', laserMode: 'dynamic', feedRate: 650, minPowerPct: 10, maxPowerPct: 92, passes: 3 }, layer.id)

    expect(layer).toMatchObject({ materialPresetId: preset.id, feedRate: 650, maxPowerPct: 92, passes: 3 })
    expect(store.history).toHaveLength(2)
  })

  it('editar um material atualiza todas as camadas vinculadas', () => {
    const store = useAppStore()
    const first = { ...createLayer('line'), id: 'first' }
    const second = { ...createLayer('line'), id: 'second' }
    store.layers = [first, second]
    const preset = store.saveMaterialPreset({ material: 'Acrílico', description: '', operation: 'line', laserMode: 'dynamic', feedRate: 500, minPowerPct: 10, maxPowerPct: 80, passes: 2 }, first.id)
    store.applyMaterialToLayer(second.id, preset.id)

    store.saveMaterialPreset({ id: preset.id, material: 'Acrílico preto', description: 'Atualizado', operation: 'line', laserMode: 'dynamic', feedRate: 350, minPowerPct: 15, maxPowerPct: 95, passes: 4 }, first.id)

    expect(first).toMatchObject({ feedRate: 350, maxPowerPct: 95, passes: 4 })
    expect(second).toMatchObject({ feedRate: 350, maxPowerPct: 95, passes: 4 })
  })

  it('limita o material ao mesmo tipo de impressão da camada', () => {
    const store = useAppStore()
    const imageLayer = { ...createLayer('image'), id: 'image' }
    const lineLayer = { ...createLayer('line'), id: 'line' }
    store.layers = [imageLayer, lineLayer]
    const preset = store.saveMaterialPreset({ material: 'MDF para gravar', description: '', operation: 'image', laserMode: 'dynamic', feedRate: 800, minPowerPct: 10, maxPowerPct: 70, passes: 2 }, imageLayer.id)

    expect(store.applyMaterialToLayer(lineLayer.id, preset.id)).toBe(false)
    expect(lineLayer.materialPresetId).toBeNull()
    expect(imageLayer.materialPresetId).toBe(preset.id)
  })

  it('desvincula ajuste manual e preserva valores ao excluir material', () => {
    const store = useAppStore()
    const first = { ...createLayer('line'), id: 'first' }
    const second = { ...createLayer('line'), id: 'second' }
    store.layers = [first, second]
    const preset = store.saveMaterialPreset({ material: 'Madeira', description: '', operation: 'line', laserMode: 'dynamic', feedRate: 700, minPowerPct: 10, maxPowerPct: 90, passes: 2 }, first.id)
    store.applyMaterialToLayer(second.id, preset.id)

    store.unlinkLayerMaterial(first.id)
    first.feedRate = 900
    store.deleteMaterialPreset(preset.id)

    expect(first).toMatchObject({ materialPresetId: null, feedRate: 900 })
    expect(second).toMatchObject({ materialPresetId: null, feedRate: 700, maxPowerPct: 90, passes: 2 })
  })

  it('remove vínculo inexistente sem alterar os valores copiados', () => {
    const store = useAppStore()
    const layer = { ...createLayer('image'), id: 'image', materialPresetId: 'ausente', feedRate: 333, maxPowerPct: 44, passes: 5 }
    store.layers = [layer]

    store.synchronizeLinkedLayers()

    expect(layer).toMatchObject({ materialPresetId: null, feedRate: 333, maxPowerPct: 44, passes: 5 })
  })

  it('valida os campos obrigatórios e limites do material', () => {
    expect(validateMaterialPresetDraft({ material: '', description: '', operation: 'line', laserMode: 'dynamic', feedRate: 0, minPowerPct: -1, maxPowerPct: 101, passes: 1.5 })).toHaveLength(5)
    expect(validateMaterialPresetDraft({ material: 'MDF', description: '', operation: 'line', laserMode: 'dynamic', feedRate: 1000, minPowerPct: 20, maxPowerPct: 80, passes: 2 })).toEqual([])
    expect(validateMaterialPresetDraft({ material: 'MDF', description: '', operation: 'line', laserMode: 'constant', feedRate: 1000, minPowerPct: 80, maxPowerPct: 20, passes: 2 })).toEqual([])
  })
})

describe('disparo e persistência das camadas', () => {
  beforeEach(() => setActivePinia(createPinia()))
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers() })

  it.each(['image', 'line', 'fill'] as const)('copia o padrão ao criar %s e mantém a camada independente', mode => {
    const store = useAppStore()
    store.machine.laserMode = 'constant'
    const layer = store.addLayer(mode)
    expect(layer.laserMode).toBe('constant')
    store.machine.laserMode = 'dynamic'
    layer.mode = mode === 'line' ? 'fill' : 'line'
    expect(layer.laserMode).toBe('constant')
    expect(store.laserSettings.laserMode).toBe('constant')
    store.duplicateLayer(layer.id)
    expect(store.activeLayer.laserMode).toBe('constant')
    expect(store.addLayer(mode).laserMode).toBe('dynamic')
  })

  it('copia o padrão em camadas criadas por importação', () => {
    const store = useAppStore()
    store.layers = []
    store.machine.laserMode = 'constant'
    store.addImportResult({ objects: [], warnings: [], suggestedLayers: [
      { key: 'raster', mode: 'image', color: '#000', name: 'Imagem' },
      { key: 'stroke', mode: 'line', color: '#f00', name: 'Linha' },
      { key: 'fill', mode: 'fill', color: '#00f', name: 'Preenchimento' },
    ] })
    expect(store.layers.map(layer => layer.laserMode)).toEqual(['constant', 'constant', 'constant'])
  })

  it('desvincula edição manual, invalida G-code e restaura o disparo e vínculo em undo/redo', () => {
    const store = useAppStore()
    const layer = store.addLayer('line')
    const preset = store.saveMaterialPreset({ material: 'MDF', description: '', operation: 'line', laserMode: 'dynamic', feedRate: 650, minPowerPct: 10, maxPowerPct: 90, passes: 1 }, layer.id)
    store.generatedGcode = 'M4 S0'
    store.gcodeDirty = false
    store.projectDirty = false
    layer.laserMode = 'constant'
    store.unlinkLayerMaterial(layer.id)
    store.commitHistory()
    expect(store.hasGcode).toBe(false)
    expect(store.projectDirty).toBe(true)
    store.undo()
    expect(store.activeLayer).toMatchObject({ laserMode: 'dynamic', materialPresetId: preset.id })
    store.redo()
    expect(store.activeLayer).toMatchObject({ laserMode: 'constant', materialPresetId: null })
  })

  it('migra preferências antigas e persiste disparos independentes e materiais', async () => {
    vi.useFakeTimers()
    const { laserMode: _mode, ...oldLayer } = createLayer('line')
    const getItem = vi.spyOn(localStorage, 'getItem').mockReturnValue(JSON.stringify({ machine: { laserMode: 'constant' }, layers: [oldLayer] }))
    const setItem = vi.spyOn(localStorage, 'setItem')
    const store = useAppStore()
    expect(store.activeLayer.laserMode).toBe('constant')
    store.machine.laserMode = 'dynamic'
    store.saveMaterialPreset({ material: 'MDF', description: '', operation: 'line', laserMode: 'constant', feedRate: 650, minPowerPct: 0, maxPowerPct: 90, passes: 1 }, store.activeLayer.id)
    await nextTick()
    vi.advanceTimersByTime(250)
    const saved = setItem.mock.calls[setItem.mock.calls.length - 1]
    expect(saved[0]).toBe('lazentrix.preferences.v2')
    const preferences = JSON.parse(saved[1])
    expect(preferences.layers[0].laserMode).toBe('constant')
    expect(preferences.presets[0].settings.laserMode).toBe('constant')
    getItem.mockReturnValue(saved[1])
    setActivePinia(createPinia())
    expect(useAppStore().activeLayer.laserMode).toBe('constant')
  })

  it('aplica M3/M4 dos materiais e preserva o disparo ao aplicar materiais antigos', () => {
    const store = useAppStore()
    const first = store.addLayer('line'), second = store.addLayer('line')
    const draft = { material: 'MDF', description: '', operation: 'line' as const, laserMode: 'constant' as const, feedRate: 650, minPowerPct: 0, maxPowerPct: 90, passes: 1 }
    const preset = store.saveMaterialPreset(draft, first.id)
    store.applyMaterialToLayer(second.id, preset.id)
    expect([first.laserMode, second.laserMode]).toEqual(['constant', 'constant'])
    delete preset.settings.laserMode
    second.laserMode = 'dynamic'
    store.applyMaterialToLayer(second.id, preset.id)
    store.synchronizeLinkedLayers()
    expect([first.laserMode, second.laserMode]).toEqual(['constant', 'dynamic'])
    store.saveMaterialPreset({ ...draft, id: preset.id, laserMode: 'dynamic' }, first.id)
    expect([first.laserMode, second.laserMode]).toEqual(['dynamic', 'dynamic'])
    store.deleteMaterialPreset(preset.id)
    expect(second).toMatchObject({ laserMode: 'dynamic', materialPresetId: null })
  })
})

describe('coordenadas da máquina', () => {
  const workArea = { widthMm: 200, heightMm: 100 }

  it.each([
    ['esquerda', { x: 0, y: 100 }, { x: 0, y: 0 }],
    ['centro', { x: 100, y: 50 }, { x: 0, y: 0 }],
    ['direita', { x: 200, y: 100 }, { x: 0, y: 0 }],
  ] as const)('posiciona a origem %s no ponto correto da mesa', (alignment, canvasPoint, machinePoint) => {
    expect(toCanvasCoords(machinePoint.x, machinePoint.y, workArea, alignment)).toEqual(canvasPoint)
    expect(toMachineCoords(canvasPoint.x, canvasPoint.y, workArea, alignment)).toEqual(machinePoint)
  })

  it('mantém uma posição ao converter da mesa para a máquina e de volta', () => {
    const canvasPoint = { x: 35.5, y: 72.25 }
    for (const alignment of ['esquerda', 'centro', 'direita'] as const) {
      const machinePoint = toMachineCoords(canvasPoint.x, canvasPoint.y, workArea, alignment)
      expect(toCanvasCoords(machinePoint.x, machinePoint.y, workArea, alignment)).toEqual(canvasPoint)
    }
  })
})

describe('aprovação do G-code', () => {
  beforeEach(() => setActivePinia(createPinia()))

  it('invalida o G-code aprovado após uma alteração no trabalho', () => {
    const store = useAppStore()
    store.generatedGcode = 'G90\nG0 X0 Y0'
    store.gcodeStats = { lineCount: 2, estimatedTimeMin: 0, moveCount: 1, minX: 0, minY: 0, maxX: 0, maxY: 0, widthMm: 0, heightMm: 0 }
    store.gcodeDirty = false

    expect(store.hasGcode).toBe(true)
    store.commitHistory()
    expect(store.hasGcode).toBe(false)
  })

  it('aplica os limites da controladora sem reaproveitar o G-code aprovado', () => {
    const store = useAppStore()
    store.generatedGcode = 'G90\nG0 X0 Y0'
    store.gcodeStats = { lineCount: 2, estimatedTimeMin: 0, moveCount: 1, minX: 0, minY: 0, maxX: 0, maxY: 0, widthMm: 0, heightMm: 0 }
    store.gcodeDirty = false
    store.workCoordinatesReady = true

    store.applyControllerProfile({
      identity: 'GRBL', settingsText: '', homingEnabled: true, homingDirectionMask: 3,
      maxS: 1000, widthMm: 130, heightMm: 130,
    })

    expect(store.machine).toMatchObject({ widthMm: 130, heightMm: 130, maxS: 1000 })
    expect(store.hasGcode).toBe(false)
    expect(store.workCoordinatesReady).toBe(false)
  })
})

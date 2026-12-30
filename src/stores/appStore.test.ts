import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import type { CutOutlineResult, RasterDesignObject, VectorDesignObject } from '@/types'
import { createLayer, toCanvasCoords, toMachineCoords, useAppStore, validateMaterialPresetDraft } from './appStore'
import { generateCustomCutOutline } from '@/utils/cutOutline'
import { objectCanvasPoints } from '@/utils/designGeometry'
import { MATERIAL_LIBRARY_KEY } from '@/utils/materialLibrary'

const preferenceMemory = new Map<string, string>()
beforeEach(() => { preferenceMemory.clear(); vi.useFakeTimers() })
afterEach(() => { vi.clearAllTimers(); vi.restoreAllMocks(); vi.useRealTimers() })

Object.defineProperty(globalThis, 'localStorage', {
  value: { getItem: (key: string) => preferenceMemory.get(key) ?? null, setItem: (key: string, value: string) => { preferenceMemory.set(key, value) } },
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
    expect(vector).toMatchObject({ importedWidthMm: 20, importedHeightMm: 10 })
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
    expect(vector).toMatchObject({ importedWidthMm: 14, importedHeightMm: 12 })
    expect(vector.sourceRasterId).toBeUndefined()
    expect(store.layers.find(layer => layer.id === vector.layerId)).toMatchObject({ name: 'Corte destacado', mode: 'line' })
    expect(store.gcodeDirty).toBe(true)

    store.undo()
    expect(store.getObject(vector.id)).toBeUndefined()
    expect(store.getObject('raster')).toMatchObject({ visible: true })
    store.redo()
    expect(store.getObject(vector.id)).toMatchObject({ name: 'Arte — corte destacado' })
  })

  it('posiciona a prévia personalizada fora do centro de uma imagem girada e espelhada', () => {
    const store = useAppStore()
    const imageLayer = { ...createLayer('image'), id: 'image' }
    store.layers = [imageLayer]
    const raster = {
      id: 'raster', kind: 'raster', name: 'Arte', layerId: 'image', parentId: null,
      x: 10, y: 20, widthMm: 30, heightMm: 20, sourceWidthMm: 30, sourceHeightMm: 20,
      rotation: 90, flipX: true, flipY: true, visible: true, locked: false,
    } as RasterDesignObject
    store.designObjects = [raster]
    store.resetHistory()

    const result = generateCustomCutOutline('triangle', { x: -2, y: 3, widthMm: 14, heightMm: 12 })
    const vector = store.applyCutOutline(raster.id, result!)

    expect(vector).toMatchObject({ widthMm: 14, heightMm: 12, rotation: 90, flipX: false, flipY: false })
    expect(objectCanvasPoints(vector)).toEqual([
      { x: expect.closeTo(32), y: expect.closeTo(20) },
      { x: expect.closeTo(20), y: expect.closeTo(27) },
      { x: expect.closeTo(20), y: expect.closeTo(13) },
    ])
    expect(store.layers.find(layer => layer.id === vector.layerId)).toMatchObject({ name: 'Corte destacado', mode: 'line' })
    expect(store.getObject(raster.id)).toMatchObject({ visible: true, flipX: true, flipY: true })

    store.undo()
    expect(store.getObject(vector.id)).toBeUndefined()
    expect(store.getObject(raster.id)).toMatchObject({ visible: true })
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

  it('cria um material, vincula e aplica seus valores à camada', async () => {
    const store = useAppStore()
    const layer = { ...createLayer('line'), id: 'line' }
    store.layers = [layer]
    store.resetHistory()

    const preset = await store.saveMaterialPreset({ material: 'MDF 3 mm', description: 'Corte limpo', operation: 'line', laserMode: 'dynamic', feedRate: 650, minPowerPct: 10, maxPowerPct: 92, passes: 3 }, layer.id)

    expect(layer).toMatchObject({ materialPresetId: preset.id, feedRate: 650, maxPowerPct: 92, passes: 3 })
    expect(store.history).toHaveLength(2)
  })

  it('editar um material conserva as cópias aplicadas às camadas', async () => {
    const store = useAppStore()
    const first = { ...createLayer('line'), id: 'first' }
    const second = { ...createLayer('line'), id: 'second' }
    store.layers = [first, second]
    const preset = await store.saveMaterialPreset({ material: 'Acrílico', description: '', operation: 'line', laserMode: 'dynamic', feedRate: 500, minPowerPct: 10, maxPowerPct: 80, passes: 2 }, first.id)
    store.applyMaterialToLayer(second.id, preset.id)

    await store.saveMaterialPreset({ id: preset.id, material: 'Acrílico preto', description: 'Atualizado', operation: 'line', laserMode: 'dynamic', feedRate: 350, minPowerPct: 15, maxPowerPct: 95, passes: 4 }, first.id)

    expect(first).toMatchObject({ feedRate: 500, maxPowerPct: 80, passes: 2 })
    expect(second).toMatchObject({ feedRate: 500, maxPowerPct: 80, passes: 2 })
    store.applyMaterialToLayer(first.id, preset.id)
    expect(first).toMatchObject({ feedRate: 350, maxPowerPct: 95, passes: 4 })
    expect(second.feedRate).toBe(500)
  })

  it('limita o material ao mesmo tipo de impressão da camada', async () => {
    const store = useAppStore()
    const imageLayer = { ...createLayer('image'), id: 'image' }
    const lineLayer = { ...createLayer('line'), id: 'line' }
    store.layers = [imageLayer, lineLayer]
    const preset = await store.saveMaterialPreset({ material: 'MDF para gravar', description: '', operation: 'image', laserMode: 'dynamic', feedRate: 800, minPowerPct: 10, maxPowerPct: 70, passes: 2 }, imageLayer.id)

    expect(store.applyMaterialToLayer(lineLayer.id, preset.id)).toBe(false)
    expect(lineLayer.materialPresetId).toBeNull()
    expect(imageLayer.materialPresetId).toBe(preset.id)
  })

  it('desvincula ajuste manual e preserva valores ao excluir material', async () => {
    const store = useAppStore()
    const first = { ...createLayer('line'), id: 'first' }
    const second = { ...createLayer('line'), id: 'second' }
    store.layers = [first, second]
    const preset = await store.saveMaterialPreset({ material: 'Madeira', description: '', operation: 'line', laserMode: 'dynamic', feedRate: 700, minPowerPct: 10, maxPowerPct: 90, passes: 2 }, first.id)
    store.applyMaterialToLayer(second.id, preset.id)

    store.unlinkLayerMaterial(first.id)
    first.feedRate = 900
    await store.deleteMaterialPreset(preset.id)

    expect(first).toMatchObject({ materialPresetId: null, feedRate: 900 })
    expect(second).toMatchObject({ materialPresetId: preset.id, feedRate: 700, maxPowerPct: 90, passes: 2 })
  })

  it('remove vínculo inexistente sem alterar os valores copiados', async () => {
    const store = useAppStore()
    const layer = { ...createLayer('image'), id: 'image', materialPresetId: 'ausente', feedRate: 333, maxPowerPct: 44, passes: 5 }
    store.layers = [layer]

    await store.initializeMaterialLibrary()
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

  it('desvincula edição manual, invalida G-code e restaura o disparo e vínculo em undo/redo', async () => {
    const store = useAppStore()
    const layer = store.addLayer('line')
    const preset = await store.saveMaterialPreset({ material: 'MDF', description: '', operation: 'line', laserMode: 'dynamic', feedRate: 650, minPowerPct: 10, maxPowerPct: 90, passes: 1 }, layer.id)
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
    preferenceMemory.set('lasercnc.preferences.v2', JSON.stringify({ machine: { laserMode: 'constant' }, layers: [oldLayer] }))
    const setItem = vi.spyOn(localStorage, 'setItem')
    const store = useAppStore()
    expect(store.activeLayer.laserMode).toBe('constant')
    store.machine.laserMode = 'dynamic'
    await store.saveMaterialPreset({ material: 'MDF', description: '', operation: 'line', laserMode: 'constant', feedRate: 650, minPowerPct: 0, maxPowerPct: 90, passes: 1 }, store.activeLayer.id)
    await nextTick()
    vi.advanceTimersByTime(250)
    const saved = setItem.mock.calls[setItem.mock.calls.length - 1]
    expect(saved[0]).toBe('lazentrix.preferences.v2')
    const preferences = JSON.parse(saved[1])
    expect(preferences.layers[0].laserMode).toBe('constant')
    expect(JSON.parse(preferenceMemory.get('lazentrix.material-presets')!).presets[0].settings.laserMode).toBe('constant')
    preferenceMemory.set(saved[0], saved[1])
    setActivePinia(createPinia())
    expect(useAppStore().activeLayer.laserMode).toBe('constant')
  })

  it('aplica M3/M4 dos materiais e preserva o disparo ao aplicar materiais antigos', async () => {
    const store = useAppStore()
    const first = store.addLayer('line'), second = store.addLayer('line')
    const draft = { material: 'MDF', description: '', operation: 'line' as const, laserMode: 'constant' as const, feedRate: 650, minPowerPct: 0, maxPowerPct: 90, passes: 1 }
    const preset = await store.saveMaterialPreset(draft, first.id)
    store.applyMaterialToLayer(second.id, preset.id)
    expect([first.laserMode, second.laserMode]).toEqual(['constant', 'constant'])
    delete preset.settings.laserMode
    second.laserMode = 'dynamic'
    store.applyMaterialToLayer(second.id, preset.id)
    store.synchronizeLinkedLayers()
    expect([first.laserMode, second.laserMode]).toEqual(['constant', 'dynamic'])
    await store.saveMaterialPreset({ ...draft, id: preset.id, laserMode: 'dynamic' }, first.id)
    expect([first.laserMode, second.laserMode]).toEqual(['constant', 'dynamic'])
    await store.deleteMaterialPreset(preset.id)
    expect(second).toMatchObject({ laserMode: 'dynamic', materialPresetId: preset.id })
  })
})

describe('persistência definitiva dos materiais', () => {
  beforeEach(() => setActivePinia(createPinia()))
  const draft = { material: 'MDF', description: '', operation: 'line' as const, laserMode: 'dynamic' as const, feedRate: 650, minPowerPct: 0, maxPowerPct: 90, passes: 1 }

  it('preserva vínculos até terminar o carregamento e mantém o cadastro ao trocar mesas', async () => {
    const first = useAppStore()
    const layer = first.addLayer('line')
    const preset = await first.saveMaterialPreset(draft, layer.id)
    setActivePinia(createPinia())
    const reopened = useAppStore()
    reopened.layers = [{ ...createLayer('line'), id: 'linked', materialPresetId: preset.id }]
    expect(reopened.materialLibraryStatus).toBe('loading')
    expect(reopened.synchronizeLinkedLayers()).toBe(0)
    expect(reopened.activeLayer.materialPresetId).toBe(preset.id)
    expect(reopened.applyMaterialToLayer('linked', preset.id)).toBe(false)
    await reopened.initializeMaterialLibrary()
    expect(reopened.activeLayer.materialPresetId).toBe(preset.id)
    reopened.createPlate()
    reopened.switchPlate(reopened.plates[0].id)
    expect(reopened.materialPresets.map(item => item.id)).toEqual([preset.id])
  })

  it('não muda a lista ou camada quando a gravação ou exclusão falha', async () => {
    const store = useAppStore()
    const layer = store.addLayer('line')
    const preset = await store.saveMaterialPreset(draft, layer.id)
    const original = preferenceMemory.get(MATERIAL_LIBRARY_KEY)
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('Gravação recusada') })
    await expect(store.saveMaterialPreset({ ...draft, id: preset.id, material: 'Outro' }, layer.id)).rejects.toThrow('Gravação recusada')
    expect(store.materialPresets[0].material).toBe('MDF')
    expect(layer.materialPresetId).toBe(preset.id)
    await expect(store.deleteMaterialPreset(preset.id)).rejects.toThrow('Gravação recusada')
    expect(store.materialPresets).toHaveLength(1)
    expect(preferenceMemory.get(MATERIAL_LIBRARY_KEY)).toBe(original)
    expect(store.materialLibraryError).toBe('Gravação recusada')
  })

  it('recarrega uma revisão externa sem sobrescrevê-la e permite revisar e tentar novamente', async () => {
    const store = useAppStore()
    const layer = store.addLayer('line')
    const preset = await store.saveMaterialPreset(draft, layer.id)
    const external = JSON.parse(preferenceMemory.get(MATERIAL_LIBRARY_KEY)!)
    external.revision++
    external.presets[0].material = 'Outra instância'
    preferenceMemory.set(MATERIAL_LIBRARY_KEY, JSON.stringify(external))
    await expect(store.saveMaterialPreset({ ...draft, id: preset.id, material: 'Meu rascunho' }, layer.id)).rejects.toThrow(/Revise/)
    expect(store.materialPresets[0].material).toBe('Outra instância')
    expect(store.materialLibraryStatus).toBe('ready')
    await store.saveMaterialPreset({ ...draft, id: preset.id, material: 'Meu rascunho revisado' }, layer.id)
    expect(store.materialPresets[0].material).toBe('Meu rascunho revisado')
  })

  it('bloqueia alterações em biblioteca ilegível e conserva a fonte', async () => {
    preferenceMemory.set(MATERIAL_LIBRARY_KEY, 'ilegível')
    const store = useAppStore()
    const layer = store.addLayer('line')
    await store.initializeMaterialLibrary()
    expect(store.materialLibraryStatus).toBe('error')
    await expect(store.saveMaterialPreset(draft, layer.id)).rejects.toThrow()
    expect(preferenceMemory.get(MATERIAL_LIBRARY_KEY)).toBe('ilegível')
    expect(store.applyMaterialToLayer(layer.id, 'ausente')).toBe(false)
  })

  it('não copia materiais legados ao salvar preferências nem ressuscita um cadastro excluído', async () => {
    const source = JSON.stringify({ presets: [{ id: 'old', material: 'MDF', operation: 'line', settings: { feedRate: 650 } }] })
    preferenceMemory.set('lasercnc.preferences.v2', source)
    const store = useAppStore()
    await store.initializeMaterialLibrary()
    await store.deleteMaterialPreset('old')
    store.machine.widthMm++
    await nextTick()
    vi.advanceTimersByTime(250)
    expect(JSON.parse(preferenceMemory.get('lazentrix.preferences.v2')!)).not.toHaveProperty('presets')
    expect(preferenceMemory.get('lasercnc.preferences.v2')).toBe(source)
    setActivePinia(createPinia())
    const reopened = useAppStore()
    await reopened.initializeMaterialLibrary()
    expect(reopened.materialPresets).toEqual([])
  })
})

describe('gerenciador de materiais', () => {
  beforeEach(() => setActivePinia(createPinia()))
  const draft = { material: 'Compensado', thicknessMm: 2.5, operation: 'line' as const, description: 'Amostra',
    laserMode: 'dynamic' as const, feedRate: 640, minPowerPct: 5, maxPowerPct: 65, passes: 2 }

  it('cria e edita outra operação sem alterar o projeto, depois aplica e reaplica somente na camada escolhida', async () => {
    const store = useAppStore()
    const initial = JSON.stringify(store.plates)
    const profile = await store.saveMaterialPreset(draft)
    expect(JSON.stringify(store.plates)).toBe(initial)
    expect(store.projectDirty).toBe(false)
    expect(store.applyMaterialToLayer(store.activeLayer.id, profile.id)).toBe(false)
    const first = store.addLayer('line'), second = store.addLayer('line')
    store.applyMaterialToLayer(first.id, profile.id)
    store.applyMaterialToLayer(second.id, profile.id)
    const edited = await store.saveMaterialPreset({ ...draft, id: profile.id, feedRate: 475, thicknessMm: null })
    expect(edited).toMatchObject({ id: profile.id, thicknessMm: null, settings: { feedRate: 475 } })
    expect(first.feedRate).toBe(640)
    expect(store.applyMaterialToLayer(first.id, profile.id)).toBe(true)
    expect(first.feedRate).toBe(475)
    expect(second.feedRate).toBe(640)
    store.undo()
    expect(store.layers.find(item => item.id === first.id)?.feedRate).toBe(640)
  })

  it('favorita, edita e duplica um perfil legado sem perder campos ou escolher o disparo', async () => {
    const legacy = { id: 'v1', material: 'Antigo', operation: 'line', vendor: { extra: 1 }, settings: { unknown: 2, dpi: 320 } }
    const library = { schemaVersion: 1, revision: 4, presets: [legacy], migratedSources: ['origem'], extra: 'manter' }
    preferenceMemory.set(MATERIAL_LIBRARY_KEY, JSON.stringify(library))
    const store = useAppStore()
    await store.initializeMaterialLibrary()
    expect(preferenceMemory.get(MATERIAL_LIBRARY_KEY)).toBe(JSON.stringify(library))
    await store.toggleMaterialFavorite('v1')
    const edited = await store.saveMaterialPreset({ ...draft, id: 'v1', laserMode: 'inherit' })
    const copy = await store.saveMaterialPreset({ ...draft, duplicateOf: 'v1', laserMode: 'inherit', feedRate: 900 })
    expect(copy.id).not.toBe(edited.id)
    expect(edited.favorite).toBe(true)
    expect(copy.favorite).toBeFalsy()
    expect(edited.settings.feedRate).toBe(640)
    expect(copy.settings.feedRate).toBe(900)
    for (const item of [edited, copy]) {
      expect(item).toMatchObject({ vendor: { extra: 1 }, thicknessMm: 2.5, settings: { unknown: 2, dpi: 320 } })
      expect(item.settings).not.toHaveProperty('laserMode')
    }
    const layer = store.addLayer('line')
    layer.laserMode = 'constant'
    store.applyMaterialToLayer(layer.id, copy.id)
    expect(layer.laserMode).toBe('constant')
    const saved = JSON.parse(preferenceMemory.get(MATERIAL_LIBRARY_KEY)!)
    expect(saved).toMatchObject({ schemaVersion: 1, revision: 7, extra: 'manter', migratedSources: ['origem'] })
    expect(JSON.parse(preferenceMemory.get(MATERIAL_LIBRARY_KEY + '.bak')!).revision).toBe(6)
    setActivePinia(createPinia())
    const reopened = useAppStore()
    await reopened.initializeMaterialLibrary()
    expect(reopened.materialPresets).toEqual([edited, copy])
    await reopened.toggleMaterialFavorite('v1')
    expect(reopened.materialPresets[0].favorite).toBe(false)
  })

  it('bloqueia cópia de origem ausente, mudança da operação e espessura inválida', async () => {
    const store = useAppStore()
    const preset = await store.saveMaterialPreset(draft)
    const initial = preferenceMemory.get(MATERIAL_LIBRARY_KEY)
    await expect(store.saveMaterialPreset({ ...draft, duplicateOf: 'ausente' })).rejects.toThrow(/não existe/)
    await expect(store.saveMaterialPreset({ ...draft, id: preset.id, operation: 'fill' })).rejects.toThrow(/operação/)
    await expect(store.saveMaterialPreset({ ...draft, thicknessMm: -1 })).rejects.toThrow(/espessura/)
    await expect(store.saveMaterialPreset({ ...draft, laserMode: 'inherit' })).rejects.toThrow(/disparo/)
    expect(preferenceMemory.get(MATERIAL_LIBRARY_KEY)).toBe(initial)
  })

  it('não anuncia favorito nem adiciona cópia se a gravação falhar', async () => {
    const store = useAppStore()
    const profile = await store.saveMaterialPreset(draft)
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('Sem espaço') })
    await expect(store.toggleMaterialFavorite(profile.id)).rejects.toThrow('Sem espaço')
    await expect(store.saveMaterialPreset({ ...draft, duplicateOf: profile.id })).rejects.toThrow('Sem espaço')
    expect(store.materialPresets).toEqual([profile])
    expect(profile.favorite).toBeFalsy()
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

describe('escala da seleção', () => {
  beforeEach(() => setActivePinia(createPinia()))

  function selection() {
    const store = useAppStore()
    const leaf = (id: string, width: number): VectorDesignObject => ({ id, kind: 'vector', name: id, layerId: 'line', parentId: 'g',
      x: 10, y: 20, widthMm: width, heightMm: width / 2, sourceWidthMm: 100, sourceHeightMm: 50,
      rotation: 30, flipX: true, flipY: false, visible: true, locked: false, contours: [] })
    store.addImportResult({ objects: [
      { id: 'g', kind: 'group', name: 'Grupo', parentId: null, childIds: ['a', 'b'], visible: true, locked: false },
      leaf('a', 40), leaf('b', 20),
    ], suggestedLayers: [{ key: 'line', name: 'Corte', mode: 'line', color: '#000000' }], warnings: [] })
    store.setSelection(['g', 'a'])
    return store
  }

  it('inicia com o tamanho importado e aplica grupos sem repetir filhos nem mover centros', () => {
    const store = selection(), history = store.history.length, revision = store.canvasRevision
    expect(store.getObject('a')).toMatchObject({ importedWidthMm: 40, importedHeightMm: 20, sourceWidthMm: 100 })
    store.gcodeDirty = false
    store.scaleSelection(70)
    expect(store.getObject('a')).toMatchObject({ widthMm: 28, heightMm: 14, x: 16, y: 23, rotation: 30, flipX: true })
    expect(store.getObject('b')).toMatchObject({ widthMm: 14, heightMm: 7, x: 13, y: 21.5 })
    expect(store.history).toHaveLength(history + 1)
    expect(store.canvasRevision).toBe(revision + 1)
    expect(store.gcodeDirty).toBe(true)
    store.undo()
    expect(store.getObject('a')).toMatchObject({ widthMm: 40, importedWidthMm: 40 })
    store.redo()
    expect(store.getObject('a')).toMatchObject({ widthMm: 28, importedWidthMm: 40 })
    store.scaleSelection(130, 'x')
    expect(store.getObject('a')).toMatchObject({ widthMm: 52, heightMm: 14 })
    store.scaleSelection(100)
    expect(store.getObject('a')).toMatchObject({ widthMm: 40, heightMm: 20, x: 10, y: 20 })
    expect(store.getObject('b')).toMatchObject({ widthMm: 20, heightMm: 10, x: 10, y: 20 })
  })

  it.each([0, -1, 0.009, NaN, Infinity])('rejeita %s atomicamente e preserva o histórico', percent => {
    const store = selection(), before = JSON.stringify(store.plates), history = store.history.length, revision = store.canvasRevision
    expect(() => store.scaleSelection(percent)).toThrow()
    expect(JSON.stringify(store.plates)).toBe(before)
    expect(store.history).toHaveLength(history)
    expect(store.canvasRevision).toBe(revision)
  })

  it('rejeita overflow de um dos objetos antes de modificar qualquer filho', () => {
    const store = selection()
    ;(store.getObject('b') as VectorDesignObject).importedWidthMm = Number.MAX_VALUE
    const before = JSON.stringify(store.plates), history = store.history.length
    expect(() => store.scaleSelection(200)).toThrow(/dimensões/)
    expect(JSON.stringify(store.plates)).toBe(before)
    expect(store.history).toHaveLength(history)
  })

  it.each(['leaf', 'group', 'layer', 'running'] as const)('respeita bloqueio: %s', block => {
    const store = selection()
    if (block === 'leaf') store.getObject('a')!.locked = true
    if (block === 'group') store.getObject('g')!.locked = true
    if (block === 'layer') store.layers.find(layer => layer.id === store.selectedObjects[0].layerId)!.visible = false
    if (block === 'running') store.runningJob = { plateId: store.activePlateId } as NonNullable<typeof store.runningJob>
    const before = JSON.stringify(store.plates), history = store.history.length
    expect(store.canScaleSelection).toBe(false)
    expect(() => store.scaleSelection(70)).toThrow()
    expect(JSON.stringify(store.plates)).toBe(before)
    expect(store.history).toHaveLength(history)
  })

  it('mantém referências ao duplicar uma mesa e copiar ou mover objetos', () => {
    const store = selection(), source = store.activePlateId
    store.scaleSelection(12.5)
    const duplicate = store.duplicatePlate(source)!
    expect(duplicate.objects.find(object => object.kind === 'vector')).toMatchObject({ importedWidthMm: 40, widthMm: 5 })
    const destination = store.createPlate().id
    store.transferObjects(destination, false, source, ['g'])
    expect(store.selectedObjects[0]).toMatchObject({ importedWidthMm: 40, widthMm: 5 })
    store.scaleSelection(100)
    expect(store.selectedObjects[0]).toMatchObject({ widthMm: 40, heightMm: 20 })
    const movedDestination = store.createPlate().id
    store.transferObjects(movedDestination, true, source, ['g'])
    expect(store.selectedObjects[0]).toMatchObject({ importedWidthMm: 40, widthMm: 5 })
  })
})

describe('mesas independentes', () => {
  beforeEach(() => { setActivePinia(createPinia()); vi.stubGlobal('window', { setTimeout: vi.fn() }) })
  afterEach(() => vi.unstubAllGlobals())
  function vector(layerId: string, id = 'v'): VectorDesignObject {
    return { id, kind: 'vector', name: 'Arte', layerId, parentId: null, x: 10, y: 20, widthMm: 10, heightMm: 10, sourceWidthMm: 10, sourceHeightMm: 10, rotation: 0, flipX: false, flipY: false, visible: true, locked: false, contours: [{ closed: true, fill: null, stroke: '#000', fillRule: 'nonzero', points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }] }] }
  }

  it('mantém objetos, seleção, material e undo separados ao trocar abas', () => {
    const store = useAppStore(), first = store.activePlateId
    store.designObjects = [vector(store.layers[0].id)]; store.resetHistory(); store.setSelection(['v'])
    store.updateObject('v', { x: 25 }); store.commitHistory()
    const second = store.createPlate().id
    store.updatePlateMaterial({ ...store.activePlate.material, widthMm: 100 })
    store.undo(); expect(store.activePlate.material.widthMm).toBe(200)
    store.switchPlate(first)
    expect(store.selectedIds).toEqual(['v']); expect(store.getObject('v')).toMatchObject({ x: 25 })
    store.undo(); expect(store.getObject('v')).toMatchObject({ x: 10 })
    store.switchPlate(second); expect(store.designObjects).toHaveLength(0)
  })

  it('reordena por destino preservando a mesa ativa e os históricos', () => {
    const store = useAppStore(), a = store.activePlateId, b = store.createPlate().id, c = store.createPlate().id
    const runtime = store.activeRuntime
    store.reorderPlateTo(a, 2)
    expect(store.plates.map(p => p.id)).toEqual([b, c, a]); expect(store.activePlateId).toBe(c); expect(store.activeRuntime).toBe(runtime)
    store.reorderPlateTo(a, 0); expect(store.plates.map(p => p.id)).toEqual([a, b, c])
    store.reorderPlateTo(a, -1); store.reorderPlateTo(a, 9); store.reorderPlateTo('ausente', 0)
    expect(store.plates.map(p => p.id)).toEqual([a, b, c])
  })

  it('salva configuração pelo id e rejeita rascunhos antigos, sem alterar objetos', () => {
    const store = useAppStore(), first = store.activePlateId, material = { ...store.activePlate.material, widthMm: 210, heightMm: 297 }
    store.designObjects = [vector(store.layers[0].id)]; store.resetHistory()
    const revision = store.activeRuntime.revision
    store.createPlate()
    store.updatePlateMaterial(material, first, revision)
    expect(store.activePlate.material.widthMm).toBe(200)
    expect(store.plateRuntimes[first].history).toHaveLength(2)
    expect(store.plates.find(p => p.id === first)!.objects[0]).toMatchObject({ x: 10, y: 20 })
    expect(() => store.updatePlateMaterial({ ...material, widthMm: 100 }, first, revision)).toThrow(/mudou/)
    store.switchPlate(first); store.undo(); expect(store.activePlate.material.widthMm).toBe(200)
  })

  it('duplica com ids novos e grupos independentes; protege a última mesa', () => {
    const store = useAppStore(), first = store.activePlateId
    const leaf = vector(store.layers[0].id); leaf.parentId = 'g'
    store.designObjects = [{ id: 'g', kind: 'group', name: 'Grupo', parentId: null, childIds: ['v'], visible: true, locked: false }, leaf]
    const copy = store.duplicatePlate(first)!
    expect(copy.objects[0].id).not.toBe('g'); expect(copy.layers[0].id).not.toBe(store.plates[0].layers[0].id)
    expect(copy.objects[1].parentId).toBe(copy.objects[0].id)
    expect(store.history).toHaveLength(1)
    store.removePlate(copy.id); expect(store.activePlateId).toBe(first)
    expect(store.removePlate(first)).toBe(false)
  })

  it('copia hierarquias e não funde camadas da mesma cor com parâmetros diferentes', () => {
    const store = useAppStore(), sourceId = store.activePlateId
    store.layers[0].feedRate = 900
    const leaf = vector(store.layers[0].id); leaf.parentId = 'g'
    store.designObjects = [{ id: 'g', kind: 'group', name: 'Grupo', parentId: null, childIds: ['v'], visible: true, locked: false }, leaf]
    const destination = store.createPlate().id
    store.transferObjects(destination, false, sourceId, ['g', 'v'])
    expect(store.layers).toHaveLength(2)
    expect(store.designObjects).toHaveLength(2)
    expect(store.designObjects[1]).toMatchObject({ x: 10, y: 20, parentId: store.designObjects[0].id })
    expect(store.layers.find(l => l.id === (store.designObjects[1] as VectorDesignObject).layerId)?.feedRate).toBe(900)
    store.undo(); expect(store.designObjects).toHaveLength(0); expect(store.plates[0].objects).toHaveLength(2)
  })

  it('move apenas a seleção, limpa grupos vazios e reinicia ambos os históricos', () => {
    const store = useAppStore(), source = store.activePlateId
    const leaf = vector(store.layers[0].id); leaf.parentId = 'inner'
    store.designObjects = [{ id: 'outer', kind: 'group', name: 'Externo', parentId: null, childIds: ['inner'], visible: true, locked: false }, { id: 'inner', kind: 'group', name: 'Interno', parentId: 'outer', childIds: ['v'], visible: true, locked: false }, leaf]
    store.commitHistory()
    const destination = store.createPlate().id
    store.transferObjects(destination, true, source, ['v'])
    expect(store.plates[0].objects).toHaveLength(0)
    expect(store.designObjects[0]).toMatchObject({ parentId: null, x: 10, y: 20 })
    expect(store.plateRuntimes[source].history).toHaveLength(1); expect(store.history).toHaveLength(1)
  })

  it('importa múltiplas mesas atomicamente e reutiliza somente o projeto inicial vazio', () => {
    const store = useAppStore()
    const content = { objects: [vector('line')], suggestedLayers: [{ key: 'line', mode: 'line' as const, color: '#000000', name: 'Corte' }], warnings: [] }
    const imported = { objects: [], suggestedLayers: [], warnings: [], plates: [{ name: 'A4', material: { name: 'Papel', x: 0, y: 0, widthMm: 210, heightMm: 297 }, content }] }
    store.addImportResult(imported)
    expect(store.plates).toHaveLength(1); expect(store.activePlate.name).toBe('A4')
    const before = JSON.stringify(store.plates)
    expect(() => store.addImportResult({ ...imported, plates: [imported.plates[0], { ...imported.plates[0], content: { ...content, suggestedLayers: [] } }] })).toThrow(/Camada/)
    expect(JSON.stringify(store.plates)).toBe(before)
    store.addImportResult({ ...imported, plates: [{ ...imported.plates[0], content: { ...content, objects: [vector('line', 'new')] } }] })
    expect(store.plates).toHaveLength(2)
  })
})

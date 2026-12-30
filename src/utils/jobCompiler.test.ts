import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { createLayer, defaultMaterial, useAppStore } from '@/stores/appStore'
import { DEFAULT_MACHINE_SETTINGS, type Plate, type RasterDesignObject, type VectorDesignObject } from '@/types'
import { parseControllerProfile } from './controllerProfile'
import { compilePlate, compilePlateForStore } from './jobCompiler'

function plate(): Plate {
  const layer = createLayer('line')
  const vector: VectorDesignObject = { id: 'v', kind: 'vector', name: 'Quadrado', layerId: layer.id, parentId: null, x: 10, y: 20, widthMm: 10, heightMm: 10, sourceWidthMm: 10, sourceHeightMm: 10, rotation: 0, flipX: false, flipY: false, visible: true, locked: false, contours: [{ points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }], closed: true, fill: null, stroke: '#000000', fillRule: 'nonzero' }] }
  return { id: 'plate', name: 'Mesa teste', material: defaultMaterial(DEFAULT_MACHINE_SETTINGS), layers: [layer], objects: [vector] }
}

beforeEach(() => { setActivePinia(createPinia()); vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() }) })
afterEach(() => vi.unstubAllGlobals())

describe('compilação por mesa', () => {
  it('valida material e máquina separadamente, sem deslocar a arte', async () => {
    const source = plate()
    const compiled = await compilePlate(source, DEFAULT_MACHINE_SETTINGS)
    expect(compiled.gcode).toContain('X10.000 Y180.000')
    source.material = { ...source.material, x: 30 }
    await expect(compilePlate(source, DEFAULT_MACHINE_SETTINGS)).rejects.toThrow(/material/)
    source.material = { ...source.material, x: 0 }
    await expect(compilePlate(source, { ...DEFAULT_MACHINE_SETTINGS, widthMm: 15 })).rejects.toThrow(/máquina/)
  })

  it('não publica uma compilação que ficou obsoleta durante o processamento', async () => {
    const store = useAppStore(); store.replacePlates([plate()])
    let finish!: (value: Awaited<ReturnType<typeof compilePlate>>) => void
    const result = await compilePlate(store.activePlate, store.machine)
    const pending = compilePlateForStore(store, store.activePlateId, () => new Promise(resolve => { finish = resolve }))
    store.updateObject('v', { x: 15 })
    finish(result)
    await expect(pending).rejects.toThrow(/mudou/)
    expect(store.hasGcode).toBe(false)
  })

  it('publica o resultado na mesa capturada, mesmo após trocar a aba', async () => {
    const store = useAppStore(); store.replacePlates([plate()])
    const first = store.activePlateId
    let finish!: (value: Awaited<ReturnType<typeof compilePlate>>) => void
    const result = await compilePlate(store.activePlate, store.machine)
    const pending = compilePlateForStore(store, first, () => new Promise(resolve => { finish = resolve }))
    store.createPlate(); finish(result); await pending
    expect(store.generatedGcode).toBe('')
    expect(store.plateRuntimes[first].generatedGcode).toBe(result.gcode)
    store.machine.maxS = 900
    expect(store.plateRuntimes[first].gcodeDirty).toBe(true)
  })

  it('atualiza a estimativa na conexão e reconexão sem recompilar a mesa', async () => {
    const store = useAppStore()
    store.replacePlates([plate()])
    const { gcode, stats } = await compilePlateForStore(store)
    const revision = store.activeRuntime.revision
    const theoretical = { minutes: stats.estimatedTimeMin, source: 'theoretical' }
    expect(store.gcodeEstimate).toEqual(theoretical)

    const settings = '$22=1\n$23=0\n$30=1000\n$130=200\n$131=200'
    store.controllerProfile = parseControllerProfile('GRBL', settings)
    store.isConnected = true
    expect(store.gcodeEstimate).toEqual(theoretical)

    store.controllerProfile = parseControllerProfile('GRBL', `${settings}\n$11=0.010\n$32=1\n$110=600\n$111=600\n$120=50\n$121=50`)
    expect(store.gcodeEstimate?.source).toBe('grbl')
    const connected = store.gcodeEstimate!.minutes
    expect(connected).toBeGreaterThan(stats.estimatedTimeMin)

    store.isConnected = false
    store.controllerProfile = null
    expect(store.gcodeEstimate).toEqual(theoretical)
    store.controllerProfile = parseControllerProfile('GRBL', `${settings}\n$11=0.010\n$32=1\n$110=300\n$111=300\n$120=50\n$121=50`)
    store.isConnected = true
    expect(store.gcodeEstimate!.minutes).toBeGreaterThan(connected)
    expect(store.generatedGcode).toBe(gcode)
    expect(store.activeRuntime.revision).toBe(revision)
    expect(store.hasGcode).toBe(true)

    store.updateObject('v', { x: 15 })
    expect(store.gcodeEstimate).toBeNull()
  })

  it('processa uma cópia independente do raster durante operações assíncronas', async () => {
    const source = plate(); source.layers[0].mode = 'image'
    const raster = { ...source.objects[0], kind: 'raster', originalDataUrl: 'data:image/png;base64,a', processedDataUrl: null, imagePixelData: null } as RasterDesignObject
    source.objects = [raster]
    const data = { width: 1, height: 1, data: new Uint8ClampedArray([0, 0, 0, 255]) } as ImageData
    const processor = vi.fn(async (copy: RasterDesignObject) => {
      expect(copy).not.toBe(raster)
      raster.x = 150
      return { imageData: data, dataUrl: 'data:image/png;base64,a' }
    })
    const result = await compilePlate(source, DEFAULT_MACHINE_SETTINGS, processor)
    expect(processor).toHaveBeenCalledOnce()
    expect(result.stats.maxX).toBeLessThan(30)
  })
})

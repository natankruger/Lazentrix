import { describe, expect, it } from 'vitest'
import { DEFAULT_MACHINE_SETTINGS } from '@/types'
import { createLayer } from '@/stores/appStore'
import { parseProject } from './projectFile'

describe('disparo nos projetos', () => {
  it.each(['constant', 'dynamic'] as const)('migra V2 usando o modo %s do projeto, sem substituir escolhas explícitas', laserMode => {
    const { laserMode: _mode, ...oldLayer } = createLayer('image')
    const explicit = createLayer('line', '#000', 1, laserMode === 'constant' ? 'dynamic' : 'constant')
    const loaded = parseProject({ version: 2, machine: { ...DEFAULT_MACHINE_SETTINGS, laserMode }, layers: [oldLayer, explicit], objects: [] }, {
      ...DEFAULT_MACHINE_SETTINGS, laserMode: laserMode === 'constant' ? 'dynamic' : 'constant',
    })
    expect(loaded.layers.map(layer => layer.laserMode)).toEqual([laserMode, explicit.laserMode])
    expect(loaded.layers[0].id).toBe(oldLayer.id)
    expect(parseProject(JSON.parse(JSON.stringify(loaded)), DEFAULT_MACHINE_SETTINGS).layers).toEqual(loaded.layers)
  })

  it('migra V1 usando laserSettings e mantém a associação e as potências antigas', () => {
    const loaded = parseProject({
      version: 1, laserSettings: { laserMode: 'constant' },
      layers: [{ mode: 'image', color: '#123456', minPower: 100, maxPower: 750 }],
      objects: [{ layerColor: '#123456', originalDataUrl: 'data:image/png;base64,example' }],
    }, DEFAULT_MACHINE_SETTINGS)
    expect(loaded).toMatchObject({ version: 2, machine: { laserMode: 'constant' } })
    expect(loaded.layers[0]).toMatchObject({ laserMode: 'constant', minPowerPct: 10, maxPowerPct: 75 })
    expect(loaded.objects[0].kind === 'raster' && loaded.objects[0].layerId).toBe(loaded.layers[0].id)
  })

  it('usa o disparo antigo na camada inicial de V1 sem camadas', () => {
    const loaded = parseProject({ version: 1, laserSettings: { laserMode: 'constant' } }, DEFAULT_MACHINE_SETTINGS)
    expect(loaded.layers[0].laserMode).toBe('constant')
  })
})

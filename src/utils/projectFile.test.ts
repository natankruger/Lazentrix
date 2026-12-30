import { describe, expect, it } from 'vitest'
import { DEFAULT_MACHINE_SETTINGS } from '@/types'
import { createLayer, defaultMaterial } from '@/stores/appStore'
import { dropKind, parseProject, serializeProject } from './projectFile'
import { withRecentProject } from './recentProjects'

describe('abertura pela tela inicial', () => {
  it.each(['arte.lazentrix', 'legado.LASERCNC', 'exemplo.json'])('abre %s apenas quando solto sozinho', name => {
    expect(dropKind([{ name }])).toBe('project')
    expect(dropKind([{ name }, { name: 'outra.svg' }])).toBe('invalid')
    expect(dropKind([{ name }, { name: 'outro.lazentrix' }])).toBe('invalid')
  })

  it('mantém a importação conjunta de artes, inclusive LAC', () => {
    expect(dropKind([{ name: 'a.lac' }, { name: 'b.png' }, { name: 'c.svg' }])).toBe('artwork')
  })

  it('mantém as três últimas cópias e atualiza o conteúdo após reordenar mesas', async () => {
    const older = withRecentProject([], new File(['1'], 'A.lazentrix'), ['a', 'b'])
    const list = withRecentProject(older, new File(['2'], 'B.json'))
    const updated = withRecentProject(list, new File(['3'], 'A.lazentrix'), ['b', 'a'])
    expect(updated.map(entry => entry.file.name)).toEqual(['A.lazentrix', 'B.json'])
    expect(await updated[0].file.text()).toBe('3')
    const newer = withRecentProject(updated, new File(['4'], 'C.lasercnc'))
    const latest = withRecentProject(newer, new File(['5'], 'D.json'))
    expect(latest.map(entry => entry.file.name)).toEqual(['D.json', 'C.lasercnc', 'A.lazentrix'])
  })

  it('distingue projetos homônimos com mesas diferentes', () => {
    const file = new File(['{}'], 'Sem título.lazentrix')
    const list = withRecentProject([], file, ['a'])
    expect(withRecentProject(list, file, ['b'])).toHaveLength(2)
  })
})

describe('disparo nos projetos', () => {
  it.each(['constant', 'dynamic'] as const)('migra V2 usando o modo %s do projeto, sem substituir escolhas explícitas', laserMode => {
    const { laserMode: _mode, ...oldLayer } = createLayer('image')
    const explicit = createLayer('line', '#000', 1, laserMode === 'constant' ? 'dynamic' : 'constant')
    const loaded = parseProject({ version: 2, machine: { ...DEFAULT_MACHINE_SETTINGS, laserMode }, layers: [oldLayer, explicit], objects: [] }, {
      ...DEFAULT_MACHINE_SETTINGS, laserMode: laserMode === 'constant' ? 'dynamic' : 'constant',
    })
    expect(loaded.plates[0].layers.map(layer => layer.laserMode)).toEqual([laserMode, explicit.laserMode])
    expect(loaded.plates[0].layers[0].id).toBe(oldLayer.id)
    expect(parseProject(JSON.parse(JSON.stringify(loaded)), DEFAULT_MACHINE_SETTINGS).plates[0].layers).toEqual(loaded.plates[0].layers)
  })

  it('migra V1 usando laserSettings e mantém a associação e as potências antigas', () => {
    const loaded = parseProject({
      version: 1, laserSettings: { laserMode: 'constant' },
      layers: [{ mode: 'image', color: '#123456', minPower: 100, maxPower: 750 }],
      objects: [{ layerColor: '#123456', originalDataUrl: 'data:image/png;base64,example' }],
    }, DEFAULT_MACHINE_SETTINGS)
    expect(loaded).toMatchObject({ version: 3, machine: { laserMode: 'constant' } })
    expect(loaded.plates[0].layers[0]).toMatchObject({ laserMode: 'constant', minPowerPct: 10, maxPowerPct: 75 })
    expect(loaded.plates[0].objects[0].kind === 'raster' && loaded.plates[0].objects[0].layerId).toBe(loaded.plates[0].layers[0].id)
  })

  it('usa o disparo antigo na camada inicial de V1 sem camadas', () => {
    const loaded = parseProject({ version: 1, laserSettings: { laserMode: 'constant' } }, DEFAULT_MACHINE_SETTINGS)
    expect(loaded.plates[0].layers[0].laserMode).toBe('constant')
  })
})

describe('referência de escala dos projetos', () => {
  function legacy() {
    return parseProject({ version: 1, objects: [{ widthMm: 40, heightMm: 20, originalDataUrl: 'data:image/png;base64,x' }] }, DEFAULT_MACHINE_SETTINGS)
  }

  it('salva e reabre a referência sem redefinir 100% pelas dimensões atuais', () => {
    const loaded = legacy(), object = loaded.plates[0].objects[0]
    if (object.kind === 'group') throw new Error('Objeto esperado')
    object.widthMm = 28; object.heightMm = 26
    const saved = serializeProject(loaded.machine, loaded.plates, loaded.activePlateId)
    expect(parseProject(saved, DEFAULT_MACHINE_SETTINGS).plates[0].objects[0]).toMatchObject({ widthMm: 28, heightMm: 26, importedWidthMm: 40, importedHeightMm: 20 })
    expect(saved.version).toBe(3)
  })

  it.each([1, 2, 3])('usa o tamanho salvo como 100%% ao migrar V%s sem referência', version => {
    const loaded = legacy(), object = loaded.plates[0].objects[0]
    if (object.kind === 'group') throw new Error('Objeto esperado')
    delete object.importedWidthMm; delete object.importedHeightMm
    object.sourceWidthMm = 100; object.sourceHeightMm = 50
    const project = version === 1
      ? { version, objects: [{ widthMm: 40, heightMm: 20, originalDataUrl: 'data:image/png;base64,x' }] }
      : version === 2 ? { version, machine: loaded.machine, layers: loaded.plates[0].layers, objects: [object] } : loaded
    const migrated = parseProject(project, DEFAULT_MACHINE_SETTINGS)
    expect(migrated.plates[0].objects[0]).toMatchObject({ importedWidthMm: 40, importedHeightMm: 20 })
    expect(serializeProject(migrated.machine, migrated.plates, migrated.activePlateId).plates[0].objects[0]).toHaveProperty('importedWidthMm', 40)
  })

  it.each([0, -1, null, '40', Infinity, NaN])('rejeita referência inválida: %s', value => {
    const loaded = legacy()
    Object.assign(loaded.plates[0].objects[0], { importedWidthMm: value })
    expect(() => parseProject(loaded, DEFAULT_MACHINE_SETTINGS)).toThrow(/importação/)
  })
})

describe('projeto com várias mesas', () => {
  function project() {
    return serializeProject(DEFAULT_MACHINE_SETTINGS, ['a', 'b'].map(id => ({ id, name: `Mesa ${id}`, material: defaultMaterial(DEFAULT_MACHINE_SETTINGS), layers: [createLayer()], objects: [] })), 'b')
  }
  it('salva mesas vazias, ordem, material e seleção ativa em V3', () => {
    const saved = project()
    saved.plates[1].material = { name: 'Papel', x: 5, y: 6, widthMm: 210, heightMm: 297 }
    const loaded = parseProject(JSON.parse(JSON.stringify(saved)), DEFAULT_MACHINE_SETTINGS)
    expect(loaded).toEqual(saved)
    expect(loaded.activePlateId).toBe('b')
  })

  it('não serializa caches de imagens, histórico nem execução', () => {
    const saved = project()
    const legacy = parseProject({ version: 1, objects: [{ originalDataUrl: 'data:image/png;base64,x' }] }, DEFAULT_MACHINE_SETTINGS)
    const image = legacy.plates[0].objects[0]
    if (image.kind !== 'raster') throw new Error('Raster esperado')
    image.processedDataUrl = 'cache'; image.imagePixelData = { width: 1, height: 1 } as ImageData
    const result = serializeProject(legacy.machine, legacy.plates, legacy.activePlateId)
    expect(result.plates[0].objects[0]).not.toHaveProperty('imagePixelData')
    expect(result.plates[0].objects[0]).not.toHaveProperty('processedDataUrl')
    expect(JSON.stringify(saved)).not.toMatch(/history|generatedGcode|runningJob/)
  })

  it.each(['ids', 'dimensions', 'active', 'references', 'cycle', 'version'])('recusa projeto inválido: %s', issue => {
    const saved: any = project()
    if (issue === 'ids') saved.plates[1].id = saved.plates[0].id
    if (issue === 'dimensions') saved.plates[1].material.widthMm = -1
    if (issue === 'active') saved.activePlateId = 'inexistente'
    if (issue === 'references') saved.plates[0].objects = [{ id: 'g', kind: 'group', name: 'Grupo', parentId: null, childIds: ['ausente'] }]
    if (issue === 'cycle') saved.plates[0].objects = [{ id: 'g', kind: 'group', name: 'Grupo', parentId: 'g', childIds: ['g'] }]
    if (issue === 'version') saved.version = 100
    expect(() => parseProject(saved, DEFAULT_MACHINE_SETTINGS)).toThrow()
  })
})

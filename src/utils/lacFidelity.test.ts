import { readFileSync } from 'node:fs'
import JSZip from 'jszip'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { getEnv } from 'fabric/node'
import { parseLacFile } from './lacImporter'
import { importArtworkFiles } from './artworkImporter'
import { boundsFromPoints, objectCanvasPoints } from './designGeometry'
import { parseProject } from './projectFile'
import { useAppStore } from '@/stores/appStore'
import { DEFAULT_MACHINE_SETTINGS, type DesignObject } from '@/types'

const pokemonPath = 'src/utils/__fixtures__/pokemon-set1.lac'
function fileFrom(bytes: Uint8Array): File {
  return { name: 'test.lac', size: bytes.byteLength, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) } as File
}
function vectors(objects: DesignObject[]) { return objects.filter(object => object.kind === 'vector') }
const pathObject = (path_data: string, is_closed = false, obj_id = 1) => ({ type: 'PathObject', obj_id, path_data, is_closed, color: '0 0 0 255' })
async function synthetic(
  objects: any[],
  components = objects.map(object => ({ obj_id: object.obj_id, transform: '1 0 0 1 0 0' })),
  options: { processTypes?: Record<number, string>; files?: Record<string, string> } = {},
) {
  const zip = new JSZip()
  zip.file('2D/2dmodel.json', JSON.stringify({ Application: 'Bambu Suite', FileVersion: '01.03.00.00', canvas_list: [{ index: 1, obj_list: objects, components }] }))
  zip.file('Metadata2D/project_settings.json', JSON.stringify({ canvas_settings: [{ index: 1, object_settings: objects.map(object => ({ obj_id: object.obj_id, process_type: options.processTypes?.[object.obj_id] ?? 'LaserFillEngrave' })) }] }))
  for (const [name, contents] of Object.entries(options.files ?? {})) zip.file(name, contents)
  return fileFrom(await zip.generateAsync({ type: 'uint8array' }))
}

async function drawingOnly(bytes: Uint8Array) {
  const zip = await JSZip.loadAsync(bytes)
  const settings = JSON.parse(await zip.file('Metadata2D/project_settings.json')!.async('text'))
  for (const canvas of settings.canvas_settings) delete canvas.making_batch_list
  zip.file('Metadata2D/project_settings.json', JSON.stringify(settings))
  return fileFrom(await zip.generateAsync({ type: 'uint8array' }))
}

afterEach(() => vi.unstubAllGlobals())

describe('fidelidade LAC', () => {
  it('reordena curvas e compõe transformações antes de aproximá-las', async () => {
    const file = await synthetic([
      pathObject('M0 0 C10 0 0 10 10 10'),
      { type: 'AttachedGroup', obj_id: 2, components: [{ obj_id: 1, transform: '0 2 -3 0 0 0' }] },
    ], [{ obj_id: 2, transform: '1 0 0 1 50 20' }])
    const result = await parseLacFile(file)
    const vector = vectors(result.objects)[0], points = objectCanvasPoints(vector)
    expect(points[0]).toEqual({ x: 50, y: 20 })
    expect(points[points.length - 1]).toEqual({ x: 50, y: 40 })
    expect(points).toContainEqual({ x: 27.5, y: 30 })
    expect(vector.contours[0].closed).toBe(false)
    expect(result.objects.find(object => object.kind === 'group')?.childIds).toEqual([vector.id])
  })

  it('importa ModelGroup aninhado com vetor e raster sem duplicar seus filhos', async () => {
    const file = await synthetic([
      pathObject('M0 0 L2 0 L2 1 Z'),
      { type: 'RasterImage', obj_id: 2, name: 'Imagem', color: '33 150 243 255', file_name: 'model.png', width: 4, height: 2 },
      { type: 'ModelGroup', obj_id: 3, name: 'Modelo', components: [
        { obj_id: 1, transform: '2 0 0 2 5 7' },
        { obj_id: 2, transform: '3 0 0 4 11 13' },
      ] },
      { type: 'AttachedGroup', obj_id: 4, name: 'Anexado', components: [{ obj_id: 3, transform: '1 0 0 1 10 20' }] },
    ], [{ obj_id: 4, transform: '1 0 0 1 100 200' }], {
      processTypes: { 1: 'LaserLineCut', 2: 'LaserImageEngrave' },
      files: { '2D/Objects/model.png': 'imagem' },
    })

    const result = await parseLacFile(file)
    const groups = result.objects.filter(object => object.kind === 'group')
    const attached = groups.find(object => object.name === 'Anexado')!
    const model = groups.find(object => object.name === 'Modelo')!
    const vector = vectors(result.objects)[0]
    const raster = result.objects.find(object => object.kind === 'raster')!

    expect(groups).toHaveLength(2)
    expect(attached.childIds).toEqual([model.id])
    expect(model).toMatchObject({ parentId: attached.id, childIds: [vector.id, raster.id] })
    expect(vector).toMatchObject({ parentId: model.id, layerId: 'line:#000000', x: 115, y: 227, widthMm: 4, heightMm: 2 })
    expect(raster).toMatchObject({ parentId: model.id, layerId: 'image:#2196f3', x: 121, y: 233, widthMm: 12, heightMm: 8 })
    expect(result.warnings.join(' ')).not.toMatch(/ModelGroup/)
  })

  it('aceita comandos repetidos, separadores e notação exponencial', async () => {
    const result = await parseLacFile(await synthetic([pathObject('M0,0 C1e1,0 0,10 10,10 20,0 10,-10 20,-10')]))
    const points = objectCanvasPoints(vectors(result.objects)[0])
    expect(points).toContainEqual({ x: 5, y: 7.5 })
    expect(points).toContainEqual({ x: 15, y: -7.5 })
    expect(points[points.length - 1]).toEqual({ x: 20, y: 0 })
  })

  it('reconhece Z, extremos coincidentes e is_closed sem fechar outros caminhos', async () => {
    const result = await parseLacFile(await synthetic([
      pathObject('M0 0 L10 0 L10 10 Z M20 0 L30 0 L20 0 M40 0 L50 0'),
      pathObject('M0 20 L10 20 L10 30 M20 20 L30 20 L30 30', true, 2),
    ]))
    expect(vectors(result.objects)[0].contours.map(contour => contour.closed)).toEqual([true, true, false])
    expect(vectors(result.objects)[1].contours.map(contour => contour.closed)).toEqual([true, true])
  })

  it.each(['M0 0 C10 0 1 2', 'M0 0 A1 1 0 0 0 2 2', 'M0 0 L1e309 2', 'M0 0 L2 2 !', 'M0 0'])('avisa e ignora caminho inválido ou não suportado: %s', async path => {
    const result = await parseLacFile(await synthetic([pathObject('M0 0 L1 1'), pathObject(path, false, 2)]))
    expect(vectors(result.objects)).toHaveLength(1)
    expect(result.warnings.join(' ')).toMatch(/Objeto 2:.*(inválido|não suportado|vazio)/)
  })

  it('avisa sobre tipos, transformações e referências não suportados', async () => {
    const file = await synthetic([pathObject('M0 0 L1 1'), { type: 'TextObject', obj_id: 2 }, pathObject('M10 10 L11 11', false, 3)], [
      { obj_id: 1, transform: '1 0 0 1 0 0' }, { obj_id: 2, transform: '1 0 0 1 0 0' },
      { obj_id: 3, transform: 'broken' }, { obj_id: 99, transform: '1 0 0 1 0 0' },
    ])
    const result = await parseLacFile(file)
    expect(vectors(result.objects)).toHaveLength(1)
    expect(result.warnings.join(' ')).toMatch(/TextObject/)
    expect(result.warnings.join(' ')).toMatch(/transformação inválida/)
    expect(result.warnings.join(' ')).toMatch(/99 não encontrada/)
  })

  it('explica a incompatibilidade quando nenhum caminho pode ser importado', async () => {
    const file = await synthetic([pathObject('M0 0 A1 1 0 0 0 2 2')])
    await expect(parseLacFile(file)).rejects.toThrow(/comando de caminho “A” não suportado/)
  })

  it('preserva instâncias repetidas e interrompe ciclos sem duplicar objetos soltos', async () => {
    const file = await synthetic([
      pathObject('M0 0 L1 1'),
      { type: 'AttachedGroup', obj_id: 2, components: [{ obj_id: 1, transform: '1 0 0 1 0 0' }, { obj_id: 2, transform: '1 0 0 1 0 0' }] },
    ], [{ obj_id: 2, transform: '1 0 0 1 10 0' }, { obj_id: 2, transform: '1 0 0 1 30 0' }])
    const result = await parseLacFile(file)
    expect(vectors(result.objects).map(object => object.x)).toEqual([10, 30])
    expect(result.objects.filter(object => object.kind === 'group')).toHaveLength(2)
    expect(result.warnings.join(' ')).toMatch(/hierarquia circular/)
  })

  it('não importa filhos na origem se a transformação do grupo é inválida', async () => {
    const file = await synthetic([
      pathObject('M0 0 L1 1'), pathObject('M10 10 L11 11', false, 2),
      { type: 'AttachedGroup', obj_id: 3, components: [{ obj_id: 2, transform: '1 0 0 1 0 0' }] },
    ], [{ obj_id: 1, transform: '1 0 0 1 0 0' }, { obj_id: 3, transform: 'invalid' }])
    const result = await parseLacFile(file)
    expect(vectors(result.objects)).toHaveLength(1)
    expect(result.warnings.join(' ')).toMatch(/transformação inválida/)
  })

  it('preserva o canvas de desenho e suas dimensões quando não existem mesas de fabricação', async () => {
    const result = await parseLacFile(await drawingOnly(readFileSync(pokemonPath)))
    const leaves = vectors(result.objects)
    expect(result.objects.filter(object => object.kind === 'group')).toHaveLength(4)
    expect(leaves).toHaveLength(36)
    expect(leaves.filter(object => object.layerId === 'fill:#000000')).toHaveLength(32)
    expect(leaves.filter(object => object.layerId === 'line:#e40000')).toHaveLength(4)
    const contours = leaves.flatMap(object => object.contours)
    expect(contours).toHaveLength(100)
    expect(contours.every(contour => contour.closed)).toBe(true)
    const bounds = boundsFromPoints(leaves.flatMap(objectCanvasPoints))
    expect(bounds.minX).toBeCloseTo(36.82991, 2)
    expect(bounds.minY).toBeCloseTo(30.829784, 2)
    expect(Math.abs(bounds.width - 272.973205)).toBeLessThan(.05)
    expect(Math.abs(bounds.height - 170.751503)).toBeLessThan(.05)
    expect(result.warnings.join(' ')).toMatch(/ultrapassa a mesa/)
    const largerBed = await parseLacFile(await drawingOnly(readFileSync(pokemonPath)), { widthMm: 400, heightMm: 300 })
    expect(boundsFromPoints(vectors(largerBed.objects).flatMap(objectCanvasPoints))).toEqual(bounds)
    expect(largerBed.warnings.join(' ')).not.toMatch(/ultrapassa a mesa/)
  })

  it('usa as transformações de fabricação dos quatro Pokémon, mantendo geometria e operações', async () => {
    const bytes = readFileSync(pokemonPath)
    const original = await parseLacFile(await drawingOnly(bytes))
    const imported = await parseLacFile(fileFrom(bytes))
    expect(imported.objects).toHaveLength(0)
    expect(imported.plates).toHaveLength(1)
    const content = imported.plates![0].content
    expect(vectors(content.objects)).toHaveLength(36)
    expect(vectors(content.objects).flatMap(o => o.contours)).toHaveLength(100)
    expect(vectors(content.objects).filter(o => o.layerId === 'fill:#000000')).toHaveLength(32)
    expect(vectors(content.objects).filter(o => o.layerId === 'line:#e40000')).toHaveLength(4)
    const transforms: Record<string, [number, number]> = { 'Blocca 1': [-36.2979, -34.963], 'Blocca 2': [-177.069, 75.4096], 'Blocca 3': [-133.937, 33.8366], 'Blocca 6': [20.2214, -93.5127] }
    for (const group of content.objects.filter(o => o.kind === 'group')) {
      const before = original.objects.find(o => o.kind === 'group' && o.name === group.name)!
      if (before.kind !== 'group') throw new Error('Grupo ausente')
      const [dx, dy] = transforms[group.name]
      for (let i = 0; i < group.childIds.length; i++) {
        const a = content.objects.find(o => o.id === group.childIds[i])!, b = original.objects.find(o => o.id === before.childIds[i])!
        if (a.kind === 'group' || b.kind === 'group') throw new Error('Folha esperada')
        expect(a.x).toBeCloseTo(b.x + dx, 5); expect(a.y).toBeCloseTo(b.y + dy, 5)
        expect(a.widthMm).toBeCloseTo(b.widthMm, 5); expect(a.heightMm).toBeCloseTo(b.heightMm, 5)
      }
    }
  })

  it('preserva LAC numa importação mista e mantém o ajuste do SVG', async () => {
    vi.stubGlobal('DOMParser', getEnv().window.DOMParser)
    const lac = fileFrom(readFileSync(pokemonPath))
    const svg = { name: 'square.svg', type: 'image/svg+xml', size: 150, text: async () => '<svg xmlns="http://www.w3.org/2000/svg" width="10mm" height="10mm" viewBox="0 0 10 10"><path d="M0 0 L10 0 L10 10 L0 10 Z"/></svg>' } as File
    const original = await parseLacFile(lac)
    const mixed = await importArtworkFiles([lac, svg], { widthMm: 200, heightMm: 200 })
    const standaloneSvg = await importArtworkFiles([svg], { widthMm: 200, heightMm: 200 })
    expect(mixed.plates).toHaveLength(1)
    expect(vectors(mixed.plates![0].content.objects).map(objectCanvasPoints)).toEqual(vectors(original.plates![0].content.objects).map(objectCanvasPoints))
    expect(objectCanvasPoints(vectors(mixed.objects)[0])).toEqual(objectCanvasPoints(vectors(standaloneSvg.objects)[0]))
    expect(vectors(mixed.objects)[0]).toMatchObject({ x: 95, y: 95, widthMm: 10, heightMm: 10 })
  })

  it('mantém edição, grupos e preenchimento ao salvar e reabrir em versão 2', async () => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined })
    vi.stubGlobal('window', { setTimeout: vi.fn() })
    setActivePinia(createPinia())
    const store = useAppStore()
    store.addImportResult(await parseLacFile(fileFrom(readFileSync(pokemonPath))))
    const object = vectors(store.designObjects)[0]
    object.x += 7
    object.widthMm *= 1.5
    object.rotation = 30
    object.flipX = true
    store.commitHistory()
    const saved = JSON.parse(JSON.stringify({ version: 2, machine: store.machine, layers: store.layers, objects: store.designObjects }))
    const loaded = parseProject(saved, DEFAULT_MACHINE_SETTINGS)
    expect(loaded.plates[0].objects).toEqual(saved.objects)
    expect(loaded.plates[0].layers).toEqual(saved.layers)
    expect(objectCanvasPoints(vectors(loaded.plates[0].objects)[0])).toEqual(objectCanvasPoints(object))
    expect(loaded.plates[0].objects.filter(object => object.kind === 'group')).toHaveLength(4)
  })
})

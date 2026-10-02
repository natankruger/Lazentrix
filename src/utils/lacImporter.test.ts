import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import JSZip from 'jszip'
import { parseLacFile } from './lacImporter'
import { flattenPathData, parseTransform } from './vectorGeometry'

describe('geometria vetorial', () => {
  it('aplica transformações e aproxima curvas com segmentos', () => {
    const contours = flattenPathData('M0 0 C0 10 10 10 10 0', parseTransform('translate(5 3) rotate(90)'), .05)
    expect(contours).toHaveLength(1)
    expect(contours[0].points.length).toBeGreaterThan(8)
    expect(contours[0].points[0].x).toBeCloseTo(5)
    expect(contours[0].points[0].y).toBeCloseTo(3)
  })
})

describe('importação LAC', () => {
  it('reconstrói grupo, raster e vetores sem importar comandos de máquina', async () => {
    const bytes = readFileSync('lac-example.lac')
    const file = { name: 'lac-example.lac', size: bytes.byteLength, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) } as File
    const imported = await parseLacFile(file, { widthMm: 200, heightMm: 200 })
    expect(imported.plates).toHaveLength(2)
    expect(imported.plates![1].name).toBe('Não distribuídos')
    const result = { objects: imported.plates!.flatMap(p => p.content.objects), suggestedLayers: imported.plates!.flatMap(p => p.content.suggestedLayers), warnings: [...imported.warnings, ...imported.plates!.flatMap(p => p.content.warnings)] }
    const leaves = result.objects.filter(object => object.kind !== 'group')
    expect(result.objects.some(object => object.kind === 'group')).toBe(true)
    expect(leaves.filter(object => object.kind === 'raster')).toHaveLength(1)
    expect(leaves.filter(object => object.kind === 'vector')).toHaveLength(2)
    expect(result.suggestedLayers.some(layer => layer.mode === 'image')).toBe(true)
    expect(result.suggestedLayers.some(layer => layer.mode === 'line')).toBe(true)
    expect(result.warnings.join(' ')).toMatch(/ignorados por segurança/i)
    expect(result.warnings.join(' ')).toMatch(/ultrapassa a mesa/)
    expect(leaves.filter(object => object.kind === 'vector').flatMap(object => object.contours).every(contour => contour.closed)).toBe(true)
    const raster = leaves.find(object => object.kind === 'raster')!
    expect(raster.widthMm).toBeCloseTo(1254 * .170666)
    expect(raster.x).toBeCloseTo(224.59 - 248.827)
    expect(raster.y).toBeCloseTo(-21.7693 + 21.7834)
  })
})

function lacFile(bytes: Uint8Array): File {
  return { name: 'mesas.lac', size: bytes.byteLength, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) } as File
}
async function platesArchive(options: { count?: number; missingMetadata?: boolean; leftovers?: boolean; mirror?: boolean; invalidReference?: boolean; canvases?: number; repeats?: boolean } = {}) {
  const zip = new JSZip(), count = options.count ?? 5
  const canvases = Array.from({ length: options.canvases ?? 1 }, (_, c) => ({ index: c + 1, name: `Canvas ${c + 1}`,
    obj_list: Array.from({ length: count + (options.leftovers ? 1 : 0) }, (_, i) => ({ obj_id: i + 1, name: `Arte ${i + 1}`, type: 'PathObject', path_data: 'M0 -297 L210 -297 L210 0 L0 0 Z', color: '0 0 0 255' })),
    components: Array.from({ length: count + (options.leftovers ? 1 : 0) }, (_, i) => ({ obj_id: i + 1, transform: '1 0 0 1 500 600' })),
  }))
  zip.file('2D/2dmodel.json', JSON.stringify({ canvas_list: canvases }))
  if (!options.canvases) {
    zip.file('Metadata2D/project_settings.json', JSON.stringify({ canvas_settings: [{ index: 1, making_batch_list: [{ material_name: 'A4', making_plate_list: Array.from({ length: count }, (_, i) => ({ plate_mirror: options.mirror, components: [{ obj_id: options.invalidReference && i === 0 ? 999 : options.repeats ? 1 : i + 1, transform: i === 2 ? '0 1 -1 0 0 0' : '1 0 0 1 0 297' }] })) }] }] }))
    if (!options.missingMetadata) zip.file('Metadata2D/making_result.json', JSON.stringify({ canvas_list: [{ index: 1, making_batch_list: [{ index: 1, making_plate_list: Array.from({ length: count }, (_, i) => ({ index: i + 1, polygon_points: [{ x: 14, y: 14 }, { x: i === 2 ? 311 : 224, y: 14 }, { x: i === 2 ? 311 : 224, y: i === 2 ? 224 : 311 }, { x: 14, y: i === 2 ? 224 : 311 }] })) }] }] }))
  }
  return lacFile(await zip.generateAsync({ type: 'uint8array' }))
}

const hollowPath = (globalThis as unknown as { process?: { env: Record<string, string | undefined> } }).process?.env.HOLLOW_LAC_FILE

describe('mesas de fabricação LAC', () => {
  it('separa cinco mesas e aplica a rotação da terceira sem somar o deslocamento do canvas ou polígono', async () => {
    const result = await parseLacFile(await platesArchive())
    expect(result.objects).toHaveLength(0)
    expect(result.plates).toHaveLength(5)
    const ids = new Set<string>()
    for (const [i, plate] of result.plates!.entries()) {
      expect(plate.material).toMatchObject({ x: 0, y: 0, widthMm: i === 2 ? 297 : 210, heightMm: i === 2 ? 210 : 297 })
      expect(plate.content.objects).toHaveLength(1)
      expect(plate.content.objects[0]).toMatchObject({ x: 0, y: 0, widthMm: i === 2 ? 297 : 210, heightMm: i === 2 ? 210 : 297 })
      ids.add(plate.content.objects[0].id)
    }
    expect(ids.size).toBe(5)
  })

  it('preserva artes não distribuídas em uma mesa adicional', async () => {
    const result = await parseLacFile(await platesArchive({ count: 1, leftovers: true }))
    expect(result.plates).toHaveLength(2)
    expect(result.plates![1]).toMatchObject({ name: 'Não distribuídos' })
    expect(result.plates![1].content.objects).toHaveLength(1)
    expect(result.plates![1].content.objects[0]).toMatchObject({ name: 'Arte 2', x: 500, y: 303 })
  })

  it('usa dimensões da máquina com aviso quando o material não tem metadados', async () => {
    const result = await parseLacFile(await platesArchive({ count: 1, missingMetadata: true }), { widthMm: 350, heightMm: 400 })
    expect(result.plates![0].material).toMatchObject({ widthMm: 350, heightMm: 400 })
    expect(result.warnings.join(' ')).toMatch(/tamanho do material não identificado/)
    expect(result.plates![0].content.objects[0]).toMatchObject({ widthMm: 210, heightMm: 297 })
  })

  it('cancela espelhamento de fabricação não suportado', async () => {
    await expect(parseLacFile(await platesArchive({ mirror: true }))).rejects.toThrow(/Espelhamento/)
  })

  it('cria instâncias independentes quando um objeto é usado em mais de uma mesa', async () => {
    const result = await parseLacFile(await platesArchive({ count: 2, repeats: true }))
    const first = result.plates![0].content.objects[0], second = result.plates![1].content.objects[0]
    expect(first.id).not.toBe(second.id)
    expect(first.name).toBe(second.name)
    expect(result.plates![2].name).toBe('Não distribuídos')
  })

  it('preserva referências inválidas como aviso e não perde os outros objetos', async () => {
    const result = await parseLacFile(await platesArchive({ count: 2, invalidReference: true }))
    expect(result.plates![0].content.warnings.join(' ')).toMatch(/999.*não encontrada/)
    expect(result.plates!.flatMap(p => p.content.objects)).toHaveLength(2)
  })

  it('importa todos os canvases quando não há divisão de fabricação', async () => {
    const result = await parseLacFile(await platesArchive({ count: 1, canvases: 2 }))
    expect(result.plates?.map(p => p.name)).toEqual(['Canvas 1', 'Canvas 2'])
    expect(result.plates!.flatMap(p => p.content.objects)).toHaveLength(2)
  })

  it.skipIf(!hollowPath)('valida o arquivo Hollow Knight fornecido localmente', async () => {
    const result = await parseLacFile(lacFile(readFileSync(hollowPath!)))
    expect(result.plates).toHaveLength(5)
    result.plates!.forEach((plate, index) => {
      expect(plate.material).toMatchObject({ widthMm: index === 2 ? 297 : 210, heightMm: index === 2 ? 210 : 297 })
      expect(plate.content.objects).toHaveLength(1)
      const vector = plate.content.objects[0]
      expect(vector.kind).toBe('vector')
      if (vector.kind === 'group') throw new Error('Vetor esperado')
      expect(Math.abs(vector.x)).toBeLessThan(.01); expect(Math.abs(vector.y)).toBeLessThan(.01)
      expect(vector.widthMm).toBeCloseTo(plate.material.widthMm, 2)
      expect(vector.heightMm).toBeCloseTo(plate.material.heightMm, 2)
    })
  })
})

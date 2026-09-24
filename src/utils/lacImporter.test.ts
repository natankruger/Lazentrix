import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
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
    const result = await parseLacFile(file, { widthMm: 200, heightMm: 200 })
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
    expect(raster.x).toBeCloseTo(295.219 - 248.827)
    expect(raster.y).toBeCloseTo(20.4694 + 21.7834)
  })
})

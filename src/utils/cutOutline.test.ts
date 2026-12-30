import { describe, expect, it } from 'vitest'
import {
  createCutOutlineMask,
  customCutBoundsFromDrag,
  fillMaskHoles,
  generateCustomCutOutline,
  generateCutOutline,
  type CutOutlineBitmap,
} from './cutOutline'

function bitmap(width: number, height: number): CutOutlineBitmap {
  return { width, height, data: new Uint8ClampedArray(width * height * 4).fill(255) }
}

function paint(image: CutOutlineBitmap, x: number, y: number, rgba = [0, 0, 0, 255]) {
  image.data.set(rgba, (y * image.width + x) * 4)
}

describe('corte destacado por pixels', () => {
  it('ignora transparência e branco, preservando pixels escuros e coloridos', () => {
    const image = bitmap(4, 1)
    paint(image, 0, 0, [0, 0, 0, 255])
    paint(image, 1, 0, [220, 50, 20, 255])
    paint(image, 2, 0, [0, 0, 0, 0])

    expect([...createCutOutlineMask(image)]).toEqual([1, 1, 0, 0])
  })

  it('descarta ruído quase branco e permite recuperar detalhes com mais sensibilidade', () => {
    const image = bitmap(10, 10)
    paint(image, 3, 3, [248, 248, 248, 255])
    paint(image, 4, 4, [240, 240, 240, 255])
    paint(image, 5, 5, [0, 0, 0, 255])

    const standard = createCutOutlineMask(image, 50)
    const sensitive = createCutOutlineMask(image, 100)

    expect(standard[3 * 10 + 3]).toBe(0)
    expect(standard[4 * 10 + 4]).toBe(1)
    expect(standard[5 * 10 + 5]).toBe(1)
    expect(sensitive[3 * 10 + 3]).toBe(1)
  })

  it('preenche buracos internos sem preencher o espaço externo', () => {
    const mask = new Uint8Array([
      0, 0, 0, 0, 0,
      0, 1, 1, 1, 0,
      0, 1, 0, 1, 0,
      0, 1, 1, 1, 0,
      0, 0, 0, 0, 0,
    ])

    const filled = fillMaskHoles(mask, 5, 5)
    expect(filled[2 * 5 + 2]).toBe(1)
    expect(filled[0]).toBe(0)
  })

  it('gera somente a borda externa de uma arte vazada', () => {
    const image = bitmap(9, 9)
    for (let y = 2; y <= 6; y++) for (let x = 2; x <= 6; x++) {
      if (x === 2 || x === 6 || y === 2 || y === 6) paint(image, x, y)
    }

    const result = generateCutOutline(image, 9, 9, { kind: 'contour', spacingMm: 0, detectionSensitivity: 50 })

    expect(result.contours).toHaveLength(1)
  })

  it('cria ilhas externas separadas para o contorno', () => {
    const image = bitmap(8, 4)
    paint(image, 1, 1)
    paint(image, 6, 2)

    const result = generateCutOutline(image, 8, 4, { kind: 'contour', spacingMm: 0, detectionSensitivity: 50 })

    expect(result.contours).toHaveLength(2)
  })

  it('expande o contorno pela margem física configurada', () => {
    const image = bitmap(10, 10)
    paint(image, 5, 5)

    const withoutSpacing = generateCutOutline(image, 10, 10, { kind: 'contour', spacingMm: 0, detectionSensitivity: 50 })
    const withSpacing = generateCutOutline(image, 10, 10, { kind: 'contour', spacingMm: 1, detectionSensitivity: 50 })

    expect(withSpacing.widthMm).toBeGreaterThan(withoutSpacing.widthMm + 1)
    expect(withSpacing.heightMm).toBeGreaterThan(withoutSpacing.heightMm + 1)
  })

  it('aplica a margem e centraliza os formatos circulares e quadrados', () => {
    const image = bitmap(10, 10)
    paint(image, 2, 3)

    const square = generateCutOutline(image, 10, 10, { kind: 'square', spacingMm: 2, detectionSensitivity: 50 })
    const circle = generateCutOutline(image, 10, 10, { kind: 'circle', spacingMm: 2, detectionSensitivity: 50 })

    expect(square.widthMm).toBeCloseTo(5)
    expect(square.heightMm).toBeCloseTo(5)
    expect(square.centerXmm).toBeCloseTo(2.5)
    expect(square.centerYmm).toBeCloseTo(3.5)
    expect(circle.widthMm).toBeGreaterThan(5)
    expect(circle.heightMm).toBeGreaterThan(5)
    expect(circle.centerXmm).toBeCloseTo(2.5)
    expect(circle.centerYmm).toBeCloseTo(3.5)
  })
})

describe('corte destacado personalizado', () => {
  it.each([
    ['rectangle', 12.5, 24, 4],
    ['square', 12.5, 12.5, 4],
    ['ellipse', 12.5, 24, 152],
    ['circle', 12.5, 12.5, 80],
    ['triangle', 12.5, 24, 3],
  ] as const)('gera %s como caminho fechado na caixa em mm', (shape, widthMm, heightMm, pointCount) => {
    const result = generateCustomCutOutline(shape, { x: -3.25, y: 7, widthMm, heightMm })
    expect(result).toMatchObject({
      widthMm, heightMm, centerXmm: -3.25 + widthMm / 2, centerYmm: 7 + heightMm / 2,
      contours: [{ closed: true, fill: null, stroke: '#dc2626' }],
    })

    const points = result!.contours[0].points
    expect(points).toHaveLength(pointCount)
    expect(Math.min(...points.map(point => point.x))).toBeCloseTo(0)
    expect(Math.min(...points.map(point => point.y))).toBeCloseTo(0)
    expect(Math.max(...points.map(point => point.x))).toBeCloseTo(widthMm)
    expect(Math.max(...points.map(point => point.y))).toBeCloseTo(heightMm)
    expect(points[0]).not.toEqual(points[points.length - 1])
  })

  it.each([
    [{ x: 15, y: 18 }, 10, 10],
    [{ x: 5, y: 18 }, 5, 10],
    [{ x: 15, y: 2 }, 10, 2],
    [{ x: 5, y: 2 }, 5, 2],
  ] as const)('calcula a caixa em qualquer direção', (end, x, y) => {
    expect(customCutBoundsFromDrag('rectangle', { x: 10, y: 10 }, end)).toEqual({ x, y, widthMm: 5, heightMm: 8 })
  })

  it.each(['square', 'circle'] as const)('mantém as dimensões iguais ao arrastar %s', shape => {
    const bounds = customCutBoundsFromDrag(shape, { x: 6, y: 12 }, { x: 2, y: 6 })
    expect(bounds).toEqual({ x: 0, y: 6, widthMm: 6, heightMm: 6 })
    expect(generateCustomCutOutline(shape, { ...bounds, heightMm: 4 })).toBeNull()
  })

  it.each([{ widthMm: 0 }, { heightMm: 0.0005 }, { widthMm: Infinity }, { x: NaN }])('rejeita caixa inválida %o', invalid => {
    expect(generateCustomCutOutline('rectangle', { x: 0, y: 0, widthMm: 10, heightMm: 20, ...invalid })).toBeNull()
  })
})

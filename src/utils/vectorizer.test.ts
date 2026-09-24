import { describe, expect, it } from 'vitest'
import type { VectorPoint } from '@/types'
import { DEFAULT_VECTORIZATION_SETTINGS, finalizeVectorContours, signedArea, simplifyClosedContour } from './vectorizer'

const square = (x: number, y: number, size: number): VectorPoint[] => [
  { x, y }, { x: x + size, y }, { x: x + size, y: y + size }, { x, y: y + size },
]

describe('pós-processamento da vetorização', () => {
  it('ordena contornos internos antes dos externos', () => {
    const result = finalizeVectorContours([square(0, 0, 20), square(5, 5, 4)], {
      ...DEFAULT_VECTORIZATION_SETTINGS,
      simplifyToleranceMm: 0,
    })

    expect(result).toHaveLength(2)
    expect(Math.abs(signedArea(result[0].points))).toBe(16)
    expect(Math.abs(signedArea(result[1].points))).toBe(400)
  })

  it('remove manchas pela área física configurada', () => {
    const result = finalizeVectorContours([square(0, 0, 10), square(20, 20, 0.5)], {
      ...DEFAULT_VECTORIZATION_SETTINGS,
      speckAreaMm2: 0.3,
      simplifyToleranceMm: 0,
    })

    expect(result).toHaveLength(1)
    expect(Math.abs(signedArea(result[0].points))).toBe(100)
  })

  it('simplifica pontos colineares sem abrir o contorno', () => {
    const points = [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }]
    const result = simplifyClosedContour(points, 0.05)

    expect(result.length).toBeLessThan(points.length)
    expect(result.length).toBeGreaterThanOrEqual(3)
  })
})

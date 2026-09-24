import { describe, expect, it } from 'vitest'
import type { DesignObject, LayerSettings, VectorDesignObject } from '@/types'
import {
  clampPointToWorkArea,
  fitObjectsToWorkArea,
  getObjectBounds,
  isLayerCompatible,
  validateObjectInWorkArea,
} from './designGeometry'

const area = { widthMm: 100, heightMm: 80 }
const raster = { kind: 'raster' as const, x: 0, y: 0, widthMm: 10, heightMm: 10, rotation: 0 }

function vector(patch: Partial<VectorDesignObject> = {}): VectorDesignObject {
  return {
    id: 'vector', kind: 'vector', name: 'Vetor', layerId: 'line', parentId: null,
    x: 0, y: 0, widthMm: 10, heightMm: 10, sourceWidthMm: 10, sourceHeightMm: 10,
    rotation: 0, flipX: false, flipY: false, visible: true, locked: false,
    contours: [{ points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }], closed: true, fill: null, stroke: '#000', fillRule: 'nonzero' }],
    ...patch,
  }
}

describe('geometria da mesa', () => {
  it('aceita e ajusta diferenças de até 0,05 mm na borda', () => {
    const object = { ...raster, x: -0.049 }
    expect(validateObjectInWorkArea(object, area).inside).toBe(true)
    expect(clampPointToWorkArea({ x: -0.049, y: 80.04 }, area)).toEqual({ x: 0, y: 80 })
  })

  it('rejeita excesso maior que 0,05 mm', () => {
    const result = validateObjectInWorkArea({ ...raster, x: -0.051 }, area)
    expect(result.inside).toBe(false)
    expect(result.overflow.left).toBeCloseTo(0.051)
  })

  it('calcula os cantos após rotação', () => {
    const bounds = getObjectBounds({ ...raster, rotation: 45 })
    expect(bounds.minX).toBeLessThan(-2)
    expect(bounds.maxX).toBeGreaterThan(12)
  })

  it('ajusta um lote rotacionado completamente para dentro da mesa', () => {
    const objects: DesignObject[] = [vector({ x: -40, y: 90, widthMm: 200, heightMm: 30, rotation: 35 })]
    fitObjectsToWorkArea(objects, area)
    expect(validateObjectInWorkArea(objects[0] as VectorDesignObject, area).inside).toBe(true)
    const bounds = getObjectBounds(objects[0] as VectorDesignObject)
    expect(bounds.width).toBeLessThanOrEqual(80.001)
    expect(bounds.height).toBeLessThanOrEqual(64.001)
  })
})

describe('compatibilidade de camadas', () => {
  const imageLayer = { mode: 'image' } as LayerSettings
  const lineLayer = { mode: 'line' } as LayerSettings
  it('separa raster de vetores', () => {
    expect(isLayerCompatible({ kind: 'raster' } as any, imageLayer)).toBe(true)
    expect(isLayerCompatible({ kind: 'raster' } as any, lineLayer)).toBe(false)
    expect(isLayerCompatible({ kind: 'vector' } as any, imageLayer)).toBe(false)
    expect(isLayerCompatible({ kind: 'vector' } as any, lineLayer)).toBe(true)
  })
})

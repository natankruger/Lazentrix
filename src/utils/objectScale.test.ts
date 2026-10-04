import { describe, expect, it } from 'vitest'
import type { VectorDesignObject } from '@/types'
import { commonObjectScale, minimumObjectSize, objectScale, scaledObjectGeometry } from './objectScale'

function vector(overrides: Partial<VectorDesignObject> = {}): VectorDesignObject {
  return { id: 'v', kind: 'vector', name: 'Vetor', layerId: 'line', parentId: null, x: 10, y: 20,
    widthMm: 40, heightMm: 20, importedWidthMm: 40, importedHeightMm: 20, sourceWidthMm: 100, sourceHeightMm: 50,
    rotation: 45, flipX: true, flipY: false, visible: true, locked: false, contours: [], ...overrides }
}

describe('escala relativa à importação', () => {
  it.each([70, 130, 12.5, 0.01])('aplica %s%% mantendo o centro e a geometria de origem', percent => {
    const object = vector()
    const geometry = scaledObjectGeometry(object, percent, 'both')
    expect(geometry.widthMm).toBeCloseTo(40 * percent / 100, 10)
    expect(geometry.heightMm).toBeCloseTo(20 * percent / 100, 10)
    expect(geometry.x + geometry.widthMm / 2).toBeCloseTo(30)
    expect(geometry.y + geometry.heightMm / 2).toBeCloseTo(30)
    expect(object).toMatchObject({ sourceWidthMm: 100, widthMm: 40, rotation: 45, flipX: true })
  })

  it('altera apenas o eixo solicitado e restaura ambos os eixos', () => {
    const object = vector({ widthMm: 28, heightMm: 26 })
    expect(objectScale(object)).toEqual({ x: 70, y: 130 })
    expect(scaledObjectGeometry(object, 12.5, 'x')).toMatchObject({ widthMm: 5, heightMm: 26, y: 20 })
    expect(scaledObjectGeometry(object, 12.5, 'y')).toMatchObject({ widthMm: 28, heightMm: 2.5, x: 10 })
    expect(scaledObjectGeometry(object, 100, 'both')).toMatchObject({ widthMm: 40, heightMm: 20 })
  })

  it('identifica valores comuns, eixos desiguais e seleções mistas com tolerância', () => {
    const first = vector({ widthMm: 28, heightMm: 14 })
    const sameScale = vector({ widthMm: 56, heightMm: 28, importedWidthMm: 80, importedHeightMm: 40 })
    expect(commonObjectScale([first, sameScale], 'both')).toBe(70)
    sameScale.heightMm = 52
    expect(commonObjectScale([first, sameScale], 'both')).toBeNull()
    expect(commonObjectScale([first, sameScale], 'x')).toBe(70)
    expect(commonObjectScale([first, sameScale], 'y')).toBeNull()
    expect(commonObjectScale([], 'both')).toBeNull()
    expect(commonObjectScale([vector(), vector({ widthMm: 40.0000001 })], 'both')).toBe(100)
    expect(commonObjectScale([vector(), vector({ widthMm: 40.000001 })], 'both')).toBeNull()
  })

  it('usa mínimos relativos mesmo abaixo do antigo piso de 0,01 mm', () => {
    const object = vector({ importedWidthMm: 1, importedHeightMm: 2 })
    expect(minimumObjectSize(object)).toEqual({ width: 0.0001, height: 0.0002 })
    expect(scaledObjectGeometry(object, 0.01, 'both')).toMatchObject({ widthMm: 0.0001, heightMm: 0.0002 })
  })

  it.each([0, -1, 0.009, NaN, Infinity, -Infinity])('rejeita %s sem alterar o objeto', value => {
    const object = vector(), before = structuredClone(object)
    expect(() => scaledObjectGeometry(object, value, 'both')).toThrow(/escala/)
    expect(object).toEqual(before)
  })

  it('rejeita overflow sem alterar o objeto', () => {
    expect(() => scaledObjectGeometry(vector({ importedWidthMm: Number.MAX_VALUE }), 200, 'both')).toThrow(/dimensões/)
  })
})

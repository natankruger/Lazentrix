import { describe, expect, it, vi } from 'vitest'
vi.mock('fabric', () => import('fabric/node'))
import { StaticCanvas, Path } from 'fabric'
import { createVectorShape } from './vectorRendering'
import { filledIntervalsAt, groupFillContours } from './vectorFill'
import type { VectorContour, VectorDesignObject } from '@/types'

function square(min: number, max: number, fillRule: VectorContour['fillRule'], reverse = false): VectorContour {
  const points = [{ x: min, y: min }, { x: max, y: min }, { x: max, y: max }, { x: min, y: max }]
  return { points: reverse ? points.reverse() : points, closed: true, fill: '#000000', stroke: null, fillRule }
}
function object(contours: VectorContour[]): VectorDesignObject {
  return { id: 'vector', kind: 'vector', name: 'Test', layerId: 'fill', parentId: null, x: 0, y: 0, widthMm: 10, heightMm: 10,
    sourceWidthMm: 10, sourceHeightMm: 10, rotation: 0, flipX: false, flipY: false, visible: true, locked: false, contours }
}

describe('preenchimento composto na tela', () => {
  it.each([
    ['evenodd', false, true], ['evenodd', true, true], ['nonzero', true, true], ['nonzero', false, false],
  ] as const)('%s com direção invertida=%s preserva os vazios também na hachura', async (rule, reverse, hole) => {
    const contours = [square(0, 10, rule), square(3, 7, rule, reverse)]
    const canvas = new StaticCanvas(undefined, { width: 150, height: 150, backgroundColor: '#ffffff', renderOnAddRemove: false })
    try {
      const shape = createVectorShape(object(contours), 'fill', '#000000', 1)
      shape.set({ left: 75, top: 75, originX: 'center', originY: 'center', scaleX: 10, scaleY: 10 })
      canvas.add(shape)
      canvas.renderAll()
      const ctx = canvas.getElement().getContext('2d')!
      expect([...ctx.getImageData(35, 75, 1, 1).data]).toEqual([0, 0, 0, 255])
      expect([...ctx.getImageData(75, 75, 1, 1).data]).toEqual(hole ? [255, 255, 255, 255] : [0, 0, 0, 255])
      expect(shape.getObjects()).toHaveLength(1)
      expect(shape.getObjects()[0]).toBeInstanceOf(Path)
      for (const vertical of [false, true]) {
        expect(filledIntervalsAt(groupFillContours(contours), 5, vertical)).toEqual(hole ? [[0, 3], [7, 10]] : [[0, 10]])
      }
    } finally { await canvas.dispose() }
  })

  it('usa somente traços em modo de linha e mantém a moldura independente da espessura', async () => {
    const source = object([square(0, 10, 'nonzero'), square(3, 7, 'nonzero')])
    for (const width of [.1, 2]) {
      const shape = createVectorShape(source, 'line', '#e40000', width)
      expect(shape.width).toBe(10)
      expect(shape.height).toBe(10)
      const path = shape.getObjects()[0] as Path
      expect(path.fill).toBeNull()
      expect(path.stroke).toBe('#e40000')
      expect(path.left).toBe(0)
      expect(path.top).toBe(0)
      shape.dispose()
    }
  })

  it('mantém subcaminhos abertos sem criar ligação entre eles', () => {
    const contours = [square(0, 10, 'nonzero'), square(3, 7, 'nonzero')].map(contour => ({ ...contour, closed: false }))
    const shape = createVectorShape(object(contours), 'line', '#000', .1)
    const path = shape.getObjects()[0] as Path
    expect(path.path.filter(command => command[0] === 'M')).toHaveLength(2)
    expect(path.path.some(command => command[0] === 'Z')).toBe(false)
    expect(filledIntervalsAt(groupFillContours(contours), 5, false)).toEqual([])
    shape.dispose()
  })
})

describe('hachura nas bordas', () => {
  it('une sobreposições nonzero e respeita paridade evenodd', () => {
    for (const rule of ['nonzero', 'evenodd'] as const) {
      const second = square(0, 10, rule)
      second.points = second.points.map(point => ({ x: point.x + 5, y: point.y }))
      const groups = groupFillContours([square(0, 10, rule), second])
      expect(filledIntervalsAt(groups, 5, false)).toEqual(rule === 'nonzero' ? [[0, 15]] : [[0, 5], [10, 15]])
      expect(filledIntervalsAt(groups, 10, false)).toEqual([])
    }
  })

  it('agrupa cruzamentos coincidentes e evita gravar duas vezes grupos de regras diferentes', () => {
    const first = square(0, 10, 'nonzero')
    expect(filledIntervalsAt(groupFillContours([first, square(0, 10, 'nonzero', true)]), 5, false)).toEqual([])
    expect(filledIntervalsAt(groupFillContours([first, square(0, 10, 'evenodd')]), 5, false)).toEqual([[0, 10]])
  })
})

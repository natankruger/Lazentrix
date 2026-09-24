import { FixedLayout, Group, LayoutManager, Path } from 'fabric'
import type { LayerMode, VectorContour, VectorDesignObject } from '@/types'
import { groupFillContours } from './vectorFill'

function contourPath(contours: VectorContour[]): string {
  return contours.filter(contour => contour.points.length > 1).map(contour =>
    contour.points.map((point, index) => `${index ? 'L' : 'M'} ${point.x} ${point.y}`).join(' ') + (contour.closed ? ' Z' : ''),
  ).join(' ')
}

export function createVectorShape(object: VectorDesignObject, mode: LayerMode, color: string, strokeWidth: number): Group {
  const paths: Path[] = []
  const addPath = (contours: VectorContour[], fillRule: VectorContour['fillRule'], filled: boolean) => {
    const data = contourPath(contours)
    if (!data) return
    paths.push(new Path(data, {
      fill: filled ? color : null, stroke: filled ? null : color,
      strokeWidth: filled ? 0 : strokeWidth, strokeUniform: true, fillRule,
      originX: 'center', originY: 'center', objectCaching: false,
    }))
  }
  if (mode === 'fill') {
    for (const group of groupFillContours(object.contours)) addPath(group.contours, group.fillRule, true)
    addPath(object.contours.filter(contour => !contour.closed), 'nonzero', false)
  } else addPath(object.contours, 'nonzero', false)

  const width = Math.max(.001, object.sourceWidthMm), height = Math.max(.001, object.sourceHeightMm)
  const shape = new Group(paths, {
    width, height, strokeWidth: 0, subTargetCheck: false, objectCaching: false,
    layoutManager: new LayoutManager(new FixedLayout()),
  })
  // Use the source geometry as the frame; stroke width must not change its scale or center.
  for (const path of paths) path.set({ left: path.pathOffset.x - width / 2, top: path.pathOffset.y - height / 2 })
  return shape
}

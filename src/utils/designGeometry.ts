import type { DesignObject, LayerSettings, LeafDesignObject, VectorContour } from '@/types'

export interface Point2D { x: number; y: number }
export interface Bounds2D { minX: number; minY: number; maxX: number; maxY: number; width: number; height: number }
export interface WorkAreaValidation {
  bounds: Bounds2D
  inside: boolean
  overflow: { left: number; top: number; right: number; bottom: number; max: number }
}

export const WORK_AREA_TOLERANCE_MM = 0.05

export interface GeometricObject {
  kind: 'raster' | 'vector'
  x: number
  y: number
  widthMm: number
  heightMm: number
  sourceWidthMm?: number
  sourceHeightMm?: number
  rotation: number
  flipX?: boolean
  flipY?: boolean
  contours?: VectorContour[]
}

export function transformLocalPoint(object: GeometricObject, point: Point2D): Point2D {
  let x = point.x
  let y = point.y
  if (object.kind === 'vector') {
    x *= object.widthMm / Math.max(0.001, object.sourceWidthMm ?? object.widthMm)
    y *= object.heightMm / Math.max(0.001, object.sourceHeightMm ?? object.heightMm)
  }
  if (object.flipX) x = object.widthMm - x
  if (object.flipY) y = object.heightMm - y
  const dx = x - object.widthMm / 2
  const dy = y - object.heightMm / 2
  const radians = object.rotation * Math.PI / 180
  const cos = Math.cos(radians)
  const sin = Math.sin(radians)
  return {
    x: object.x + object.widthMm / 2 + dx * cos - dy * sin,
    y: object.y + object.heightMm / 2 + dx * sin + dy * cos,
  }
}

export function getObjectCanvasCorners(object: GeometricObject): Point2D[] {
  return [
    { x: 0, y: 0 }, { x: object.widthMm, y: 0 },
    { x: object.widthMm, y: object.heightMm }, { x: 0, y: object.heightMm },
  ].map(point => transformLocalPoint(object, point))
}

export function objectCanvasPoints(object: GeometricObject): Point2D[] {
  if (object.kind === 'vector' && object.contours?.some(contour => contour.points.length)) {
    return object.contours.flatMap(contour => contour.points.map(point => transformLocalPoint(object, point)))
  }
  return getObjectCanvasCorners(object)
}

export function boundsFromPoints(points: Point2D[]): Bounds2D {
  if (!points.length) return { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 }
  const minX = Math.min(...points.map(point => point.x))
  const minY = Math.min(...points.map(point => point.y))
  const maxX = Math.max(...points.map(point => point.x))
  const maxY = Math.max(...points.map(point => point.y))
  return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY }
}

export function getObjectBounds(object: GeometricObject): Bounds2D {
  return boundsFromPoints(objectCanvasPoints(object))
}

export function validateObjectInWorkArea(
  object: GeometricObject,
  workArea: { widthMm: number; heightMm: number },
  tolerance = WORK_AREA_TOLERANCE_MM,
): WorkAreaValidation {
  const bounds = getObjectBounds(object)
  const overflow = {
    left: Math.max(0, -bounds.minX),
    top: Math.max(0, -bounds.minY),
    right: Math.max(0, bounds.maxX - workArea.widthMm),
    bottom: Math.max(0, bounds.maxY - workArea.heightMm),
    max: 0,
  }
  overflow.max = Math.max(overflow.left, overflow.top, overflow.right, overflow.bottom)
  return { bounds, overflow, inside: overflow.max <= tolerance }
}

export function clampPointToWorkArea(
  point: Point2D,
  workArea: { widthMm: number; heightMm: number },
  tolerance = WORK_AREA_TOLERANCE_MM,
): Point2D {
  const clampEdge = (value: number, max: number) => {
    if (value < 0 && value >= -tolerance) return 0
    if (value > max && value <= max + tolerance) return max
    return value
  }
  return { x: clampEdge(point.x, workArea.widthMm), y: clampEdge(point.y, workArea.heightMm) }
}

export function fitObjectsToWorkArea(
  objects: DesignObject[],
  workArea: { widthMm: number; heightMm: number },
  fillRatio = 0.8,
): void {
  const leaves = objects.filter((object): object is LeafDesignObject => object.kind !== 'group')
  if (!leaves.length) return
  let bounds = boundsFromPoints(leaves.flatMap(objectCanvasPoints))
  const targetWidth = Math.max(0.001, workArea.widthMm * fillRatio)
  const targetHeight = Math.max(0.001, workArea.heightMm * fillRatio)
  const scale = Math.min(1, targetWidth / Math.max(0.001, bounds.width), targetHeight / Math.max(0.001, bounds.height))
  if (scale < 1) {
    for (const object of leaves) {
      object.x *= scale
      object.y *= scale
      object.widthMm *= scale
      object.heightMm *= scale
    }
    bounds = boundsFromPoints(leaves.flatMap(objectCanvasPoints))
  }
  const dx = (workArea.widthMm - bounds.width) / 2 - bounds.minX
  const dy = (workArea.heightMm - bounds.height) / 2 - bounds.minY
  for (const object of leaves) {
    object.x += dx
    object.y += dy
  }
}

export function isLayerCompatible(object: Pick<LeafDesignObject, 'kind'>, layer: Pick<LayerSettings, 'mode'>): boolean {
  return object.kind === 'raster' ? layer.mode === 'image' : layer.mode !== 'image'
}

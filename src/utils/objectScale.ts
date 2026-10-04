import type { LeafDesignObject } from '@/types'

export type ScaleAxis = 'both' | 'x' | 'y'
export const MIN_OBJECT_SCALE = 0.01
const SCALE_TOLERANCE = 0.000001

export function initializeImportedSize(object: LeafDesignObject) {
  object.importedWidthMm ??= object.widthMm
  object.importedHeightMm ??= object.heightMm
}

export function importedSize(object: LeafDesignObject) {
  return { width: object.importedWidthMm ?? object.widthMm, height: object.importedHeightMm ?? object.heightMm }
}

export function minimumObjectSize(object: LeafDesignObject) {
  const size = importedSize(object)
  return { width: size.width * (MIN_OBJECT_SCALE / 100), height: size.height * (MIN_OBJECT_SCALE / 100) }
}

export function objectScale(object: LeafDesignObject) {
  const size = importedSize(object)
  return { x: object.widthMm / size.width * 100, y: object.heightMm / size.height * 100 }
}

export function commonObjectScale(objects: LeafDesignObject[], axis: ScaleAxis): number | null {
  const values = objects.flatMap(object => {
    const scale = objectScale(object)
    return axis === 'both' ? [scale.x, scale.y] : [scale[axis]]
  })
  const first = values[0]
  return first !== undefined && values.every(value => Number.isFinite(value) && Math.abs(value - first) <= SCALE_TOLERANCE) ? first : null
}

export function scaledObjectGeometry(object: LeafDesignObject, percent: number, axis: ScaleAxis) {
  if (!Number.isFinite(percent) || percent < MIN_OBJECT_SCALE) throw new Error('Informe uma escala de pelo menos 0,01%.')
  const size = importedSize(object)
  const widthMm = axis === 'y' ? object.widthMm : size.width * (percent / 100)
  const heightMm = axis === 'x' ? object.heightMm : size.height * (percent / 100)
  const x = object.x + (object.widthMm - widthMm) / 2
  const y = object.y + (object.heightMm - heightMm) / 2
  if (![widthMm, heightMm].every(value => Number.isFinite(value) && value > 0) || ![x, y].every(Number.isFinite)) {
    throw new Error('A escala resulta em dimensões inválidas.')
  }
  return { x, y, widthMm, heightMm }
}

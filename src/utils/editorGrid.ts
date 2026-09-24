import type { Point2D } from './designGeometry'

export const GRID_STEP_MM = 10

export function snapMachinePointToGrid(point: Point2D): Point2D {
  return {
    x: Math.round(point.x / GRID_STEP_MM) * GRID_STEP_MM,
    y: Math.round(point.y / GRID_STEP_MM) * GRID_STEP_MM,
  }
}

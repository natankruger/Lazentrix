import type { VectorContour } from '@/types'

export interface FillContourGroup {
  fillRule: VectorContour['fillRule']
  contours: VectorContour[]
}

export function groupFillContours(contours: VectorContour[]): FillContourGroup[] {
  return (['nonzero', 'evenodd'] as const).map(fillRule => ({
    fillRule,
    contours: contours.filter(contour => contour.closed && contour.points.length > 2 && contour.fillRule === fillRule),
  })).filter(group => group.contours.length)
}

export function filledIntervalsAt(groups: FillContourGroup[], value: number, vertical: boolean): Array<[number, number]> {
  const intervals: Array<[number, number]> = []
  for (const group of groups) {
    const hits: Array<{ position: number; winding: number }> = []
    for (const { points } of group.contours) {
      for (let i = 0; i < points.length; i++) {
        const a = points[i], b = points[(i + 1) % points.length]
        const ac = vertical ? a.x : a.y, bc = vertical ? b.x : b.y
        if ((ac <= value && bc > value) || (bc <= value && ac > value)) {
          hits.push({
            position: (vertical ? a.y : a.x) + (value - ac) / (bc - ac) * ((vertical ? b.y : b.x) - (vertical ? a.y : a.x)),
            winding: bc > ac ? 1 : -1,
          })
        }
      }
    }
    hits.sort((a, b) => a.position - b.position)
    let winding = 0, start = 0
    for (let i = 0; i < hits.length;) {
      const position = hits[i].position
      const wasInside = group.fillRule === 'evenodd' ? Math.abs(winding) % 2 !== 0 : winding !== 0
      // Coincident crossings must be processed together, including shared vertices.
      do { winding += hits[i++].winding } while (i < hits.length && Math.abs(hits[i].position - position) <= 1e-9)
      const inside = group.fillRule === 'evenodd' ? Math.abs(winding) % 2 !== 0 : winding !== 0
      if (!wasInside && inside) start = position
      if (wasInside && !inside && position - start > 1e-9) intervals.push([start, position])
    }
  }
  const merged: Array<[number, number]> = []
  for (const interval of intervals.sort((a, b) => a[0] - b[0])) {
    const last = merged[merged.length - 1]
    if (last && interval[0] <= last[1] + 1e-9) last[1] = Math.max(last[1], interval[1])
    else merged.push([...interval])
  }
  return merged
}

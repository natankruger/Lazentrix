/// <reference lib="webworker" />
import ImageTracer from 'imagetracerjs'
import type { VectorizationSettings } from '@/types'

interface TraceRequest {
  id: number
  width: number
  height: number
  pixels: ArrayBuffer
  widthMm: number
  heightMm: number
  settings: VectorizationSettings
}

interface Point { x: number; y: number }

function flattenQuadratic(p0: Point, control: Point, end: Point, tolerance: number, output: Point[], depth = 0) {
  const dx = end.x - p0.x
  const dy = end.y - p0.y
  const distance = Math.abs(dy * control.x - dx * control.y + end.x * p0.y - end.y * p0.x) / Math.max(1e-9, Math.hypot(dx, dy))
  if (depth >= 12 || distance <= tolerance) {
    output.push(end)
    return
  }
  const a = { x: (p0.x + control.x) / 2, y: (p0.y + control.y) / 2 }
  const b = { x: (control.x + end.x) / 2, y: (control.y + end.y) / 2 }
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
  flattenQuadratic(p0, a, mid, tolerance, output, depth + 1)
  flattenQuadratic(mid, b, end, tolerance, output, depth + 1)
}

function smoothingOptions(value: VectorizationSettings['smoothing']) {
  if (value === 'none') return { ltres: .05, qtres: .05, blurradius: 0, rightangleenhance: true }
  if (value === 'low') return { ltres: .5, qtres: .5, blurradius: 0, rightangleenhance: true }
  if (value === 'high') return { ltres: 2, qtres: 2, blurradius: 2, rightangleenhance: false }
  return { ltres: 1, qtres: 1, blurradius: 1, rightangleenhance: true }
}

self.onmessage = (event: MessageEvent<TraceRequest>) => {
  const request = event.data
  try {
    const source = new Uint8ClampedArray(request.pixels)
    const binary = new Uint8ClampedArray(source.length)
    for (let index = 0; index < source.length; index += 4) {
      const opaque = source[index + 3] > 2
      const dark = request.settings.invert ? source[index] >= request.settings.threshold : source[index] < request.settings.threshold
      const value = opaque && dark ? 0 : 255
      binary[index] = binary[index + 1] = binary[index + 2] = value
      binary[index + 3] = 255
    }
    const options: Record<string, unknown> = {
      ...smoothingOptions(request.settings.smoothing), pathomit: 0, colorsampling: 0,
      colorquantcycles: 1, numberofcolors: 2, layering: 0, linefilter: false,
      pal: [{ r: 0, g: 0, b: 0, a: 255 }, { r: 255, g: 255, b: 255, a: 255 }],
    }
    const traced = ImageTracer.imagedataToTracedata({ width: request.width, height: request.height, data: binary }, options)
    const scaleX = request.widthMm / request.width
    const scaleY = request.heightMm / request.height
    const tolerance = .05
    let rawPointCount = 0
    const contours: Point[][] = []
    for (const path of traced.layers?.[0] ?? []) {
      if (!path.segments?.length) continue
      const first = path.segments[0]
      let current = { x: first.x1 * scaleX, y: first.y1 * scaleY }
      const points: Point[] = [current]
      for (const segment of path.segments) {
        if (segment.type === 'Q' && Number.isFinite(segment.x3)) {
          const control = { x: segment.x2 * scaleX, y: segment.y2 * scaleY }
          const end = { x: segment.x3 * scaleX, y: segment.y3 * scaleY }
          flattenQuadratic(current, control, end, tolerance, points)
          current = end
        } else {
          current = { x: segment.x2 * scaleX, y: segment.y2 * scaleY }
          points.push(current)
        }
      }
      rawPointCount += points.length
      if (rawPointCount > 1_000_000) throw new Error('A vetorização gerou detalhes demais. Reduza o nível de detalhe.')
      contours.push(points)
    }
    self.postMessage({ id: request.id, contours })
  } catch (error) {
    self.postMessage({ id: request.id, error: error instanceof Error ? error.message : String(error) })
  }
}

export {}

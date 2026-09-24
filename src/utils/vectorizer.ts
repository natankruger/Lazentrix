import type { RasterDesignObject, VectorContour, VectorPoint, VectorizationResult, VectorizationSettings } from '@/types'
import { prepareRasterForVectorization } from '@/utils/rasterProcessor'

export const DEFAULT_VECTORIZATION_SETTINGS: VectorizationSettings = {
  threshold: 128,
  invert: false,
  speckAreaMm2: 0,
  smoothing: 'medium',
  simplifyToleranceMm: .05,
  detail: 'normal',
}

const DETAIL_PIXELS = { fast: 500_000, normal: 1_000_000, high: 2_000_000 } as const
const MAX_CONTOURS = 5_000
const MAX_POINTS = 250_000
let worker: Worker | null = null
let requestCounter = 0
const pending = new Map<number, { resolve: (points: VectorPoint[][]) => void; reject: (error: Error) => void }>()

function getWorker() {
  if (worker) return worker
  worker = new Worker(new URL('./vectorization.worker.ts', import.meta.url), { type: 'module' })
  worker.onmessage = (event: MessageEvent<{ id: number; contours?: VectorPoint[][]; error?: string }>) => {
    const request = pending.get(event.data.id)
    if (!request) return
    pending.delete(event.data.id)
    if (event.data.error) request.reject(new Error(event.data.error))
    else request.resolve(event.data.contours ?? [])
  }
  worker.onerror = event => {
    const error = new Error(event.message || 'Falha no worker de vetorização.')
    pending.forEach(request => request.reject(error))
    pending.clear()
    worker?.terminate()
    worker = null
  }
  return worker
}

function traceInWorker(image: ImageData, object: RasterDesignObject, settings: VectorizationSettings): Promise<VectorPoint[][]> {
  const id = ++requestCounter
  const pixels = new Uint8ClampedArray(image.data)
  const task = new Promise<VectorPoint[][]>((resolve, reject) => pending.set(id, { resolve, reject }))
  getWorker().postMessage({ id, width: image.width, height: image.height, pixels: pixels.buffer, widthMm: object.widthMm, heightMm: object.heightMm, settings }, [pixels.buffer])
  return task
}

export function signedArea(points: VectorPoint[]): number {
  return points.reduce((sum, point, index) => {
    const next = points[(index + 1) % points.length]
    return sum + point.x * next.y - next.x * point.y
  }, 0) / 2
}

function distanceToLine(point: VectorPoint, start: VectorPoint, end: VectorPoint) {
  const dx = end.x - start.x, dy = end.y - start.y
  if (Math.abs(dx) + Math.abs(dy) < 1e-9) return Math.hypot(point.x - start.x, point.y - start.y)
  return Math.abs(dy * point.x - dx * point.y + end.x * start.y - end.y * start.x) / Math.hypot(dx, dy)
}

function simplifyOpen(points: VectorPoint[], tolerance: number): VectorPoint[] {
  if (points.length <= 2) return points
  let farthest = 0, distance = 0
  for (let index = 1; index < points.length - 1; index++) {
    const next = distanceToLine(points[index], points[0], points[points.length - 1])
    if (next > distance) { distance = next; farthest = index }
  }
  if (distance <= tolerance) return [points[0], points[points.length - 1]]
  return [...simplifyOpen(points.slice(0, farthest + 1), tolerance).slice(0, -1), ...simplifyOpen(points.slice(farthest), tolerance)]
}

export function simplifyClosedContour(points: VectorPoint[], tolerance: number): VectorPoint[] {
  if (points.length <= 4 || tolerance <= 0) return points
  let split = 1, farthest = 0
  for (let index = 1; index < points.length; index++) {
    const distance = Math.hypot(points[index].x - points[0].x, points[index].y - points[0].y)
    if (distance > farthest) { farthest = distance; split = index }
  }
  const first = simplifyOpen(points.slice(0, split + 1), tolerance)
  const second = simplifyOpen([...points.slice(split), points[0]], tolerance)
  const simplified = [...first.slice(0, -1), ...second.slice(0, -1)]
  return simplified.length >= 3 ? simplified : points
}

function pointInPolygon(point: VectorPoint, polygon: VectorPoint[]) {
  let inside = false
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i], b = polygon[j]
    if ((a.y > point.y) !== (b.y > point.y) && point.x < (b.x - a.x) * (point.y - a.y) / (b.y - a.y) + a.x) inside = !inside
  }
  return inside
}

export function finalizeVectorContours(raw: VectorPoint[][], settings: VectorizationSettings): VectorContour[] {
  const contours = raw
    .map(points => simplifyClosedContour(points, settings.simplifyToleranceMm))
    .filter(points => points.length >= 3 && Math.abs(signedArea(points)) > Math.max(1e-9, settings.speckAreaMm2))
    .map(points => ({ points, closed: true, fill: null, stroke: '#111827', fillRule: 'evenodd' as const }))
  const depth = new Map<VectorContour, number>()
  contours.forEach(contour => depth.set(contour, contours.filter(other => other !== contour && pointInPolygon(contour.points[0], other.points)).length))
  return contours.sort((a, b) => (depth.get(b)! - depth.get(a)!) || Math.abs(signedArea(a.points)) - Math.abs(signedArea(b.points)))
}

export async function vectorizeRaster(object: RasterDesignObject, settings: VectorizationSettings): Promise<VectorizationResult> {
  const maxPixels = DETAIL_PIXELS[settings.detail]
  const image = await prepareRasterForVectorization(object, maxPixels)
  const raw = await traceInWorker(image, object, settings)
  const contours = finalizeVectorContours(raw, settings)
  const pointCount = contours.reduce((total, contour) => total + contour.points.length, 0)
  if (!contours.length) throw new Error('Nenhum contorno foi encontrado. Ajuste o limiar ou ative Inverter.')
  if (contours.length > MAX_CONTOURS || pointCount > MAX_POINTS) throw new Error('O resultado excede 5.000 contornos ou 250.000 pontos. Reduza o detalhe ou aumente a simplificação.')
  const sourcePixels = Math.max(1, Math.round(object.pixelWidth * object.crop.width)) * Math.max(1, Math.round(object.pixelHeight * object.crop.height))
  const warnings = sourcePixels > maxPixels ? [`Imagem reduzida para o nível de detalhe ${settings.detail === 'fast' ? 'rápido' : settings.detail === 'high' ? 'alto' : 'normal'}.`] : []
  return { contours, sourceWidthMm: object.widthMm, sourceHeightMm: object.heightMm, stats: { contourCount: contours.length, pointCount }, warnings }
}

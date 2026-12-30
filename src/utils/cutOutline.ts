import type { CutOutlineResult, CutOutlineSettings, RasterDesignObject, VectorContour, VectorPoint } from '@/types'
import { prepareRasterForCutOutline } from '@/utils/rasterProcessor'
import { invoke } from '@tauri-apps/api/tauri'

export interface CutOutlineBitmap {
  width: number
  height: number
  data: Uint8ClampedArray
}

export type CustomCutShape = 'rectangle' | 'square' | 'ellipse' | 'circle' | 'triangle'

export interface CustomCutBounds {
  x: number
  y: number
  widthMm: number
  heightMm: number
}

export const MIN_CUSTOM_CUT_SIZE_MM = 0.001

interface Rgb { r: number; g: number; b: number }
interface Edge { startX: number; startY: number; endX: number; endY: number; direction: number; used: boolean }

const MAX_SOURCE_PIXELS = 1_000_000
const MAX_OUTLINE_PIXELS = 4_000_000
const MAX_BOUNDARY_EDGES = 1_000_000
const MAX_CONTOURS = 5_000
const MAX_POINTS = 250_000
const MIN_COMPONENT_AREA_MM2 = .01

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)] ?? 255
}

function percentile(values: number[], ratio: number): number {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * ratio)))] ?? 0
}

function colorDistance(first: Rgb, second: Rgb): number {
  return Math.hypot(first.r - second.r, first.g - second.g, first.b - second.b)
}

function estimateBackground(image: CutOutlineBitmap): { color: Rgb; cutoff: number } {
  const border = Math.max(1, Math.floor(Math.min(image.width, image.height) * .03))
  const samples: Rgb[] = []
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      if (x >= border && y >= border && x < image.width - border && y < image.height - border) continue
      const index = (y * image.width + x) * 4
      if (image.data[index + 3] <= 2) continue
      samples.push({ r: image.data[index], g: image.data[index + 1], b: image.data[index + 2] })
    }
  }
  if (!samples.length) return { color: { r: 255, g: 255, b: 255 }, cutoff: 18 }
  const brightest = [...samples]
    .sort((a, b) => (b.r + b.g + b.b) - (a.r + a.g + a.b))
    .slice(0, Math.max(1, Math.ceil(samples.length / 4)))
  const color = { r: median(brightest.map(sample => sample.r)), g: median(brightest.map(sample => sample.g)), b: median(brightest.map(sample => sample.b)) }
  const noise = percentile(brightest.map(sample => colorDistance(sample, color)), .95)
  return { color, cutoff: Math.max(16, noise * 2 + 4) }
}

export function createCutOutlineMask(image: CutOutlineBitmap, detectionSensitivity = 50): Uint8Array {
  if (!Number.isFinite(detectionSensitivity) || detectionSensitivity < 0 || detectionSensitivity > 100) throw new Error('A sensibilidade deve ficar entre 0 e 100.')
  const { color, cutoff } = estimateBackground(image)
  const threshold = Math.max(4, cutoff * (1.5 - detectionSensitivity / 100))
  const mask = new Uint8Array(image.width * image.height)
  for (let index = 0; index < mask.length; index++) {
    const pixel = index * 4
    if (image.data[pixel + 3] <= 2) continue
    if (colorDistance({ r: image.data[pixel], g: image.data[pixel + 1], b: image.data[pixel + 2] }, color) >= threshold) mask[index] = 1
  }
  return mask
}

export function fillMaskHoles(mask: Uint8Array, width: number, height: number): Uint8Array {
  const filled = mask.slice()
  const reachable = new Uint8Array(mask.length)
  const queue = new Int32Array(mask.length)
  let head = 0
  let tail = 0
  const visit = (index: number) => {
    if (filled[index] || reachable[index]) return
    reachable[index] = 1
    queue[tail++] = index
  }
  for (let x = 0; x < width; x++) {
    visit(x)
    visit((height - 1) * width + x)
  }
  for (let y = 1; y < height - 1; y++) {
    visit(y * width)
    visit(y * width + width - 1)
  }
  while (head < tail) {
    const index = queue[head++]
    const x = index % width
    const y = Math.floor(index / width)
    if (x > 0) visit(index - 1)
    if (x < width - 1) visit(index + 1)
    if (y > 0) visit(index - width)
    if (y < height - 1) visit(index + width)
  }
  for (let index = 0; index < filled.length; index++) if (!filled[index] && !reachable[index]) filled[index] = 1
  return filled
}

function removeSmallComponents(mask: Uint8Array, width: number, height: number, mmPerPixelX: number, mmPerPixelY: number): Uint8Array {
  const minimumPixels = Math.max(1, Math.ceil(MIN_COMPONENT_AREA_MM2 / (mmPerPixelX * mmPerPixelY)))
  const result = mask.slice()
  const visited = new Uint8Array(mask.length)
  const queue = new Int32Array(mask.length)
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || visited[start]) continue
    let head = 0
    let tail = 0
    visited[start] = 1
    queue[tail++] = start
    while (head < tail) {
      const index = queue[head++]
      const x = index % width
      const y = Math.floor(index / width)
      for (let offsetY = -1; offsetY <= 1; offsetY++) for (let offsetX = -1; offsetX <= 1; offsetX++) {
        if (!offsetX && !offsetY) continue
        const nextX = x + offsetX
        const nextY = y + offsetY
        if (nextX < 0 || nextY < 0 || nextX >= width || nextY >= height) continue
        const next = nextY * width + nextX
        if (!mask[next] || visited[next]) continue
        visited[next] = 1
        queue[tail++] = next
      }
    }
    if (tail < minimumPixels) for (let index = 0; index < tail; index++) result[queue[index]] = 0
  }
  return result
}

function transform1d(values: Float64Array, count: number, stepSquared: number): Float64Array {
  const sites: number[] = []
  for (let index = 0; index < count; index++) if (Number.isFinite(values[index])) sites.push(index)
  const result = new Float64Array(count)
  if (!sites.length) {
    result.fill(Infinity)
    return result
  }
  const parabola = new Int32Array(sites.length)
  const intersections = new Float64Array(sites.length + 1)
  let last = 0
  parabola[0] = sites[0]
  intersections[0] = -Infinity
  intersections[1] = Infinity
  for (let index = 1; index < sites.length; index++) {
    const next = sites[index]
    let crossing = 0
    do {
      const previous = parabola[last]
      crossing = (values[next] + stepSquared * next * next - values[previous] - stepSquared * previous * previous)
        / (2 * stepSquared * (next - previous))
      if (crossing <= intersections[last]) last--
    } while (last >= 0 && crossing <= intersections[last])
    last++
    parabola[last] = next
    intersections[last] = crossing
    intersections[last + 1] = Infinity
  }
  let current = 0
  for (let index = 0; index < count; index++) {
    while (intersections[current + 1] < index) current++
    const site = parabola[current]
    result[index] = values[site] + stepSquared * (index - site) * (index - site)
  }
  return result
}

function distanceSquaredTo(mask: Uint8Array, width: number, height: number, mmPerPixelX: number, mmPerPixelY: number, target: 0 | 1): Float64Array {
  const firstPass = new Float64Array(mask.length)
  const column = new Float64Array(height)
  for (let x = 0; x < width; x++) {
    for (let y = 0; y < height; y++) column[y] = mask[y * width + x] === target ? 0 : Infinity
    const transformed = transform1d(column, height, mmPerPixelY * mmPerPixelY)
    for (let y = 0; y < height; y++) firstPass[y * width + x] = transformed[y]
  }
  const result = new Float64Array(mask.length)
  const row = new Float64Array(width)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) row[x] = firstPass[y * width + x]
    const transformed = transform1d(row, width, mmPerPixelX * mmPerPixelX)
    for (let x = 0; x < width; x++) result[y * width + x] = transformed[x]
  }
  return result
}

function dilateMask(mask: Uint8Array, width: number, height: number, mmPerPixelX: number, mmPerPixelY: number, spacingMm: number): Uint8Array {
  if (spacingMm <= 0) return mask
  const distances = distanceSquaredTo(mask, width, height, mmPerPixelX, mmPerPixelY, 1)
  const result = new Uint8Array(mask.length)
  const limit = spacingMm * spacingMm + 1e-9
  for (let index = 0; index < result.length; index++) if (distances[index] <= limit) result[index] = 1
  return result
}

function erodeMask(mask: Uint8Array, width: number, height: number, mmPerPixelX: number, mmPerPixelY: number, spacingMm: number): Uint8Array {
  if (spacingMm <= 0) return mask
  const distances = distanceSquaredTo(mask, width, height, mmPerPixelX, mmPerPixelY, 0)
  const result = new Uint8Array(mask.length)
  const limit = spacingMm * spacingMm - 1e-9
  for (let index = 0; index < result.length; index++) if (mask[index] && distances[index] > limit) result[index] = 1
  return result
}

function closeMask(mask: Uint8Array, width: number, height: number, mmPerPixelX: number, mmPerPixelY: number, spacingMm: number): Uint8Array {
  if (spacingMm <= 0) return mask
  const paddingX = Math.max(2, Math.ceil(spacingMm / mmPerPixelX) + 2)
  const paddingY = Math.max(2, Math.ceil(spacingMm / mmPerPixelY) + 2)
  const paddedWidth = width + paddingX * 2
  const paddedHeight = height + paddingY * 2
  if (paddedWidth * paddedHeight > MAX_OUTLINE_PIXELS) return mask
  const padded = new Uint8Array(paddedWidth * paddedHeight)
  for (let y = 0; y < height; y++) padded.set(mask.subarray(y * width, (y + 1) * width), (y + paddingY) * paddedWidth + paddingX)
  const closed = erodeMask(dilateMask(padded, paddedWidth, paddedHeight, mmPerPixelX, mmPerPixelY, spacingMm), paddedWidth, paddedHeight, mmPerPixelX, mmPerPixelY, spacingMm)
  const result = new Uint8Array(mask.length)
  for (let y = 0; y < height; y++) result.set(closed.subarray((y + paddingY) * paddedWidth + paddingX, (y + paddingY) * paddedWidth + paddingX + width), y * width)
  return result
}

function maskBounds(mask: Uint8Array, width: number, height: number) {
  let minX = width, minY = height, maxX = 0, maxY = 0
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (!mask[y * width + x]) continue
    minX = Math.min(minX, x)
    minY = Math.min(minY, y)
    maxX = Math.max(maxX, x + 1)
    maxY = Math.max(maxY, y + 1)
  }
  if (minX === width) throw new Error('Nenhum pixel do desenho foi encontrado. Aumente a sensibilidade se a arte for muito clara.')
  return { minX, minY, maxX, maxY }
}

function distanceToLine(point: VectorPoint, start: VectorPoint, end: VectorPoint): number {
  const dx = end.x - start.x
  const dy = end.y - start.y
  if (Math.abs(dx) + Math.abs(dy) < 1e-9) return Math.hypot(point.x - start.x, point.y - start.y)
  return Math.abs(dy * point.x - dx * point.y + end.x * start.y - end.y * start.x) / Math.hypot(dx, dy)
}

function simplifyOpen(points: VectorPoint[], tolerance: number): VectorPoint[] {
  if (points.length <= 2) return points
  let farthest = 0
  let distance = 0
  for (let index = 1; index < points.length - 1; index++) {
    const next = distanceToLine(points[index], points[0], points[points.length - 1])
    if (next > distance) { distance = next; farthest = index }
  }
  if (distance <= tolerance) return [points[0], points[points.length - 1]]
  return [...simplifyOpen(points.slice(0, farthest + 1), tolerance).slice(0, -1), ...simplifyOpen(points.slice(farthest), tolerance)]
}

function simplifyClosed(points: VectorPoint[], tolerance: number): VectorPoint[] {
  if (points.length <= 4 || tolerance <= 0) return points
  let split = 1
  let farthest = 0
  for (let index = 1; index < points.length; index++) {
    const distance = Math.hypot(points[index].x - points[0].x, points[index].y - points[0].y)
    if (distance > farthest) { farthest = distance; split = index }
  }
  const first = simplifyOpen(points.slice(0, split + 1), tolerance)
  const second = simplifyOpen([...points.slice(split), points[0]], tolerance)
  const result = [...first.slice(0, -1), ...second.slice(0, -1)]
  return result.length >= 3 ? result : points
}

function signedArea(points: VectorPoint[]): number {
  return points.reduce((sum, point, index) => {
    const next = points[(index + 1) % points.length]
    return sum + point.x * next.y - next.x * point.y
  }, 0) / 2
}

function traceExternalContours(mask: Uint8Array, width: number, height: number, mmPerPixelX: number, mmPerPixelY: number, offsetX: number, offsetY: number): VectorContour[] {
  const vertexWidth = width + 1
  const edges: Edge[] = []
  const outgoing = new Map<number, number[]>()
  const addEdge = (startX: number, startY: number, endX: number, endY: number, direction: number) => {
    if (edges.length >= MAX_BOUNDARY_EDGES) throw new Error('O contorno possui detalhes demais. Reduza a sensibilidade.')
    const index = edges.length
    edges.push({ startX, startY, endX, endY, direction, used: false })
    const key = startY * vertexWidth + startX
    const list = outgoing.get(key) ?? []
    list.push(index)
    outgoing.set(key, list)
  }
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (!mask[y * width + x]) continue
    if (y === 0 || !mask[(y - 1) * width + x]) addEdge(x, y, x + 1, y, 0)
    if (x === width - 1 || !mask[y * width + x + 1]) addEdge(x + 1, y, x + 1, y + 1, 1)
    if (y === height - 1 || !mask[(y + 1) * width + x]) addEdge(x + 1, y + 1, x, y + 1, 2)
    if (x === 0 || !mask[y * width + x - 1]) addEdge(x, y + 1, x, y, 3)
  }
  const contours: VectorContour[] = []
  const chooseNext = (vertex: number, direction: number) => {
    const candidates = outgoing.get(vertex)?.filter(index => !edges[index].used) ?? []
    for (const nextDirection of [(direction + 1) % 4, direction, (direction + 3) % 4, (direction + 2) % 4]) {
      const next = candidates.find(index => edges[index].direction === nextDirection)
      if (next !== undefined) return next
    }
    return undefined
  }
  for (let startIndex = 0; startIndex < edges.length; startIndex++) {
    if (edges[startIndex].used) continue
    const start = edges[startIndex]
    const startVertex = start.startY * vertexWidth + start.startX
    const points: VectorPoint[] = [{ x: start.startX * mmPerPixelX + offsetX, y: start.startY * mmPerPixelY + offsetY }]
    let index = startIndex
    let closed = false
    while (true) {
      const edge = edges[index]
      edge.used = true
      const endVertex = edge.endY * vertexWidth + edge.endX
      points.push({ x: edge.endX * mmPerPixelX + offsetX, y: edge.endY * mmPerPixelY + offsetY })
      if (endVertex === startVertex) { closed = true; break }
      const next = chooseNext(endVertex, edge.direction)
      if (next === undefined) break
      index = next
    }
    if (!closed) continue
    points.pop()
    const simplified = simplifyClosed(points, Math.max(.025, Math.min(.15, Math.min(mmPerPixelX, mmPerPixelY) * 1.5)))
    if (simplified.length >= 3 && Math.abs(signedArea(simplified)) > 1e-5) contours.push({ points: simplified, closed: true, fill: null, stroke: '#dc2626', fillRule: 'nonzero' })
  }
  return contours
}

function normalizeContours(contours: VectorContour[]): CutOutlineResult {
  const points = contours.flatMap(contour => contour.points)
  if (!points.length) throw new Error('Não foi possível criar o contorno de corte.')
  const minX = Math.min(...points.map(point => point.x))
  const minY = Math.min(...points.map(point => point.y))
  const maxX = Math.max(...points.map(point => point.x))
  const maxY = Math.max(...points.map(point => point.y))
  const widthMm = maxX - minX
  const heightMm = maxY - minY
  if (widthMm <= 0 || heightMm <= 0) throw new Error('O contorno de corte não possui área válida.')
  if (contours.length > MAX_CONTOURS || points.length > MAX_POINTS) throw new Error('O contorno excede o limite de detalhes. Reduza a sensibilidade.')
  return {
    contours: contours.map(contour => ({ ...contour, points: contour.points.map(point => ({ x: point.x - minX, y: point.y - minY })) })),
    widthMm,
    heightMm,
    centerXmm: (minX + maxX) / 2,
    centerYmm: (minY + maxY) / 2,
  }
}

function closedCutContour(points: VectorPoint[]): VectorContour {
  return { points, closed: true, fill: null, stroke: '#dc2626', fillRule: 'nonzero' }
}

function rectangleContour(left: number, top: number, right: number, bottom: number): VectorContour {
  return closedCutContour([
    { x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom },
  ])
}

function ellipseContour(centerX: number, centerY: number, radiusX: number, radiusY: number): VectorContour {
  const radius = Math.max(radiusX, radiusY)
  const segments = Math.min(720, Math.max(32, 4 * Math.ceil((2 * Math.PI * radius / .5) / 4)))
  return closedCutContour(Array.from({ length: segments }, (_, index) => {
    const angle = index * Math.PI * 2 / segments
    return { x: centerX + Math.cos(angle) * radiusX, y: centerY + Math.sin(angle) * radiusY }
  }))
}

export function hasEqualCutDimensions(shape: CustomCutShape): boolean {
  return shape === 'square' || shape === 'circle'
}

export function customCutBoundsFromDrag(shape: CustomCutShape, start: VectorPoint, end: VectorPoint): CustomCutBounds {
  const dx = end.x - start.x
  const dy = end.y - start.y
  // Match the precision of the generated G-code for pointer-sized dimensions.
  let widthMm = Math.round(Math.abs(dx) * 1000) / 1000
  let heightMm = Math.round(Math.abs(dy) * 1000) / 1000
  if (hasEqualCutDimensions(shape)) widthMm = heightMm = Math.max(widthMm, heightMm)
  return { x: dx < 0 ? start.x - widthMm : start.x, y: dy < 0 ? start.y - heightMm : start.y, widthMm, heightMm }
}

export function isValidCustomCutBounds(shape: CustomCutShape, bounds: CustomCutBounds): boolean {
  const { x, y, widthMm, heightMm } = bounds
  return [x, y, x + widthMm, y + heightMm].every(Number.isFinite)
    && widthMm >= MIN_CUSTOM_CUT_SIZE_MM && heightMm >= MIN_CUSTOM_CUT_SIZE_MM
    && (!hasEqualCutDimensions(shape) || widthMm === heightMm)
}

export function generateCustomCutOutline(shape: CustomCutShape, bounds: CustomCutBounds): CutOutlineResult | null {
  if (!isValidCustomCutBounds(shape, bounds)) return null
  const { x, y, widthMm, heightMm } = bounds
  const halfWidth = widthMm / 2
  const halfHeight = heightMm / 2
  let contour: VectorContour
  switch (shape) {
    case 'ellipse':
    case 'circle':
      contour = ellipseContour(halfWidth, halfHeight, halfWidth, halfHeight)
      break
    case 'triangle':
      contour = closedCutContour([{ x: halfWidth, y: 0 }, { x: widthMm, y: heightMm }, { x: 0, y: heightMm }])
      break
    case 'rectangle':
    case 'square':
      contour = rectangleContour(0, 0, widthMm, heightMm)
      break
  }
  return { contours: [contour], widthMm, heightMm, centerXmm: x + halfWidth, centerYmm: y + halfHeight }
}

function circleContour(mask: Uint8Array, width: number, height: number, mmPerPixelX: number, mmPerPixelY: number, spacingMm: number): VectorContour[] {
  const bounds = maskBounds(mask, width, height)
  const centerX = (bounds.minX + bounds.maxX) * mmPerPixelX / 2
  const centerY = (bounds.minY + bounds.maxY) * mmPerPixelY / 2
  let radius = 0
  for (let y = bounds.minY; y < bounds.maxY; y++) for (let x = bounds.minX; x < bounds.maxX; x++) {
    if (!mask[y * width + x]) continue
    for (const point of [
      { x: x * mmPerPixelX, y: y * mmPerPixelY }, { x: (x + 1) * mmPerPixelX, y: y * mmPerPixelY },
      { x: (x + 1) * mmPerPixelX, y: (y + 1) * mmPerPixelY }, { x: x * mmPerPixelX, y: (y + 1) * mmPerPixelY },
    ]) radius = Math.max(radius, Math.hypot(point.x - centerX, point.y - centerY))
  }
  radius += spacingMm
  return [ellipseContour(centerX, centerY, radius, radius)]
}

function squareContour(mask: Uint8Array, width: number, height: number, mmPerPixelX: number, mmPerPixelY: number, spacingMm: number): VectorContour[] {
  const bounds = maskBounds(mask, width, height)
  const minX = bounds.minX * mmPerPixelX
  const minY = bounds.minY * mmPerPixelY
  const maxX = bounds.maxX * mmPerPixelX
  const maxY = bounds.maxY * mmPerPixelY
  const centerX = (minX + maxX) / 2
  const centerY = (minY + maxY) / 2
  const half = (Math.max(maxX - minX, maxY - minY) + spacingMm * 2) / 2
  return [rectangleContour(centerX - half, centerY - half, centerX + half, centerY + half)]
}

function cleanMask(mask: Uint8Array, width: number, height: number, mmPerPixelX: number, mmPerPixelY: number, spacingMm: number): Uint8Array {
  const filtered = removeSmallComponents(mask, width, height, mmPerPixelX, mmPerPixelY)
  const closingMm = Math.max(.1, Math.min(.25, spacingMm * .25 || .15))
  return fillMaskHoles(closeMask(filtered, width, height, mmPerPixelX, mmPerPixelY, closingMm), width, height)
}

export function generateCutOutline(image: CutOutlineBitmap, widthMm: number, heightMm: number, settings: CutOutlineSettings): CutOutlineResult {
  if (!Number.isFinite(settings.spacingMm) || settings.spacingMm < 0) throw new Error('O espaçamento deve ser um número maior ou igual a zero.')
  if (!Number.isFinite(settings.detectionSensitivity) || settings.detectionSensitivity < 0 || settings.detectionSensitivity > 100) throw new Error('A sensibilidade deve ficar entre 0 e 100.')
  if (!Number.isFinite(widthMm) || !Number.isFinite(heightMm) || widthMm <= 0 || heightMm <= 0) throw new Error('As dimensões da imagem são inválidas.')
  if (!image.width || !image.height || image.data.length < image.width * image.height * 4) throw new Error('Os pixels da imagem são inválidos.')
  const mmPerPixelX = widthMm / image.width
  const mmPerPixelY = heightMm / image.height
  const mask = cleanMask(createCutOutlineMask(image, settings.detectionSensitivity), image.width, image.height, mmPerPixelX, mmPerPixelY, settings.spacingMm)
  maskBounds(mask, image.width, image.height)
  if (settings.kind === 'circle') return normalizeContours(circleContour(mask, image.width, image.height, mmPerPixelX, mmPerPixelY, settings.spacingMm))
  if (settings.kind === 'square') return normalizeContours(squareContour(mask, image.width, image.height, mmPerPixelX, mmPerPixelY, settings.spacingMm))
  const paddingX = Math.max(2, Math.ceil(settings.spacingMm / mmPerPixelX) + 2)
  const paddingY = Math.max(2, Math.ceil(settings.spacingMm / mmPerPixelY) + 2)
  const paddedWidth = image.width + paddingX * 2
  const paddedHeight = image.height + paddingY * 2
  if (paddedWidth * paddedHeight > MAX_OUTLINE_PIXELS) throw new Error('O espaçamento gera uma área grande demais para o contorno.')
  const padded = new Uint8Array(paddedWidth * paddedHeight)
  for (let y = 0; y < image.height; y++) padded.set(mask.subarray(y * image.width, (y + 1) * image.width), (y + paddingY) * paddedWidth + paddingX)
  const exterior = fillMaskHoles(dilateMask(padded, paddedWidth, paddedHeight, mmPerPixelX, mmPerPixelY, settings.spacingMm), paddedWidth, paddedHeight)
  return normalizeContours(traceExternalContours(exterior, paddedWidth, paddedHeight, mmPerPixelX, mmPerPixelY, -paddingX * mmPerPixelX, -paddingY * mmPerPixelY))
}

let worker: Worker | null = null
let requestCounter = 0
const pending = new Map<number, { resolve: (result: CutOutlineResult) => void; reject: (error: Error) => void }>()

function getWorker() {
  if (worker) return worker
  worker = new Worker(new URL('./cutOutline.worker.ts', import.meta.url), { type: 'module' })
  worker.onmessage = (event: MessageEvent<{ id: number; result?: CutOutlineResult; error?: string }>) => {
    const request = pending.get(event.data.id)
    if (!request) return
    pending.delete(event.data.id)
    if (event.data.error) request.reject(new Error(event.data.error))
    else if (event.data.result) request.resolve(event.data.result)
    else request.reject(new Error('O processamento do contorno não retornou um resultado.'))
  }
  worker.onerror = event => {
    const error = new Error(event.message || 'Falha no processamento do contorno.')
    pending.forEach(request => request.reject(error))
    pending.clear()
    worker?.terminate()
    worker = null
  }
  return worker
}

export async function buildCutOutline(source: RasterDesignObject, settings: CutOutlineSettings, preparedImage?: CutOutlineBitmap): Promise<CutOutlineResult> {
  if (!Number.isFinite(settings.spacingMm) || settings.spacingMm < 0 || settings.spacingMm > 1000) throw new Error('Informe um espaçamento entre 0 e 1000 mm.')
  if (settings.kind === 'contour' && settings.smoothingMm !== undefined && (!Number.isFinite(settings.smoothingMm) || settings.smoothingMm < 0 || settings.smoothingMm > 10)) throw new Error('Informe uma suavização entre 0 e 10 mm.')
  const image = preparedImage ?? await prepareRasterForCutOutline(source, MAX_SOURCE_PIXELS)
  const pixels = new Uint8ClampedArray(image.data)
  let warning: string | undefined
  if (settings.kind === 'contour') {
    try {
      return await invoke<CutOutlineResult>('create_cut_outline_v2', {
        width: image.width,
        height: image.height,
        pixels: Array.from(pixels),
        widthMm: source.widthMm,
        heightMm: source.heightMm,
        detectionSensitivity: settings.detectionSensitivity,
        spacingMm: settings.spacingMm,
        smoothingMm: settings.smoothingMm ?? Math.max(0.02, Math.min(0.15, Math.min(source.widthMm / image.width, source.heightMm / image.height))),
      })
    } catch (reason) {
      if (reason && typeof reason === 'object' && 'code' in reason && (reason.code === 'empty_mask' || reason.code === 'invalid_input')) {
        throw new Error('message' in reason ? String(reason.message) : 'Não foi possível detectar uma silhueta válida.')
      }
      console.warn('Corte destacado: processamento nativo indisponível.', reason)
      warning = 'Modo de compatibilidade: o cálculo Rust falhou ou não está disponível. Este contorno usa o algoritmo antigo, com margem aproximada. Use a versão desktop atualizada para o corte preciso.'
    }
  }
  const id = ++requestCounter
  const activeWorker = getWorker()
  const task = new Promise<CutOutlineResult>((resolve, reject) => {
    pending.set(id, { resolve, reject })
    try {
      activeWorker.postMessage({ id, width: image.width, height: image.height, pixels: pixels.buffer, widthMm: source.widthMm, heightMm: source.heightMm, settings }, [pixels.buffer])
    } catch (reason) {
      pending.delete(id)
      reject(reason)
    }
  })
  const result = await task
  return warning ? { ...result, warning } : result
}

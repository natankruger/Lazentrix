import { util } from 'fabric'
import type { VectorContour, VectorPoint } from '@/types'

export type Matrix2D = [number, number, number, number, number, number]
export const IDENTITY_MATRIX: Matrix2D = [1, 0, 0, 1, 0, 0]

export function multiplyMatrix(a: Matrix2D, b: Matrix2D): Matrix2D {
  return [
    a[0] * b[0] + a[2] * b[1],
    a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3],
    a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4],
    a[1] * b[4] + a[3] * b[5] + a[5],
  ]
}

export function applyMatrix(point: VectorPoint, matrix: Matrix2D): VectorPoint {
  return { x: matrix[0] * point.x + matrix[2] * point.y + matrix[4], y: matrix[1] * point.x + matrix[3] * point.y + matrix[5] }
}

function rotateMatrix(degrees: number, cx = 0, cy = 0): Matrix2D {
  const radians = degrees * Math.PI / 180
  const cos = Math.cos(radians)
  const sin = Math.sin(radians)
  return multiplyMatrix([1, 0, 0, 1, cx, cy], multiplyMatrix([cos, sin, -sin, cos, 0, 0], [1, 0, 0, 1, -cx, -cy]))
}

export function parseTransform(value: string | null | undefined): Matrix2D {
  if (!value) return IDENTITY_MATRIX
  let result: Matrix2D = IDENTITY_MATRIX
  const regex = /([a-zA-Z]+)\s*\(([^)]*)\)/g
  let match: RegExpExecArray | null
  while ((match = regex.exec(value))) {
    const values = match[2].trim().split(/[\s,]+/).map(Number).filter(Number.isFinite)
    let next: Matrix2D = IDENTITY_MATRIX
    switch (match[1].toLowerCase()) {
      case 'matrix':
        if (values.length >= 6) next = values.slice(0, 6) as Matrix2D
        break
      case 'translate':
        next = [1, 0, 0, 1, values[0] ?? 0, values[1] ?? 0]
        break
      case 'scale':
        next = [values[0] ?? 1, 0, 0, values[1] ?? values[0] ?? 1, 0, 0]
        break
      case 'rotate':
        next = rotateMatrix(values[0] ?? 0, values[1] ?? 0, values[2] ?? 0)
        break
      case 'skewx':
        next = [1, 0, Math.tan((values[0] ?? 0) * Math.PI / 180), 1, 0, 0]
        break
      case 'skewy':
        next = [1, Math.tan((values[0] ?? 0) * Math.PI / 180), 0, 1, 0, 0]
        break
    }
    result = multiplyMatrix(result, next)
  }
  return result
}

function pointLineDistance(point: VectorPoint, a: VectorPoint, b: VectorPoint): number {
  const dx = b.x - a.x
  const dy = b.y - a.y
  if (Math.abs(dx) + Math.abs(dy) < 1e-12) return Math.hypot(point.x - a.x, point.y - a.y)
  return Math.abs(dy * point.x - dx * point.y + b.x * a.y - b.y * a.x) / Math.hypot(dx, dy)
}

function flattenCubic(p0: VectorPoint, p1: VectorPoint, p2: VectorPoint, p3: VectorPoint, tolerance: number, output: VectorPoint[], depth = 0) {
  if (depth >= 14 || Math.max(pointLineDistance(p1, p0, p3), pointLineDistance(p2, p0, p3)) <= tolerance) {
    output.push(p3)
    return
  }
  const p01 = { x: (p0.x + p1.x) / 2, y: (p0.y + p1.y) / 2 }
  const p12 = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 }
  const p23 = { x: (p2.x + p3.x) / 2, y: (p2.y + p3.y) / 2 }
  const p012 = { x: (p01.x + p12.x) / 2, y: (p01.y + p12.y) / 2 }
  const p123 = { x: (p12.x + p23.x) / 2, y: (p12.y + p23.y) / 2 }
  const mid = { x: (p012.x + p123.x) / 2, y: (p012.y + p123.y) / 2 }
  flattenCubic(p0, p01, p012, mid, tolerance, output, depth + 1)
  flattenCubic(mid, p123, p23, p3, tolerance, output, depth + 1)
}

function flattenQuadratic(p0: VectorPoint, p1: VectorPoint, p2: VectorPoint, tolerance: number, output: VectorPoint[], depth = 0) {
  if (depth >= 14 || pointLineDistance(p1, p0, p2) <= tolerance) {
    output.push(p2)
    return
  }
  const p01 = { x: (p0.x + p1.x) / 2, y: (p0.y + p1.y) / 2 }
  const p12 = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 }
  const mid = { x: (p01.x + p12.x) / 2, y: (p01.y + p12.y) / 2 }
  flattenQuadratic(p0, p01, mid, tolerance, output, depth + 1)
  flattenQuadratic(mid, p12, p2, tolerance, output, depth + 1)
}

export function flattenPathData(
  pathData: string,
  matrix: Matrix2D = IDENTITY_MATRIX,
  toleranceMm = 0.05,
  style: Pick<VectorContour, 'fill' | 'stroke' | 'fillRule'> = { fill: null, stroke: '#000000', fillRule: 'nonzero' }
): VectorContour[] {
  const commands = util.makePathSimpler(util.parsePath(pathData)) as unknown as any[][]
  const contours: VectorContour[] = []
  let current: VectorContour | null = null
  let point: VectorPoint = { x: 0, y: 0 }
  let start: VectorPoint = { x: 0, y: 0 }
  const pushCurrent = () => {
    if (current && current.points.length > 1) contours.push(current)
    current = null
  }
  for (const command of commands) {
    const code = String(command[0]).toUpperCase()
    if (code === 'M') {
      pushCurrent()
      point = applyMatrix({ x: Number(command[1]), y: Number(command[2]) }, matrix)
      start = point
      current = { points: [point], closed: false, ...style }
    } else if (code === 'L' && current) {
      point = applyMatrix({ x: Number(command[1]), y: Number(command[2]) }, matrix)
      current.points.push(point)
    } else if (code === 'C' && current) {
      const p1 = applyMatrix({ x: Number(command[1]), y: Number(command[2]) }, matrix)
      const p2 = applyMatrix({ x: Number(command[3]), y: Number(command[4]) }, matrix)
      const p3 = applyMatrix({ x: Number(command[5]), y: Number(command[6]) }, matrix)
      flattenCubic(point, p1, p2, p3, toleranceMm, current.points)
      point = p3
    } else if (code === 'Q' && current) {
      const p1 = applyMatrix({ x: Number(command[1]), y: Number(command[2]) }, matrix)
      const p2 = applyMatrix({ x: Number(command[3]), y: Number(command[4]) }, matrix)
      flattenQuadratic(point, p1, p2, toleranceMm, current.points)
      point = p2
    } else if (code === 'Z' && current) {
      current.closed = true
      if (Math.hypot(point.x - start.x, point.y - start.y) > 1e-6) current.points.push(start)
      point = start
    }
  }
  pushCurrent()
  return contours
}

function numberAttr(element: Element, name: string, fallback = 0): number {
  const value = Number.parseFloat(element.getAttribute(name) ?? '')
  return Number.isFinite(value) ? value : fallback
}

function elementPath(element: Element): string | null {
  const tag = element.tagName.toLowerCase()
  if (tag === 'path') return element.getAttribute('d')
  if (tag === 'line') return `M ${numberAttr(element, 'x1')} ${numberAttr(element, 'y1')} L ${numberAttr(element, 'x2')} ${numberAttr(element, 'y2')}`
  if (tag === 'rect') {
    const x = numberAttr(element, 'x'), y = numberAttr(element, 'y'), w = numberAttr(element, 'width'), h = numberAttr(element, 'height')
    return w > 0 && h > 0 ? `M ${x} ${y} L ${x + w} ${y} L ${x + w} ${y + h} L ${x} ${y + h} Z` : null
  }
  if (tag === 'circle' || tag === 'ellipse') {
    const cx = numberAttr(element, 'cx'), cy = numberAttr(element, 'cy')
    const rx = tag === 'circle' ? numberAttr(element, 'r') : numberAttr(element, 'rx')
    const ry = tag === 'circle' ? rx : numberAttr(element, 'ry')
    return rx > 0 && ry > 0 ? `M ${cx - rx} ${cy} A ${rx} ${ry} 0 1 0 ${cx + rx} ${cy} A ${rx} ${ry} 0 1 0 ${cx - rx} ${cy} Z` : null
  }
  if (tag === 'polyline' || tag === 'polygon') {
    const values = (element.getAttribute('points') ?? '').trim().split(/[\s,]+/).map(Number).filter(Number.isFinite)
    if (values.length < 4) return null
    let path = `M ${values[0]} ${values[1]}`
    for (let index = 2; index + 1 < values.length; index += 2) path += ` L ${values[index]} ${values[index + 1]}`
    return tag === 'polygon' ? `${path} Z` : path
  }
  return null
}

function styleValue(element: Element, name: string): string | null {
  const direct = element.getAttribute(name)
  if (direct) return direct === 'none' ? null : direct
  const declaration = (element.getAttribute('style') ?? '').split(';').map(value => value.trim()).find(value => value.startsWith(`${name}:`))
  if (declaration) {
    const value = declaration.slice(declaration.indexOf(':') + 1).trim()
    return value === 'none' ? null : value
  }
  return null
}

export interface ParsedSvgElement {
  name: string
  groupPath: string[]
  contours: VectorContour[]
  color: string
}

export interface ParsedSvgDocument {
  elements: ParsedSvgElement[]
  widthMm: number
  heightMm: number
  sizeEstimated: boolean
  warnings: string[]
}

function lengthToMm(value: string | null): number | null {
  if (!value) return null
  const match = value.trim().match(/^([+-]?[\d.]+)\s*(mm|cm|in|pt|pc|px)?$/i)
  if (!match) return null
  const number = Number(match[1])
  const unit = (match[2] ?? 'px').toLowerCase()
  const factors: Record<string, number> = { mm: 1, cm: 10, in: 25.4, pt: 25.4 / 72, pc: 25.4 / 6, px: 25.4 / 96 }
  return number * factors[unit]
}

export function parseSvgDocument(svgText: string): ParsedSvgDocument {
  if (svgText.length > 20_000_000) throw new Error('SVG excede o limite de 20 MB.')
  const document = new DOMParser().parseFromString(svgText, 'image/svg+xml')
  if (document.querySelector('parsererror')) throw new Error('SVG inválido.')
  const svg = document.documentElement
  if (svg.tagName.toLowerCase() !== 'svg') throw new Error('O arquivo não contém uma raiz SVG.')

  const forbidden = svg.querySelectorAll('script, foreignObject, iframe, object, embed')
  forbidden.forEach(element => element.remove())
  for (const element of Array.from(svg.querySelectorAll('*'))) {
    for (const attribute of Array.from(element.attributes)) {
      const value = attribute.value.trim()
      if (/^on/i.test(attribute.name) || /(?:javascript:|https?:|file:)/i.test(value)) element.removeAttribute(attribute.name)
      if ((attribute.name === 'href' || attribute.name.endsWith(':href')) && !value.startsWith('#') && !value.startsWith('data:image/')) element.removeAttribute(attribute.name)
    }
  }

  const viewBoxValues = (svg.getAttribute('viewBox') ?? '').trim().split(/[\s,]+/).map(Number)
  const widthAttr = lengthToMm(svg.getAttribute('width'))
  const heightAttr = lengthToMm(svg.getAttribute('height'))
  const viewBox = viewBoxValues.length === 4 && viewBoxValues.every(Number.isFinite)
    ? { x: viewBoxValues[0], y: viewBoxValues[1], width: Math.abs(viewBoxValues[2]), height: Math.abs(viewBoxValues[3]) }
    : { x: 0, y: 0, width: Math.max(1, numberAttr(svg, 'width', 100)), height: Math.max(1, numberAttr(svg, 'height', 100)) }
  const sizeEstimated = widthAttr === null || heightAttr === null
  const widthMm = widthAttr ?? viewBox.width * 25.4 / 96
  const heightMm = heightAttr ?? viewBox.height * 25.4 / 96
  const rootMatrix: Matrix2D = [widthMm / viewBox.width, 0, 0, heightMm / viewBox.height, -viewBox.x * widthMm / viewBox.width, -viewBox.y * heightMm / viewBox.height]
  const elements: ParsedSvgElement[] = []
  const warnings: string[] = []
  let elementCount = 0

  const walk = (node: Element, parentMatrix: Matrix2D, groups: string[]) => {
    if (++elementCount > 10_000) throw new Error('SVG excede o limite de 10.000 elementos.')
    const matrix = multiplyMatrix(parentMatrix, parseTransform(node.getAttribute('transform')))
    const tag = node.tagName.toLowerCase()
    const isGroup = tag === 'g'
    const nextGroups = isGroup ? [...groups, node.getAttribute('id') || node.getAttribute('aria-label') || `Grupo ${groups.length + 1}`] : groups
    const path = elementPath(node)
    if (path) {
      const fill = styleValue(node, 'fill') ?? (['line', 'polyline'].includes(tag) ? null : '#000000')
      const stroke = styleValue(node, 'stroke')
      const fillRule = (styleValue(node, 'fill-rule') === 'evenodd' ? 'evenodd' : 'nonzero') as 'evenodd' | 'nonzero'
      const contours = flattenPathData(path, matrix, 0.05, { fill, stroke, fillRule })
      if (contours.length) elements.push({
        name: node.getAttribute('id') || node.getAttribute('aria-label') || `${tag} ${elements.length + 1}`,
        groupPath: nextGroups,
        contours,
        color: stroke ?? fill ?? '#111827',
      })
    } else if (tag === 'text' || tag === 'image' || tag === 'use') {
      warnings.push(`Elemento SVG “${tag}” ignorado; converta-o em caminhos antes de importar.`)
    }
    for (const child of Array.from(node.children)) walk(child, matrix, nextGroups)
  }
  for (const child of Array.from(svg.children)) walk(child, rootMatrix, [])
  if (!elements.length) throw new Error('Nenhum caminho vetorial compatível foi encontrado no SVG.')
  return { elements, widthMm, heightMm, sizeEstimated, warnings: [...new Set(warnings)] }
}

export function contourBounds(contours: VectorContour[]) {
  const points = contours.flatMap(contour => contour.points)
  if (!points.length) return { minX: 0, minY: 0, maxX: 1, maxY: 1, width: 1, height: 1 }
  const minX = Math.min(...points.map(point => point.x)), minY = Math.min(...points.map(point => point.y))
  const maxX = Math.max(...points.map(point => point.x)), maxY = Math.max(...points.map(point => point.y))
  return { minX, minY, maxX, maxY, width: Math.max(0.001, maxX - minX), height: Math.max(0.001, maxY - minY) }
}

export function normalizeContours(contours: VectorContour[]) {
  const bounds = contourBounds(contours)
  return {
    bounds,
    contours: contours.map(contour => ({ ...contour, points: contour.points.map(point => ({ x: point.x - bounds.minX, y: point.y - bounds.minY })) })),
  }
}

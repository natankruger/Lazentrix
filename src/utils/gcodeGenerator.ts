import type {
  GcodeMultiLayerOptions, GcodeOptions, GcodeRasterObject,
  GcodeVectorObject, LayerSettings, MachineSettings, VectorContour,
} from '@/types'
import { toCanvasCoords, toMachineCoords } from '@/stores/appStore'
import { isLaserMode, LASER_MODES } from '@/utils/laserMode'
import { filledIntervalsAt, groupFillContours } from '@/utils/vectorFill'
import {
  objectCanvasPoints,
  transformLocalPoint,
} from '@/utils/designGeometry'

export { getObjectCanvasCorners } from '@/utils/designGeometry'

export interface Point2D { x: number; y: number }
export interface GcodeStats {
  lineCount: number
  estimatedTimeMin: number
  moveCount: number
  minX: number
  minY: number
  maxX: number
  maxY: number
  widthMm: number
  heightMm: number
}

const MAX_GCODE_LINES = 1_000_000
const SCAN_EPSILON = 0.001

function requireFinite(value: number, label: string): void {
  if (!Number.isFinite(value)) throw new Error(`${label} deve ser um número válido.`)
}

function assertLineBudget(lines: string[]): void {
  if (lines.length > MAX_GCODE_LINES) throw new Error(`O G-code excedeu o limite de segurança de ${MAX_GCODE_LINES.toLocaleString('pt-BR')} linhas.`)
}

function comment(value: string): string { return value.replace(/[;\r\n]/g, ' ').trim() }
function pctToS(percent: number, maxS: number): number { return Math.round(Math.max(0, Math.min(100, percent)) * maxS / 100) }

function localToCanvas(object: GcodeRasterObject | GcodeVectorObject, localX: number, localY: number): Point2D {
  return transformLocalPoint(object, { x: localX, y: localY })
}

function canvasToMachine(point: Point2D, machine: MachineSettings): Point2D {
  return toMachineCoords(point.x, point.y, machine, machine.originAlignment)
}

function pixelPower(data: Uint8ClampedArray, index: number, layer: LayerSettings, machine: MachineSettings): number {
  const alpha = data[index + 3] / 255
  if (alpha <= 0.01) return 0
  let brightness = 1 - alpha * (1 - data[index] / 255)
  if (machine.invertImage) brightness = 1 - brightness
  if (brightness >= 0.95) return 0
  const minS = pctToS(layer.laserMode === 'dynamic' ? layer.minPowerPct : 0, machine.maxS)
  const maxS = pctToS(layer.maxPowerPct, machine.maxS)
  return Math.max(0, Math.min(maxS, Math.round(minS + (1 - brightness) * (maxS - minS))))
}

function activeBounds(values: number[]): { first: number; last: number } | null {
  let first = 0, last = values.length - 1
  while (first < values.length && values[first] === 0) first++
  while (last >= 0 && values[last] === 0) last--
  return first <= last ? { first, last } : null
}

function appendRasterAxis(lines: string[], object: GcodeRasterObject, layer: LayerSettings, machine: MachineSettings, vertical: boolean): void {
  const w = object.image.width, h = object.image.height
  const density = Math.max(0.5, Math.min(20, layer.linesPerMm || 1 / layer.lineSpacing))
  const scanPixels = vertical ? w : h, runPixels = vertical ? h : w
  const scanMm = vertical ? object.widthMm : object.heightMm, runMm = vertical ? object.heightMm : object.widthMm
  const scanStep = Math.max(1, Math.round(scanPixels / Math.max(1, scanMm * density)))
  let scanIndex = 0
  for (let scan = 0; scan < scanPixels; scan += scanStep, scanIndex++) {
    const powers = Array.from({ length: runPixels }, (_, run) => {
      const col = vertical ? scan : run, row = vertical ? run : scan
      return pixelPower(object.image.data, (row * w + col) * 4, layer, machine)
    })
    const bounds = activeBounds(powers)
    if (!bounds) continue
    const forward = !machine.bidirectional || scanIndex % 2 === 0
    const scanLocal = Math.min(scanMm, (scan + 0.5) * scanMm / scanPixels)
    const boundary = forward ? bounds.first : bounds.last + 1
    const runLocal = boundary * runMm / runPixels
    const start = canvasToMachine(localToCanvas(object, vertical ? scanLocal : runLocal, vertical ? runLocal : scanLocal), machine)
    lines.push(`G0 X${start.x.toFixed(3)} Y${start.y.toFixed(3)} S0`)
    if (forward) {
      for (let run = bounds.first; run <= bounds.last;) {
        const power = powers[run]
        let end = run + 1
        while (end <= bounds.last && powers[end] === power) end++
        const local = end * runMm / runPixels
        const p = canvasToMachine(localToCanvas(object, vertical ? scanLocal : local, vertical ? local : scanLocal), machine)
        lines.push(`G1 X${p.x.toFixed(3)} Y${p.y.toFixed(3)} S${power}`)
        run = end
      }
    } else {
      for (let run = bounds.last; run >= bounds.first;) {
        const power = powers[run]
        let end = run - 1
        while (end >= bounds.first && powers[end] === power) end--
        const local = (end + 1) * runMm / runPixels
        const p = canvasToMachine(localToCanvas(object, vertical ? scanLocal : local, vertical ? local : scanLocal), machine)
        lines.push(`G1 X${p.x.toFixed(3)} Y${p.y.toFixed(3)} S${power}`)
        run = end
      }
    }
    lines.push('S0')
    assertLineBudget(lines)
  }
}

function vectorCanvasContours(object: GcodeVectorObject): VectorContour[] {
  return object.contours.filter(c => c.points.length > 1).map(c => ({ ...c, points: c.points.map(p => localToCanvas(object, p.x, p.y)) }))
}

function appendLineVector(lines: string[], object: GcodeVectorObject, layer: LayerSettings, machine: MachineSettings): void {
  const power = pctToS(layer.maxPowerPct, machine.maxS)
  for (const contour of vectorCanvasContours(object)) {
    const points = contour.closed ? [...contour.points, contour.points[0]] : contour.points
    const start = canvasToMachine(points[0], machine)
    lines.push(`G0 X${start.x.toFixed(3)} Y${start.y.toFixed(3)} S0`)
    for (const point of points.slice(1)) {
      const target = canvasToMachine(point, machine)
      lines.push(`G1 X${target.x.toFixed(3)} Y${target.y.toFixed(3)} S${power}`)
    }
    lines.push('S0')
    assertLineBudget(lines)
  }
}

function appendHatchAxis(lines: string[], contours: VectorContour[], layer: LayerSettings, machine: MachineSettings, vertical: boolean): void {
  const groups = groupFillContours(contours)
  const all = groups.flatMap(group => group.contours.flatMap(contour => contour.points))
  if (!all.length) return
  const values = all.map(p => vertical ? p.x : p.y)
  const min = Math.min(...values), max = Math.max(...values)
  const spacing = Math.max(0.05, layer.lineSpacing || 1 / Math.max(0.5, layer.linesPerMm))
  const power = pctToS(layer.maxPowerPct, machine.maxS)
  let scan = 0
  for (let axis = min + spacing / 2; axis <= max + SCAN_EPSILON; axis += spacing, scan++) {
    const segments = filledIntervalsAt(groups, axis, vertical)
    if (scan % 2) segments.reverse()
    for (const [low, high] of segments) {
      const first = scan % 2 ? high : low, second = scan % 2 ? low : high
      const startCanvas = vertical ? { x: axis, y: first } : { x: first, y: axis }
      const endCanvas = vertical ? { x: axis, y: second } : { x: second, y: axis }
      const start = canvasToMachine(startCanvas, machine), end = canvasToMachine(endCanvas, machine)
      lines.push(`G0 X${start.x.toFixed(3)} Y${start.y.toFixed(3)} S0`)
      lines.push(`G1 X${end.x.toFixed(3)} Y${end.y.toFixed(3)} S${power}`)
      lines.push('S0')
    }
    assertLineBudget(lines)
  }
}

function appendFillVector(lines: string[], object: GcodeVectorObject, layer: LayerSettings, machine: MachineSettings): void {
  const contours = vectorCanvasContours(object)
  if (layer.scanDirection === 'vertical') appendHatchAxis(lines, contours, layer, machine, true)
  else if (layer.scanDirection === 'crosshatch') {
    appendHatchAxis(lines, contours, layer, machine, false)
    appendHatchAxis(lines, contours, layer, machine, true)
  } else appendHatchAxis(lines, contours, layer, machine, false)
}

function validate(options: GcodeMultiLayerOptions): void {
  const { machine } = options
  for (const [value, label] of [[machine.widthMm, 'Largura da mesa'], [machine.heightMm, 'Altura da mesa'], [machine.travelSpeed, 'Velocidade de deslocamento'], [machine.maxS, 'S máximo']] as Array<[number, string]>) requireFinite(value, label)
  if (machine.widthMm <= 0 || machine.heightMm <= 0) throw new Error('As dimensões da mesa devem ser positivas.')
  if (machine.travelSpeed < 1 || machine.travelSpeed > 10000) throw new Error('A velocidade de deslocamento deve estar entre 1 e 10000 mm/min.')
  if (!Number.isInteger(machine.maxS) || machine.maxS < 1 || machine.maxS > 100000) throw new Error('S máximo deve ser um inteiro entre 1 e 100000.')
  for (const { layer, objects } of options.layers) {
    if (!layer.output) continue
    if (!isLaserMode(layer.laserMode)) throw new Error(`${layer.name}: disparo do laser inválido.`)
    if (layer.feedRate < 1 || layer.feedRate > 10000) throw new Error(`${layer.name}: velocidade inválida.`)
    if (layer.maxPowerPct < 0 || layer.maxPowerPct > 100) throw new Error(`${layer.name}: a potência deve estar entre 0% e 100%.`)
    if (layer.laserMode === 'dynamic' && (layer.minPowerPct < 0 || layer.minPowerPct > 100 || layer.minPowerPct > layer.maxPowerPct)) throw new Error(`${layer.name}: a potência dinâmica deve respeitar 0% ≤ mínima ≤ máxima ≤ 100%.`)
    if (!Number.isInteger(layer.passes) || layer.passes < 1 || layer.passes > 100) throw new Error(`${layer.name}: passes deve ser um inteiro entre 1 e 100.`)
    if (layer.lineSpacing <= 0) throw new Error(`${layer.name}: intervalo deve ser positivo.`)
    for (const object of objects) {
      if ((layer.mode === 'image') !== (object.kind === 'raster')) throw new Error(`${layer.name}: o tipo do objeto não é compatível com o modo da camada.`)
      const points = objectCanvasPoints(object)
      if (!points.length) throw new Error(`${layer.name}: objeto vazio.`)
      if (points.some(point => !Number.isFinite(point.x) || !Number.isFinite(point.y))) throw new Error(`${layer.name}: objeto contém coordenadas inválidas.`)
    }
  }
}

export function validateGcodeInWorkArea(gcode: string, machine: MachineSettings): void {
  let x = 0, y = 0, absolute = true
  for (const [index, raw] of gcode.split('\n').entries()) {
    const line = raw.split(';')[0].trim().toUpperCase()
    if (!line) continue
    if (/\bG90\b/.test(line)) absolute = true
    if (/\bG91\b/.test(line)) absolute = false
    const xMatch = line.match(/X([-+]?\d*\.?\d+)/)
    const yMatch = line.match(/Y([-+]?\d*\.?\d+)/)
    if (/\bG92\b/.test(line)) {
      if (xMatch) x = Number(xMatch[1])
      if (yMatch) y = Number(yMatch[1])
      continue
    }
    if (!/\bG0(?:\s|$)|\bG1(?:\s|$)/.test(line) || (!xMatch && !yMatch)) continue
    x = xMatch ? (absolute ? Number(xMatch[1]) : x + Number(xMatch[1])) : x
    y = yMatch ? (absolute ? Number(yMatch[1]) : y + Number(yMatch[1])) : y
    const point = toCanvasCoords(x, y, machine, machine.originAlignment)
    if (point.x < 0 || point.x > machine.widthMm || point.y < 0 || point.y > machine.heightMm) {
      throw new Error(`O G-code sai da mesa na linha ${index + 1}: X${x.toFixed(3)} Y${y.toFixed(3)}.`)
    }
  }
}

export function generateMultiLayerGcode(options: GcodeMultiLayerOptions): string {
  validate(options)
  const { machine } = options
  const lines = ['; Lazentrix - trabalho compilado', `; Gerado: ${new Date().toISOString()}`,
    `; Mesa: ${machine.widthMm} x ${machine.heightMm} mm | S máximo: ${machine.maxS}`,
    'G21', 'G90', 'M5 S0', `G0 F${machine.travelSpeed}`, 'G0 X0 Y0']
  for (const { layer, objects } of options.layers) {
    if (!layer.output || !objects.length) continue
    const laser = LASER_MODES[layer.laserMode]
    const power = layer.laserMode === 'dynamic'
      ? `${layer.minPowerPct}% a ${layer.maxPowerPct}% = S${pctToS(layer.minPowerPct, machine.maxS)} a S${pctToS(layer.maxPowerPct, machine.maxS)}`
      : `${layer.maxPowerPct}% = S${pctToS(layer.maxPowerPct, machine.maxS)}`
    lines.push(`; Camada: ${comment(layer.name)} | ${layer.mode} | ${laser.label} | ${power}`)
    lines.push(`${laser.command} S0`, `G1 F${layer.feedRate}`)
    for (let pass = 0; pass < layer.passes; pass++) {
      lines.push(`; Passe ${pass + 1}/${layer.passes}`)
      for (const object of objects) {
        if (object.kind === 'raster') {
          if (layer.scanDirection === 'vertical') appendRasterAxis(lines, object, layer, machine, true)
          else if (layer.scanDirection === 'crosshatch') {
            appendRasterAxis(lines, object, layer, machine, false)
            appendRasterAxis(lines, object, layer, machine, true)
          } else appendRasterAxis(lines, object, layer, machine, false)
        } else if (layer.mode === 'fill') appendFillVector(lines, object, layer, machine)
        else appendLineVector(lines, object, layer, machine)
      }
    }
    lines.push('M5 S0')
  }
  lines.push('M5 S0', `G0 F${machine.travelSpeed}`, 'G0 X0 Y0', 'M2')
  assertLineBudget(lines)
  const gcode = lines.join('\n')
  validateGcodeInWorkArea(gcode, machine)
  return gcode
}

function legacyRaster(options: GcodeOptions): string {
  const layer: LayerSettings = {
    id: 'legacy', color: '#111827', name: 'Raster', mode: 'image', feedRate: options.settings.feedRate,
    laserMode: options.settings.laserMode,
    minPowerPct: options.settings.minPower / 10, maxPowerPct: options.settings.maxPower / 10,
    passes: options.settings.passCount, lineSpacing: options.settings.lineSpacing,
    linesPerMm: 1 / options.settings.lineSpacing, dpi: options.settings.dpi, dither: false,
    conversionTool: 'scanline', ditherAlgorithm: 'floyd-steinberg', scanDirection: 'horizontal', output: true, visible: true,
  }
  const machine: MachineSettings = {
    widthMm: Math.max(options.offsetX + options.widthMm, options.widthMm), heightMm: Math.max(options.offsetY + options.heightMm, options.heightMm),
    originAlignment: 'esquerda', port: '', baud: 115200, travelSpeed: options.settings.travelSpeed,
    laserMode: options.settings.laserMode, maxS: 1000, bidirectional: options.bidirectional, invertImage: options.invertImage,
  }
  return generateMultiLayerGcode({ layers: [{ layer, objects: [{ kind: 'raster', image: options.image, widthMm: options.widthMm, heightMm: options.heightMm, x: options.offsetX, y: options.offsetY, rotation: 0 }] }], machine })
}

export function generateRasterGcode(options: GcodeOptions): string { return legacyRaster(options) }
export function generateRasterGcodeOptimized(options: GcodeOptions): string { return legacyRaster(options) }

export function generateFrameGcode(points: Point2D[], travelSpeed: number): string {
  if (points.length < 3 || points.some(p => !Number.isFinite(p.x) || !Number.isFinite(p.y))) throw new Error('O enquadramento requer ao menos três pontos válidos.')
  if (!Number.isFinite(travelSpeed) || travelSpeed < 1 || travelSpeed > 10000) throw new Error('Velocidade de enquadramento inválida.')
  const first = points[0]
  return ['; Enquadramento - laser desligado', 'G21', 'G90', 'M5 S0', `G0 F${travelSpeed}`,
    `G0 X${first.x.toFixed(3)} Y${first.y.toFixed(3)}`, `G1 F${travelSpeed}`,
    ...points.slice(1).map(p => `G1 X${p.x.toFixed(3)} Y${p.y.toFixed(3)} S0`),
    `G1 X${first.x.toFixed(3)} Y${first.y.toFixed(3)} S0`, 'G0 X0 Y0', 'M2'].join('\n')
}

export function analyzeGcode(gcode: string): GcodeStats {
  const sourceLines = gcode.split('\n')
  let moveCount = 0, minX = 0, minY = 0, maxX = 0, maxY = 0, totalTimeMin = 0, x = 0, y = 0
  let absolute = true, motion: 'G0' | 'G1' = 'G0', rapidFeed = 3000, engravingFeed = 1500
  for (const raw of sourceLines) {
    const line = raw.split(';')[0].trim().toUpperCase()
    if (!line) continue
    if (/\bG90\b/.test(line)) absolute = true
    if (/\bG91\b/.test(line)) absolute = false
    if (/^G0(?:\s|$)/.test(line)) motion = 'G0'
    if (/^G1(?:\s|$)/.test(line)) motion = 'G1'
    const feedMatch = line.match(/F([\d.]+)/)
    if (feedMatch) motion === 'G0' ? rapidFeed = Number(feedMatch[1]) : engravingFeed = Number(feedMatch[1])
    const xm = line.match(/X(-?[\d.]+)/), ym = line.match(/Y(-?[\d.]+)/)
    if (!xm && !ym) continue
    const nx = xm ? (absolute ? Number(xm[1]) : x + Number(xm[1])) : x
    const ny = ym ? (absolute ? Number(ym[1]) : y + Number(ym[1])) : y
    const feed = motion === 'G0' ? rapidFeed : engravingFeed
    if (feed > 0) totalTimeMin += Math.hypot(nx - x, ny - y) / feed
    x = nx; y = ny
    minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y)
    moveCount++
  }
  return { lineCount: sourceLines.length, estimatedTimeMin: totalTimeMin, moveCount, minX, minY, maxX, maxY, widthMm: maxX - minX, heightMm: maxY - minY }
}

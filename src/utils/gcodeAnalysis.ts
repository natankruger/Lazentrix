import type { ControllerProfile, GcodeStats, GrblMotionSettings } from '@/types'

interface GrblTiming {
  motion: GrblMotionSettings
  startPosition: { x: number; y: number }
  serial?: ControllerProfile['serialTiming']
}

export interface GcodeEstimate {
  minutes: number
  source: 'grbl' | 'theoretical'
}

type SpindleMode = 3 | 4 | 5

interface GcodeWords {
  absolute?: boolean
  rapid?: boolean
  x?: number
  y?: number
  feed?: number
  power?: number
  spindle?: SpindleMode
  endProgram?: boolean
}

interface PlannedMove {
  length: number
  directionX: number
  directionY: number
  acceleration: number
  maxSpeedSquared: number
  entrySpeedSquared: number
}

const WORD = /([FGMSXY])([+-]?(?:\d+(?:\.\d*)?|\.\d+))/g

function readWords(command: string): GcodeWords {
  const words: GcodeWords = {}
  const line = command.replace(/\([^)]*\)/g, '').toUpperCase()
  for (const [, letter, numberText] of line.matchAll(WORD)) {
    const value = Number(numberText)
    if (!Number.isFinite(value)) continue
    switch (letter) {
      case 'G':
        if (value === 0 || value === 1) words.rapid = value === 0
        if (value === 90 || value === 91) words.absolute = value === 90
        break
      case 'M':
        if (value === 3 || value === 4 || value === 5) words.spindle = value
        if (value === 2) words.endProgram = true
        break
      case 'F': words.feed = value; break
      case 'S': words.power = value; break
      case 'X': words.x = value; break
      case 'Y': words.y = value; break
    }
  }
  return words
}

function nextCoordinate(current: number, target: number | undefined, absolute: boolean): number {
  if (target === undefined) return current
  return absolute ? target : current + target
}

function axisLimit(xLimit: number, yLimit: number, x: number, y: number): number {
  // A stationary axis has no effect on the limit.
  return Math.min(xLimit / Math.abs(x), yLimit / Math.abs(y))
}

function junctionSpeedSquared(previous: PlannedMove, next: PlannedMove, motion: GrblMotionSettings): number {
  const dot = previous.directionX * next.directionX + previous.directionY * next.directionY
  const limit = Math.min(previous.maxSpeedSquared, next.maxSpeedSquared)
  if (dot <= -0.999999) return 0
  if (dot >= 0.999999) return limit

  const changeX = next.directionX - previous.directionX
  const changeY = next.directionY - previous.directionY
  const changeLength = Math.hypot(changeX, changeY)
  const acceleration = axisLimit(motion.accelerationX, motion.accelerationY, changeX / changeLength, changeY / changeLength)
  const sinHalfAngle = Math.sqrt((1 + dot) / 2)
  return Math.min(limit, acceleration * motion.junctionDeviationMm * sinHalfAngle / (1 - sinHalfAngle))
}

function appendMove(moves: PlannedMove[], dx: number, dy: number, feed: number | undefined, motion: GrblMotionSettings) {
  const length = Math.hypot(dx, dy)
  if (!length) return
  const directionX = dx / length, directionY = dy / length
  const rapidRate = axisLimit(motion.maxRateX, motion.maxRateY, directionX, directionY)
  const maxSpeed = (feed === undefined ? rapidRate : Math.min(feed, rapidRate)) / 60
  if (maxSpeed <= 0) return

  const move: PlannedMove = {
    length, directionX, directionY,
    acceleration: axisLimit(motion.accelerationX, motion.accelerationY, directionX, directionY),
    maxSpeedSquared: maxSpeed ** 2,
    entrySpeedSquared: 0,
  }
  const previous = moves[moves.length - 1]
  if (previous) move.entrySpeedSquared = junctionSpeedSquared(previous, move, motion)
  moves.push(move)
}

function movementSeconds(moves: PlannedMove[]): number {
  // Work backwards from a stop, then cap each exit speed by what the move can reach.
  let exitSpeedSquared = 0
  for (let i = moves.length - 1; i >= 0; i--) {
    const move = moves[i]
    move.entrySpeedSquared = Math.min(move.entrySpeedSquared, exitSpeedSquared + 2 * move.acceleration * move.length)
    exitSpeedSquared = move.entrySpeedSquared
  }

  let seconds = 0
  for (let i = 0; i < moves.length; i++) {
    const { length, acceleration, entrySpeedSquared, maxSpeedSquared } = moves[i]
    const next = moves[i + 1]
    const exitSpeedSquared = next ? Math.min(next.entrySpeedSquared, entrySpeedSquared + 2 * acceleration * length) : 0
    if (next) next.entrySpeedSquared = exitSpeedSquared

    const peakSpeedSquared = Math.min(maxSpeedSquared, acceleration * length + (entrySpeedSquared + exitSpeedSquared) / 2)
    const peakSpeed = Math.sqrt(peakSpeedSquared)
    const rampDistance = (2 * peakSpeedSquared - entrySpeedSquared - exitSpeedSquared) / (2 * acceleration)
    const rampSeconds = (2 * peakSpeed - Math.sqrt(entrySpeedSquared) - Math.sqrt(exitSpeedSquared)) / acceleration
    seconds += rampSeconds + Math.max(0, length - rampDistance) / peakSpeed
  }
  return seconds
}

// Analyzes the linear XY programs emitted by the Lazentrix compiler.
export function analyzeGcode(gcode: string, timing?: GrblTiming): GcodeStats {
  const sourceLines = gcode.split('\n')
  let x = 0, y = 0, minX = 0, minY = 0, maxX = 0, maxY = 0, moveCount = 0
  let machineX = timing?.startPosition.x ?? 0, machineY = timing?.startPosition.y ?? 0
  let absolute = true, rapid = true, power = 0
  let spindle: SpindleMode = 5
  let nominalRapid = 3000, nominalLinear = 1500, modalFeed = 1500, theoreticalMinutes = 0
  let elapsedSeconds = 0, serialSeconds = 0
  const moves: PlannedMove[] = []
  const serial = timing?.serial
  const secondsPerByte = serial && serial.baud > 0 ? 10 / serial.baud : 0

  function finishBatch() {
    // Sending the next line can overlap with movement until a planner synchronization.
    elapsedSeconds += Math.max(movementSeconds(moves), serialSeconds)
    moves.length = 0
    serialSeconds = 0
  }

  for (const raw of sourceLines) {
    const command = raw.split(';', 1)[0].trim()
    if (!command) continue
    const words = readWords(command)
    const wasRapid = rapid
    rapid = words.rapid ?? rapid
    absolute = words.absolute ?? absolute
    if (words.feed !== undefined) {
      modalFeed = words.feed
      if (rapid) nominalRapid = modalFeed
      else nominalLinear = modalFeed
    }

    const hasPosition = words.x !== undefined || words.y !== undefined
    if (timing) {
      const nextSpindle: SpindleMode = words.spindle ?? spindle
      const nextPower = words.power ?? power
      const laserMode = timing.motion.laserModeEnabled
      const powerSync = spindle !== 5 && nextPower !== power && (!laserMode || !hasPosition)
      const constantModeSync = laserMode && spindle === 3 && rapid !== wasRapid && !hasPosition
      if (words.endProgram || nextSpindle !== spindle || powerSync || constantModeSync) finishBatch()
      spindle = nextSpindle
      power = nextPower
      // Compiled commands are ASCII, with one LF to send and an ok\r\n acknowledgement.
      if (serial) serialSeconds += (command.length + 5) * secondsPerByte + serial.overheadSeconds

      if (hasPosition) {
        const nx = nextCoordinate(machineX, words.x, absolute)
        const ny = nextCoordinate(machineY, words.y, absolute)
        appendMove(moves, nx - machineX, ny - machineY, rapid ? undefined : modalFeed, timing.motion)
        machineX = nx
        machineY = ny
      }
    }

    if (!hasPosition) continue
    const nx = nextCoordinate(x, words.x, absolute)
    const ny = nextCoordinate(y, words.y, absolute)
    const feed = rapid ? nominalRapid : nominalLinear
    if (!timing && feed > 0) theoreticalMinutes += Math.hypot(nx - x, ny - y) / feed
    x = nx
    y = ny
    minX = Math.min(minX, x)
    minY = Math.min(minY, y)
    maxX = Math.max(maxX, x)
    maxY = Math.max(maxY, y)
    moveCount++
  }

  if (timing) finishBatch()
  return {
    lineCount: sourceLines.length, estimatedTimeMin: timing ? elapsedSeconds / 60 : theoreticalMinutes,
    moveCount, minX, minY, maxX, maxY, widthMm: maxX - minX, heightMm: maxY - minY,
  }
}

export function formatJobTime(minutes: number): string {
  const seconds = Math.round(minutes * 60)
  const hours = Math.floor(seconds / 3600)
  const mins = Math.floor(seconds / 60) % 60
  const secs = seconds % 60
  if (hours) return `${hours} h ${mins} min`
  if (mins) return secs ? `${mins} min ${secs} s` : `${mins} min`
  return `${secs} s`
}

export function formatGcodeEstimate(estimate: GcodeEstimate): string {
  const label = estimate.source === 'grbl' ? 'Tempo estimado após homing' : 'Tempo teórico'
  return `${label} ${formatJobTime(estimate.minutes)}`
}

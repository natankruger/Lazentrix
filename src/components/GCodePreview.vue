<template>
  <div class="gcode-preview" ref="containerRef">
    <!-- ── Header Controls ── -->
    <div class="preview-header">
      <div class="header-left">
        <span class="preview-title" :title="store.activePlate.name">Pré-visualização · {{ store.activePlate.name }}</span>
        <button
          class="prev-btn theme-toggle"
          @click="toggleTheme"
          :title="theme === 'light' ? 'Mudar para Tema Escuro CAD' : 'Mudar para Tema Claro LightBurn'"
        >
          {{ theme === 'light' ? '☀ Claro' : '☾ Escuro' }}
        </button>
      </div>

      <div class="preview-controls">
        <button class="prev-btn" @click="fitToScreen" title="Centralizar e enquadrar percurso na tela">
          ⌖ Enquadrar
        </button>
        <button class="prev-btn" @click="resetView" title="Restaurar zoom e posição original">
          ⌂ Reset
        </button>
        <label class="prev-toggle">
          <input type="checkbox" v-model="showTravel" />
          <span>Deslocamentos (G0)</span>
        </label>
        <button ref="closeButton" class="prev-btn close" aria-label="Fechar pré-visualização" @click="$emit('close')">✕</button>
      </div>
    </div>

    <!-- ── Stats Bar ── -->
    <div class="preview-stats" v-if="stats">
      <span>Linhas: {{ stats.lineCount.toLocaleString() }}</span>
      <span>Movimentos: {{ stats.moveCount.toLocaleString() }}</span>
      <span v-if="store.gcodeEstimate">{{ formatGcodeEstimate(store.gcodeEstimate) }}</span>
      <span>Área: {{ stats.widthMm.toFixed(1) }} × {{ stats.heightMm.toFixed(1) }} mm</span>
      <span v-for="layer in outputLayers" :key="layer.id" class="legend"><i :style="{ background: layer.color }" />{{ layer.name }} · {{ layer.maxPowerPct }}% / S{{ Math.round(layer.maxPowerPct * store.machine.maxS / 100) }}</span>
    </div>

    <!-- ── Main Canvas View Area ── -->
    <div
      class="canvas-wrapper"
      ref="wrapperRef"
      @mousedown="onMouseDown"
      @mousemove="onMouseMove"
      @mouseup="onMouseUp"
      @mouseleave="onMouseUp"
      @wheel.prevent="onWheel"
    >
      <canvas ref="canvasRef"></canvas>

      <div v-if="!gcodeLoaded" class="preview-empty">
        Nenhum percurso disponível. Use Pré-visualizar para compilar o estado atual.
      </div>

      <!-- Quick Zoom Controls Overlay -->
      <div class="zoom-overlay" v-if="gcodeLoaded">
        <button class="zoom-btn" @click="zoomIn" title="Aumentar zoom">+</button>
        <span class="zoom-level">{{ Math.round(scale * 100) }}%</span>
        <button class="zoom-btn" @click="zoomOut" title="Diminuir zoom">−</button>
      </div>
    </div>

    <!-- ── Simulation Player Bar ── -->
    <div class="player-bar" v-if="gcodeLoaded">
      <div class="player-controls">
        <button class="player-btn play" @click="togglePlay">
          {{ isPlaying ? '⏸ Pausar simulação' : '▶ Simular' }}
        </button>

        <button class="player-btn stop" @click="stopSimulation">
          ■ Resetar
        </button>

        <div class="speed-selector">
          <label>Velocidade:</label>
          <button
            v-for="s in [1, 2, 5, 10, 20]"
            :key="s"
            class="speed-btn"
            :class="{ active: playbackSpeed === s }"
            @click="playbackSpeed = s"
          >
            {{ s }}x
          </button>
        </div>
      </div>

      <!-- Slider for path progress -->
      <div class="slider-container">
        <input
          type="range"
          min="0"
          :max="moves.length > 0 ? moves.length - 1 : 0"
          v-model.number="currentMoveIndex"
          @input="onSliderInput"
          class="progress-slider"
        />
      </div>

      <div class="laser-telemetry">
        <span>X: <strong>{{ currentPos.x.toFixed(2) }}</strong> mm</span>
        <span>Y: <strong>{{ currentPos.y.toFixed(2) }}</strong> mm</span>
        <span>Laser: <strong :class="{ active: currentPos.power > 0 }">{{ currentPos.power > 0 ? `${Math.round(currentPos.power / store.machine.maxS * 100)}% / S${currentPos.power}` : 'DESLIGADO' }}</strong></span>
        <span>Simulação: <strong>{{ progressPercent }}%</strong></span>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted, onUnmounted, watch, computed, nextTick } from 'vue'
import { toCanvasCoords, useAppStore } from '@/stores/appStore'
import { formatGcodeEstimate } from '@/utils/gcodeAnalysis'

const store = useAppStore()

const containerRef = ref<HTMLDivElement>()
const wrapperRef   = ref<HTMLDivElement>()
const canvasRef    = ref<HTMLCanvasElement>()
const closeButton  = ref<HTMLButtonElement>()
const previousFocus = document.activeElement as HTMLElement | null
const resizeObserver = new ResizeObserver(handleResize)

const emit = defineEmits<{ close: [] }>()

// ── State ─────────────────────────────────────────────────────────────────────
const gcodeLoaded = ref(false)
const showTravel  = ref(false) // Default to OFF so travel moves do not cover white spaces
const theme       = ref<'light' | 'dark'>('light')
const stats       = computed(() => store.gcodeStats)

interface Move {
  x: number
  y: number
  power: number
  isTravel: boolean
}

const moves = ref<Move[]>([])

function toPreviewPoint(point: Pick<Move, 'x' | 'y'>) {
  return toCanvasCoords(point.x, point.y, store.workArea, store.originAlignment)
}

// ── Viewport Navigation Transform (Pan & Zoom) ───────────────────────────────
const scale = ref(1)
const panX  = ref(40) // offset from left for rulers
const panY  = ref(40) // offset from top for rulers
let isDragging = false
let dragStart  = { x: 0, y: 0 }

// ── Simulation / Player State ─────────────────────────────────────────────────
const isPlaying        = ref(false)
const currentMoveIndex = ref(0)
const playbackSpeed    = ref(5) // default 5x
let animFrameId: number | null = null
let lastAnimTime = 0

const currentPos = computed(() => {
  if (moves.value.length === 0 || currentMoveIndex.value >= moves.value.length) {
    return { x: 0, y: 0, power: 0 }
  }
  return moves.value[currentMoveIndex.value]
})

const progressPercent = computed(() => {
  if (moves.value.length <= 1) return 0
  return Math.round((currentMoveIndex.value / (moves.value.length - 1)) * 100)
})
const outputLayers = computed(() => store.layers.filter(layer => layer.output && store.designObjects.some(object => object.kind !== 'group' && object.layerId === layer.id)))

// ── Lifecycle & Watchers ──────────────────────────────────────────────────────
onMounted(() => {
  closeButton.value?.focus()
  if (wrapperRef.value) resizeObserver.observe(wrapperRef.value)
  if (store.generatedGcode) {
    loadGcode(store.generatedGcode)
  } else {
    nextTick(() => draw())
  }
})

onUnmounted(() => {
  resizeObserver.disconnect()
  if (previousFocus?.isConnected) previousFocus.focus()
  stopAnimationLoop()
})

watch(() => store.generatedGcode, (gcode) => {
  if (gcode) {
    loadGcode(gcode)
  }
})

watch([showTravel, theme, currentMoveIndex], () => {
  draw()
})

watch([() => store.originAlignment, () => store.workArea], () => {
  isOffscreenDirty = true
  draw()
}, { deep: true })

// ── G-code Parsing ────────────────────────────────────────────────────────────
function parseGcode(gcode: string): Move[] {
  const result: Move[] = []
  let cx = 0
  let cy = 0
  let cPower = 0

  const lines = gcode.split('\n')
  for (const rawLine of lines) {
    const line = rawLine.split(';')[0].trim().toUpperCase()
    if (!line) continue

    const xMatch = line.match(/X([\-\d.]+)/)
    const yMatch = line.match(/Y([\-\d.]+)/)
    const sMatch = line.match(/S([\d.]+)/)
    const isG0   = line.startsWith('G0')
    const isG1   = line.startsWith('G1')

    if (sMatch) cPower = parseFloat(sMatch[1])
    if (line.includes('M5') || line.includes('M2')) cPower = 0

    if (isG0 || isG1) {
      const nx = xMatch ? parseFloat(xMatch[1]) : cx
      const ny = yMatch ? parseFloat(yMatch[1]) : cy
      const travel = isG0 || cPower === 0

      if (nx !== cx || ny !== cy) {
        result.push({ x: nx, y: ny, power: cPower, isTravel: travel })
      }
      cx = nx
      cy = ny
    }
  }

  return result
}

function loadGcode(gcode: string) {
  moves.value = parseGcode(gcode)
  gcodeLoaded.value = moves.value.length > 0
  currentMoveIndex.value = moves.value.length > 0 ? moves.value.length - 1 : 0
  stopSimulation()

  nextTick(() => {
    handleResize()
    fitToScreen()
  })
}

// ── Offscreen Cache for Ultra High-Speed Rendering (60 FPS) ───────────────────
let offscreenCanvas: HTMLCanvasElement | null = null
let isOffscreenDirty = true
let cachedTheme = ''
let cachedShowTravel = false

function updateOffscreenCache() {
  if (moves.value.length === 0) return

  if (!offscreenCanvas) {
    offscreenCanvas = document.createElement('canvas')
  }

  const { widthMm, heightMm } = store.workArea
  // 4 pixels per mm resolution for crisp vector lines
  const resScale = 4
  offscreenCanvas.width = Math.ceil(widthMm * resScale)
  offscreenCanvas.height = Math.ceil(heightMm * resScale)

  const ctx = offscreenCanvas.getContext('2d')
  if (!ctx) return

  const isLight = theme.value === 'light'
  const engraveColor = isLight ? '#0f172a' : '#ff7700'

  ctx.clearRect(0, 0, offscreenCanvas.width, offscreenCanvas.height)
  ctx.save()
  ctx.scale(resScale, resScale)

  // 1. Draw Travel moves if enabled
  if (showTravel.value) {
    ctx.strokeStyle = isLight ? 'rgba(74, 112, 156, 0.35)' : 'rgba(34, 68, 136, 0.45)'
    ctx.lineWidth = 0.15
    ctx.setLineDash([0.5, 0.5])
    ctx.beginPath()

    let px = 0
    let py = heightMm
    let isDrawing = false

    for (let i = 0; i < moves.value.length; i++) {
      const m = moves.value[i]
      const previewPoint = toPreviewPoint(m)
      const mx = previewPoint.x
      const my = previewPoint.y

      if (m.isTravel) {
        if (!isDrawing) {
          ctx.moveTo(px, py)
          isDrawing = true
        }
        ctx.lineTo(mx, my)
      } else {
        isDrawing = false
      }
      px = mx
      py = my
    }
    ctx.stroke()
    ctx.setLineDash([])
  }

  // 2. Draw Engraving moves (G1 - Laser ON) - Batched Polyline Path
  ctx.strokeStyle = engraveColor
  ctx.lineWidth = 0.12 // 0.12mm sharp vector line
  ctx.beginPath()

  let px = 0
  let py = heightMm
  let isDrawing = false

  for (let i = 0; i < moves.value.length; i++) {
    const m = moves.value[i]
    const previewPoint = toPreviewPoint(m)
    const mx = previewPoint.x
    const my = previewPoint.y

    if (!m.isTravel) {
      if (!isDrawing) {
        ctx.moveTo(px, py)
        isDrawing = true
      }
      ctx.lineTo(mx, my)
    } else {
      isDrawing = false
    }
    px = mx
    py = my
  }
  ctx.stroke()
  ctx.restore()

  isOffscreenDirty = false
  cachedTheme = theme.value
  cachedShowTravel = showTravel.value
}

// ── Canvas Rendering Engine ───────────────────────────────────────────────────
function draw() {
  const canvas = canvasRef.value
  if (!canvas) return
  const ctx = canvas.getContext('2d')
  if (!ctx) return

  const w = canvas.width
  const h = canvas.height

  const isLight = theme.value === 'light'
  const bgColor     = isLight ? '#f8fafc' : '#070c0c'
  const gridSubColor= isLight ? '#e2e8f0' : '#142020'
  const gridMainColor=isLight ? '#cbd5e1' : '#1e3434'
  const rulerBgColor= isLight ? '#e2e8f0' : '#0a1212'
  const rulerTextColor=isLight ? '#475569' : '#5a8888'
  const workAreaBorder=isLight ? '#94a3b8' : '#2a4848'

  // Re-render offscreen cache if parameters changed
  if (isOffscreenDirty || cachedTheme !== theme.value || cachedShowTravel !== showTravel.value) {
    updateOffscreenCache()
  }

  // Clear background
  ctx.fillStyle = bgColor
  ctx.fillRect(0, 0, w, h)

  const { widthMm, heightMm } = store.workArea
  const rulerSize = 30 // Margin in px for rulers

  ctx.save()

  // Clip content area outside rulers
  ctx.beginPath()
  ctx.rect(rulerSize, rulerSize, w - rulerSize, h - rulerSize)
  ctx.clip()

  // Apply Pan & Zoom Transform
  ctx.translate(panX.value, panY.value)
  ctx.scale(scale.value, scale.value)

  // 1. Draw Work Area Background & Grid
  ctx.fillStyle = isLight ? '#ffffff' : '#0b1313'
  ctx.fillRect(0, 0, widthMm, heightMm)

  ctx.strokeStyle = workAreaBorder
  ctx.lineWidth = 1 / scale.value
  ctx.strokeRect(0, 0, widthMm, heightMm)

  const material = store.activePlate.material
  ctx.save()
  ctx.strokeStyle = '#d97706'
  ctx.setLineDash([3, 2])
  ctx.strokeRect(material.x, material.y, material.widthMm, material.heightMm)
  ctx.restore()

  // Grid lines every 10mm and 50mm
  const gridStep = 10
  ctx.lineWidth = 0.5 / scale.value

  for (let x = 0; x <= widthMm; x += gridStep) {
    ctx.strokeStyle = x % 50 === 0 ? gridMainColor : gridSubColor
    ctx.beginPath()
    ctx.moveTo(x, 0)
    ctx.lineTo(x, heightMm)
    ctx.stroke()
  }

  for (let y = 0; y <= heightMm; y += gridStep) {
    ctx.strokeStyle = y % 50 === 0 ? gridMainColor : gridSubColor
    ctx.beginPath()
    ctx.moveTo(0, y)
    ctx.lineTo(widthMm, y)
    ctx.stroke()
  }

  // Origin Marker (0,0) machine
  ctx.fillStyle = '#ef4444'
  ctx.beginPath()
  const origin = toCanvasCoords(0, 0, store.workArea, store.originAlignment)
  ctx.arc(origin.x, origin.y, 4 / scale.value, 0, Math.PI * 2)
  ctx.fill()

  // 2. Draw G-code Paths via Ultra-Fast Offscreen Cache (0.1ms per frame!)
  if (moves.value.length > 0) {
    if (offscreenCanvas) {
      ctx.drawImage(offscreenCanvas, 0, 0, widthMm, heightMm)
    }

    // 3. Draw Simulated Laser Head Indicator
    const limit = Math.min(currentMoveIndex.value, moves.value.length - 1)
    if (limit >= 0 && limit < moves.value.length) {
      const head = moves.value[limit]
      const previewPoint = toPreviewPoint(head)
      const headX = previewPoint.x
      const headY = previewPoint.y

      // Outer laser aura
      ctx.fillStyle = 'rgba(239, 68, 68, 0.25)'
      ctx.beginPath()
      ctx.arc(headX, headY, 8 / scale.value, 0, Math.PI * 2)
      ctx.fill()

      // Laser dot
      ctx.fillStyle = '#ef4444'
      ctx.beginPath()
      ctx.arc(headX, headY, 3 / scale.value, 0, Math.PI * 2)
      ctx.fill()

      // Crosshair
      ctx.strokeStyle = '#ef4444'
      ctx.lineWidth = 1 / scale.value
      ctx.beginPath()
      ctx.moveTo(headX - 6 / scale.value, headY)
    }
  }

  ctx.restore()

  // 4. Draw Rulers on Top and Left overlay
  drawRulers(ctx, w, h, rulerSize, rulerBgColor, rulerTextColor, gridMainColor)
}

function drawRulers(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  rulerSize: number,
  bgColor: string,
  textColor: string,
  lineColor: string
) {
  // Top Ruler Background
  ctx.fillStyle = bgColor
  ctx.fillRect(0, 0, width, rulerSize)

  // Left Ruler Background
  ctx.fillRect(0, 0, rulerSize, height)

  // Corner Box (0,0)
  ctx.fillStyle = bgColor
  ctx.fillRect(0, 0, rulerSize, rulerSize)
  ctx.strokeStyle = lineColor
  ctx.lineWidth = 1
  ctx.strokeRect(0, 0, rulerSize, rulerSize)

  ctx.fillStyle = textColor
  ctx.font = '9px monospace'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText('mm', rulerSize / 2, rulerSize / 2)

  ctx.strokeStyle = lineColor
  ctx.fillStyle = textColor
  ctx.font = '9px monospace'

  const { widthMm, heightMm } = store.workArea

  // Calculate visible range for X ruler
  const startXmm = Math.max(0, Math.floor((-panX.value) / scale.value))
  const endXmm   = Math.min(widthMm, Math.ceil((width - panX.value) / scale.value))

  const stepX = scale.value > 1.5 ? 10 : scale.value > 0.5 ? 20 : 50

  // Draw Top Ruler Ticks & Labels
  for (let x = Math.floor(startXmm / stepX) * stepX; x <= endXmm; x += stepX) {
    const screenX = panX.value + x * scale.value
    if (screenX >= rulerSize && screenX <= width) {
      ctx.beginPath()
      ctx.moveTo(screenX, rulerSize - 8)
      ctx.lineTo(screenX, rulerSize)
      ctx.stroke()
      ctx.fillText(`${x}`, screenX, rulerSize - 14)
    }
  }

  // Draw Left Ruler Ticks & Labels
  const stepY = stepX
  for (let y = 0; y <= heightMm; y += stepY) {
    const screenY = panY.value + (heightMm - y) * scale.value
    if (screenY >= rulerSize && screenY <= height) {
      ctx.beginPath()
      ctx.moveTo(rulerSize - 8, screenY)
      ctx.lineTo(rulerSize, screenY)
      ctx.stroke()
      ctx.save()
      ctx.translate(rulerSize - 14, screenY)
      ctx.rotate(-Math.PI / 2)
      ctx.fillText(`${y}`, 0, 0)
      ctx.restore()
    }
  }

  // Divider lines
  ctx.beginPath()
  ctx.moveTo(rulerSize, 0)
  ctx.lineTo(rulerSize, height)
  ctx.moveTo(0, rulerSize)
  ctx.lineTo(width, rulerSize)
  ctx.stroke()
}

// ── Pan & Zoom Interactions ───────────────────────────────────────────────────
function onMouseDown(e: MouseEvent) {
  if (e.button !== 0) return // left click only
  isDragging = true
  dragStart = { x: e.clientX - panX.value, y: e.clientY - panY.value }
}

function onMouseMove(e: MouseEvent) {
  if (!isDragging) return
  panX.value = e.clientX - dragStart.x
  panY.value = e.clientY - dragStart.y
  draw()
}

function onMouseUp() {
  isDragging = false
}

function onWheel(e: WheelEvent) {
  const zoomFactor = e.deltaY < 0 ? 1.15 : 0.85
  const newScale = Math.max(0.1, Math.min(20, scale.value * zoomFactor))

  const wrapper = wrapperRef.value
  if (!wrapper) return
  const rect = wrapper.getBoundingClientRect()
  const mouseX = e.clientX - rect.left
  const mouseY = e.clientY - rect.top

  // Zoom centered on cursor
  panX.value = mouseX - (mouseX - panX.value) * (newScale / scale.value)
  panY.value = mouseY - (mouseY - panY.value) * (newScale / scale.value)
  scale.value = newScale

  draw()
}

function zoomIn() {
  scale.value = Math.min(20, scale.value * 1.25)
  draw()
}

function zoomOut() {
  scale.value = Math.max(0.1, scale.value / 1.25)
  draw()
}

function fitToScreen() {
  const wrapper = wrapperRef.value
  if (!wrapper) return
  const w = wrapper.clientWidth
  const h = wrapper.clientHeight
  const { widthMm, heightMm } = store.workArea
  const rulerSize = 30

  const availableW = w - rulerSize - 60
  const availableH = h - rulerSize - 60

  const scaleX = availableW / widthMm
  const scaleY = availableH / heightMm
  const fitScale = Math.max(0.1, Math.min(scaleX, scaleY))

  scale.value = fitScale
  panX.value = rulerSize + (availableW - widthMm * fitScale) / 2 + 30
  panY.value = rulerSize + (availableH - heightMm * fitScale) / 2 + 30

  draw()
}

function resetView() {
  scale.value = 1
  panX.value = 50
  panY.value = 50
  draw()
}

function toggleTheme() {
  theme.value = theme.value === 'light' ? 'dark' : 'light'
}

function handleResize() {
  const wrapper = wrapperRef.value
  const canvas  = canvasRef.value
  if (!wrapper || !canvas) return

  canvas.width  = wrapper.clientWidth
  canvas.height = wrapper.clientHeight
  draw()
}

// ── Simulation Player Logic ───────────────────────────────────────────────────
function togglePlay() {
  if (isPlaying.value) {
    stopAnimationLoop()
  } else {
    if (currentMoveIndex.value >= moves.value.length - 1) {
      currentMoveIndex.value = 0
    }
    isPlaying.value = true
    lastAnimTime = performance.now()
    runAnimationLoop()
  }
}

function stopSimulation() {
  stopAnimationLoop()
  currentMoveIndex.value = moves.value.length > 0 ? moves.value.length - 1 : 0
  draw()
}

function stopAnimationLoop() {
  isPlaying.value = false
  if (animFrameId !== null) {
    cancelAnimationFrame(animFrameId)
    animFrameId = null
  }
}

function runAnimationLoop() {
  if (!isPlaying.value) return

  const now = performance.now()
  const delta = now - lastAnimTime
  lastAnimTime = now

  // Advance moves based on playback speed
  const stepsToAdvance = Math.max(1, Math.round((delta / 16.6) * playbackSpeed.value * 2))
  currentMoveIndex.value = Math.min(moves.value.length - 1, currentMoveIndex.value + stepsToAdvance)

  draw()

  if (currentMoveIndex.value >= moves.value.length - 1) {
    isPlaying.value = false
  } else {
    animFrameId = requestAnimationFrame(runAnimationLoop)
  }
}

function onSliderInput() {
  draw()
}
</script>

<style scoped>
.gcode-preview {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--bg-panel);
  position: relative;
  overflow: hidden;
  user-select: none;
}

/* ── Header ── */
.preview-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 16px;
  background: var(--bg-surface);
  border-bottom: 1px solid var(--border);
  height: 46px;
  flex-shrink: 0;
}

.header-left {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 12px;
  margin-right: 12px;
}

.preview-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--display);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 2px;
  color: var(--accent);
}

.preview-controls {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: 8px;
}

.prev-btn {
  white-space: nowrap;
  background: var(--bg-panel);
  border: 1px solid var(--border);
  color: var(--text);
  font-family: var(--mono);
  font-size: 10px;
  padding: 5px 12px;
  border-radius: 3px;
  cursor: pointer;
}

.prev-btn:hover {
  border-color: var(--accent);
  color: var(--accent);
}

.prev-btn.theme-toggle {
  border-color: #3b82f6;
  color: #60a5fa;
}

.prev-btn.close {
  border-color: rgba(238, 68, 68, 0.3);
  color: var(--red);
}

.prev-btn.close:hover {
  border-color: var(--red);
  background: rgba(238, 68, 68, 0.1);
  color: var(--text-bright);
}

.prev-toggle {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 10px;
  color: var(--text);
  cursor: pointer;
}

.prev-toggle input[type="checkbox"] {
  appearance: none;
  width: 12px;
  height: 12px;
  border: 1px solid var(--border);
  border-radius: 2px;
  background: var(--bg-surface);
  cursor: pointer;
  display: grid;
  place-content: center;
}

.prev-toggle input[type="checkbox"]:checked {
  border-color: var(--accent);
  background: var(--accent-dim);
}

.prev-toggle input[type="checkbox"]:checked::before {
  content: "✓";
  font-size: 9px;
  color: var(--accent);
  font-weight: bold;
}

/* ── Stats Bar ── */
.preview-stats {
  display: flex;
  gap: 16px;
  padding: 6px 16px;
  background: rgba(8, 12, 12, 0.6);
  border-bottom: 1px solid var(--border);
  font-family: var(--mono);
  font-size: 10px;
  color: var(--text-dim);
  flex-shrink: 0;
}

.preview-stats span {
  border-right: 1px solid var(--border);
  padding-right: 16px;
}

.preview-stats span:last-child {
  border-right: none;
}

/* ── Canvas Area ── */
.canvas-wrapper {
  flex: 1;
  position: relative;
  overflow: hidden;
  cursor: grab;
}

.canvas-wrapper:active {
  cursor: grabbing;
}

canvas {
  display: block;
  width: 100%;
  height: 100%;
}

.preview-empty {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  font-family: var(--mono);
  font-size: 11px;
  color: var(--text-dim);
  text-align: center;
  pointer-events: none;
}

/* ── Zoom Controls Overlay ── */
.zoom-overlay {
  position: absolute;
  top: 12px;
  right: 12px;
  display: flex;
  align-items: center;
  background: var(--bg-panel);
  border: 1px solid var(--border);
  border-radius: 4px;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.4);
  overflow: hidden;
}

.zoom-btn {
  background: transparent;
  border: none;
  color: var(--text);
  font-size: 14px;
  width: 28px;
  height: 28px;
  cursor: pointer;
  display: grid;
  place-content: center;
}

.zoom-btn:hover {
  background: var(--bg-surface);
  color: var(--accent);
}

.zoom-level {
  font-family: var(--mono);
  font-size: 10px;
  color: var(--text-bright);
  padding: 0 8px;
  border-left: 1px solid var(--border);
  border-right: 1px solid var(--border);
}

/* ── Player Controls Bar ── */
.player-bar {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 16px;
  background: var(--bg-surface);
  border-top: 1px solid var(--border);
  flex-shrink: 0;
}

.player-controls {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.player-btn {
  background: var(--bg-panel);
  border: 1px solid var(--border);
  color: var(--text-bright);
  font-family: var(--mono);
  font-size: 11px;
  font-weight: 600;
  padding: 6px 14px;
  border-radius: 3px;
  cursor: pointer;
}

.player-btn.play {
  border-color: var(--green);
  color: var(--green);
  background: rgba(68, 204, 136, 0.1);
}

.player-btn.play:hover {
  background: rgba(68, 204, 136, 0.25);
  box-shadow: 0 0 10px rgba(68, 204, 136, 0.2);
}

.player-btn.stop:hover {
  border-color: var(--red);
  color: var(--red);
}

.speed-selector {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 10px;
  color: var(--text-dim);
}

.speed-btn {
  background: var(--bg-panel);
  border: 1px solid var(--border);
  color: var(--text);
  font-family: var(--mono);
  font-size: 9px;
  padding: 3px 6px;
  border-radius: 2px;
  cursor: pointer;
}

.speed-btn.active {
  border-color: var(--accent);
  color: var(--accent);
  background: var(--accent-dim);
  font-weight: bold;
}

.slider-container {
  width: 100%;
  display: flex;
  align-items: center;
}

.progress-slider {
  width: 100%;
  accent-color: var(--accent);
  cursor: pointer;
}

.laser-telemetry {
  display: flex;
  gap: 16px;
  font-family: var(--mono);
  font-size: 10px;
  color: var(--text-dim);
}

.laser-telemetry strong {
  color: var(--text-bright);
}

.laser-telemetry strong.active {
  color: var(--accent);
}
</style>

<style scoped>
.gcode-preview, .preview-header, .preview-stats, .player-bar { background: var(--panel); color: var(--text); border-color: var(--border); }
.gcode-preview * { font-size: 12px; }
.preview-title, .prev-btn, .preview-stats span, .prev-toggle, .player-btn, .speed-selector, .speed-btn, .laser-telemetry, .preview-empty { font-family: inherit; font-size: 12px; }
.prev-btn, .player-btn, .speed-btn, .zoom-btn { min-height: 30px; background: var(--surface); color: var(--text); border-color: var(--border); }
.legend { display: inline-flex; align-items: center; gap: 5px; }.legend i { width: 9px; height: 9px; border-radius: 50%; }
</style>

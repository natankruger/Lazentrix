<template>
  <section class="editor" @dragenter="trackFileDrag" @dragover.prevent="trackFileDrag"
    @dragleave="leaveDropArea" @drop.prevent="dropFiles">
    <StartScreen v-if="welcome" :dragging="dragging" :busy="loadingFiles" @import="triggerImport"
      @open="triggerOpenProject" @recent="openProject" @blank="welcome = false" />
    <fieldset v-else class="transform-bar" :disabled="!store.canEditActivePlate">
      <div class="anchor" title="Âncora de transformação">
        <button v-for="point in anchors" :key="point" :class="{ active: store.transformAnchor === point }" @click="store.transformAnchor = point; syncFields()" />
      </div>
      <label>X <span><input v-model.number="fields.x" type="number" step="0.1" :disabled="!bounds" @change="applyNumeric('x')" /> mm</span></label>
      <label>Y <span><input v-model.number="fields.y" type="number" step="0.1" :disabled="!bounds" @change="applyNumeric('y')" /> mm</span></label>
      <label>L <span><input v-model.number="fields.width" type="number" min="0.1" step="0.1" :disabled="!bounds" @change="applyNumeric('width')" /> mm</span></label>
      <button class="link" :class="{ active: store.aspectLocked }" title="Manter proporção" @click="store.aspectLocked = !store.aspectLocked">🔗</button>
      <label>A <span><input v-model.number="fields.height" type="number" min="0.1" step="0.1" :disabled="!bounds" @change="applyNumeric('height')" /> mm</span></label>
      <label>Rot. <span><input v-model.number="fields.rotation" type="number" step="1" :disabled="selected.length !== 1" @change="applyNumeric('rotation')" /> °</span></label>
      <button :class="{ active: store.snapEnabled }" title="Snap para grade, mesa e objetos" @click="store.snapEnabled = !store.snapEnabled">⌁ Snap</button>
    </fieldset>
    <PlateTabs v-if="!welcome" />

    <div v-show="!welcome" id="plate-editor" role="tabpanel" :aria-labelledby="`plate-tab-${store.activePlateId}`" ref="stage" class="stage" :class="[store.canvasTheme, { 'file-over': dragging }]" @auxclick.prevent @mousedown.middle.prevent>
      <canvas ref="gridCanvas" class="grid" aria-hidden="true" />
      <canvas ref="bottomRuler" class="ruler ruler-bottom" aria-label="Régua horizontal em milímetros" />
      <canvas ref="leftRuler" class="ruler ruler-left" aria-label="Régua vertical em milímetros" />
      <div class="ruler-corner">mm</div>
      <div class="bed-label">{{ store.machine.widthMm }} × {{ store.machine.heightMm }} mm · {{ Math.round(viewZoom * 100) }}%</div>
      <canvas ref="canvasElement" />
      <button
        v-if="referenceLink"
        class="reference-eye"
        :class="{ active: referencePreviewSourceId === referenceLink.source.id }"
        :style="referenceEyeStyle"
        :title="referencePreviewSourceId === referenceLink.source.id ? 'Ocultar imagem original' : 'Mostrar imagem original como referência'"
        :aria-label="referencePreviewSourceId === referenceLink.source.id ? 'Ocultar imagem original' : 'Mostrar imagem original como referência'"
        @mousedown.stop.prevent
        @click.stop="toggleReferencePreview"
      >👁</button>
    </div>

    <div v-if="!welcome && materialWarning" class="material-warning" role="status">{{ materialWarning }}</div>
    <input ref="artInput" hidden type="file" multiple accept="image/*,.svg,.lac" @change="pickArtwork" />
    <input ref="projectInput" hidden type="file" :accept="PROJECT_EXTENSIONS.join(',')" @change="pickProject" />
  </section>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { ActiveSelection, Canvas, FabricImage, Point, Rect, type FabricObject } from 'fabric'
import { cloneData, getRotatedBounds, makeId, toCanvasCoords, toMachineCoords, useAppStore } from '@/stores/appStore'
import { useDialog } from '@/composables/useDialog'
import { importArtworkToStore } from '@/utils/artworkImporter'
import { GRID_STEP_MM, snapMachinePointToGrid } from '@/utils/editorGrid'
import { processRasterObject, invalidateRaster } from '@/utils/rasterProcessor'
import { getObjectBounds, validateObjectInWorkArea, WORK_AREA_TOLERANCE_MM } from '@/utils/designGeometry'
import { createVectorShape } from '@/utils/vectorRendering'
import { initializeImportedSize, minimumObjectSize } from '@/utils/objectScale'
import PlateTabs from '@/components/PlateTabs.vue'
import StartScreen from '@/components/StartScreen.vue'
import { dropKind, parseProject, PROJECT_EXTENSIONS, serializeProject } from '@/utils/projectFile'
import { rememberProject } from '@/utils/recentProjects'
import type { DesignObject, GroupDesignObject, LeafDesignObject, RasterDesignObject, VectorDesignObject } from '@/types'

const store = useAppStore()
const welcome = defineModel<boolean>('welcome', { required: true })
const dragging = ref(false)
const loadingFiles = ref(false)
const materialWarning = computed(() => {
  const material = store.activePlate.material, machine = store.machine, t = WORK_AREA_TOLERANCE_MM
  if (material.x < -t || material.y < -t || material.x + material.widthMm > machine.widthMm + t || material.y + material.heightMm > machine.heightMm + t) return 'O material ultrapassa a área da máquina. As medidas originais foram preservadas.'
  if (store.designObjects.some(o => o.kind !== 'group' && (!validateObjectInWorkArea(o, machine).inside || !validateObjectInWorkArea({ ...o, x: o.x - material.x, y: o.y - material.y }, material).inside))) return 'Há desenhos fora do material ou da máquina. Confira antes de executar.'
  return ''
})
const { confirm: confirmDialog } = useDialog()
const stage = ref<HTMLDivElement>()
const canvasElement = ref<HTMLCanvasElement>()
const gridCanvas = ref<HTMLCanvasElement>()
const bottomRuler = ref<HTMLCanvasElement>()
const leftRuler = ref<HTMLCanvasElement>()
const artInput = ref<HTMLInputElement>()
const projectInput = ref<HTMLInputElement>()
const anchors = ['tl', 'tc', 'tr', 'ml', 'mc', 'mr', 'bl', 'bc', 'br']
const fields = reactive({ x: 0, y: 0, width: 0, height: 0, rotation: 0 })
const selected = computed(() => store.selectedObjects)
const bounds = computed(() => store.selectionBounds)
const viewZoom = ref(1)
const viewRevision = ref(0)
const referencePreviewSourceId = ref<string | null>(null)
const referenceLink = computed(() => {
  const object = selected.value.length === 1 ? selected.value[0] : null
  if (object?.kind !== 'vector' || !object.sourceRasterId) return null
  const source = store.getObject(object.sourceRasterId)
  return source?.kind === 'raster' ? { vector: object, source } : null
})
const referenceEyeStyle = computed(() => {
  void viewRevision.value
  if (!canvas || !stage.value || !referenceLink.value) return { display: 'none' }
  const objectBounds = getObjectBounds(referenceLink.value.vector)
  const viewport = canvas.viewportTransform ?? [1, 0, 0, 1, 0, 0]
  const zoom = canvas.getZoom()
  const x = (bedLeft + objectBounds.maxX * pxPerMm) * zoom + viewport[4] + 8
  const y = (bedTop + objectBounds.minY * pxPerMm) * zoom + viewport[5] - 8
  return {
    left: `${Math.max(RULER_SIZE + 4, Math.min(stage.value.clientWidth - 34, x))}px`,
    top: `${Math.max(4, Math.min(stage.value.clientHeight - 34, y))}px`,
  }
})
let canvas: Canvas | null = null
let pxPerMm = 3
let bedLeft = 0
let bedTop = 0
let resizeObserver: ResizeObserver | null = null
let syncingSelection = false
let renderToken = 0
let isPanning = false
let lastPan = { x: 0, y: 0 }
const RULER_SIZE = 30

function anchorRatio() {
  const value = store.transformAnchor
  return { x: value.endsWith('l') ? 0 : value.endsWith('r') ? 1 : .5, y: value.startsWith('t') ? 0 : value.startsWith('b') ? 1 : .5 }
}

function syncFields() {
  if (!bounds.value) return Object.assign(fields, { x: 0, y: 0, width: 0, height: 0, rotation: 0 })
  const ratio = anchorRatio()
  const machinePoint = toMachineCoords(
    bounds.value.x + bounds.value.width * ratio.x,
    bounds.value.y + bounds.value.height * ratio.y,
    store.workArea,
    store.originAlignment,
  )
  Object.assign(fields, {
    x: round(machinePoint.x), y: round(machinePoint.y),
    width: roundDimension(bounds.value.width), height: roundDimension(bounds.value.height), rotation: selected.value.length === 1 ? round(selected.value[0].rotation) : 0,
  })
}

function round(value: number) { return Math.round(value * 1000) / 1000 }
function roundDimension(value: number) { return value < .001 ? Number(value.toPrecision(6)) : round(value) }

function applyNumeric(changedField: keyof typeof fields) { if (!store.canEditActivePlate) return;
  const current = bounds.value
  if (!current || fields.width <= 0 || fields.height <= 0) return
  const ratio = anchorRatio()
  const currentAnchor = toMachineCoords(current.x + current.width * ratio.x, current.y + current.height * ratio.y, store.workArea, store.originAlignment)
  const targetAnchor = toCanvasCoords(changedField === 'x' ? fields.x : currentAnchor.x, changedField === 'y' ? fields.y : currentAnchor.y, store.workArea, store.originAlignment)
  let sx = changedField === 'width' ? fields.width / current.width : 1
  let sy = changedField === 'height' ? fields.height / current.height : 1
  if (store.aspectLocked) {
    if (changedField === 'width') sy = sx
    if (changedField === 'height') sx = sy
  }
  const targetLeft = targetAnchor.x - current.width * sx * ratio.x, targetTop = targetAnchor.y - current.height * sy * ratio.y
  for (const object of selected.value) {
    initializeImportedSize(object)
    const minimum = minimumObjectSize(object)
    const cx = object.x + object.widthMm / 2, cy = object.y + object.heightMm / 2
    object.widthMm = Math.max(minimum.width, object.widthMm * sx); object.heightMm = Math.max(minimum.height, object.heightMm * sy)
    const nextCx = targetLeft + (cx - current.x) * sx, nextCy = targetTop + (cy - current.y) * sy
    object.x = nextCx - object.widthMm / 2; object.y = nextCy - object.heightMm / 2
    if (selected.value.length === 1) object.rotation = fields.rotation
  }
  store.commitHistory(); store.requestCanvasRender()
}

function configureCanvasSize() {
  if (!canvas || !stage.value) return
  const width = Math.max(200, stage.value.clientWidth), height = Math.max(200, stage.value.clientHeight)
  canvas.setDimensions({ width, height })
  const extentWidth = Math.max(store.machine.widthMm, store.activePlate.material.x + store.activePlate.material.widthMm)
  const extentHeight = Math.max(store.machine.heightMm, store.activePlate.material.y + store.activePlate.material.heightMm)
  const leftMarginMm = Math.max(20, extentWidth * .2)
  const bottomMarginMm = Math.max(20, extentHeight * .2)
  pxPerMm = Math.max(.05, Math.min(
    (width - RULER_SIZE - 24) / (extentWidth + leftMarginMm),
    (height - RULER_SIZE - 24) / (extentHeight + bottomMarginMm),
  ))
  bedLeft = RULER_SIZE + 12 + leftMarginMm * pxPerMm
  bedTop = 12
}

function prepareRuler(element: HTMLCanvasElement, width: number, height: number) {
  const ratio = window.devicePixelRatio || 1
  element.width = Math.round(width * ratio)
  element.height = Math.round(height * ratio)
  element.style.width = `${width}px`
  element.style.height = `${height}px`
  const context = element.getContext('2d')!
  context.setTransform(ratio, 0, 0, ratio, 0, 0)
  return context
}

function rulerMajorStep(screenPixelsPerMm: number) {
  return [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000]
    .find(step => step * screenPixelsPerMm >= 40) ?? 1000
}

function screenForCanvasPoint(x: number, y: number) {
  if (!canvas) return { x: 0, y: 0 }
  const viewport = canvas.viewportTransform ?? [1, 0, 0, 1, 0, 0]
  const zoom = canvas.getZoom()
  return {
    x: (bedLeft + x * pxPerMm) * zoom + viewport[4],
    y: (bedTop + y * pxPerMm) * zoom + viewport[5],
  }
}

function screenForMachinePoint(x: number, y: number) {
  const point = toCanvasCoords(x, y, store.workArea, store.originAlignment)
  return screenForCanvasPoint(point.x, point.y)
}

function machineAtScreenPoint(x: number, y: number) {
  if (!canvas) return { x: 0, y: 0 }
  const viewport = canvas.viewportTransform ?? [1, 0, 0, 1, 0, 0]
  const zoom = canvas.getZoom()
  return toMachineCoords(
    ((x - viewport[4]) / zoom - bedLeft) / pxPerMm,
    ((y - viewport[5]) / zoom - bedTop) / pxPerMm,
    store.workArea,
    store.originAlignment,
  )
}

function visibleMachineRange(width: number, height: number) {
  const topLeft = machineAtScreenPoint(0, 0)
  const bottomRight = machineAtScreenPoint(width, height)
  return {
    minX: Math.min(topLeft.x, bottomRight.x), maxX: Math.max(topLeft.x, bottomRight.x),
    minY: Math.min(topLeft.y, bottomRight.y), maxY: Math.max(topLeft.y, bottomRight.y),
  }
}

function firstGridValue(min: number, step: number) {
  return Math.ceil(min / step - 1e-8) * step
}

function formatRulerValue(value: number) {
  const rounded = Math.round(value * 1000) / 1000
  return Number(Math.abs(rounded) < 1e-7 ? 0 : rounded).toLocaleString('pt-BR', { maximumFractionDigits: 3 })
}

function drawGrid() {
  if (!canvas || !stage.value || !gridCanvas.value) return
  const width = stage.value.clientWidth
  const height = stage.value.clientHeight
  const context = prepareRuler(gridCanvas.value, width, height)
  const dark = store.canvasTheme === 'dark'
  const background = dark ? '#111827' : '#e8edf1'
  const bedBackground = dark ? '#1e293b' : '#ffffff'
  const grid = dark ? '#64748b30' : '#64748b26'
  const axis = dark ? '#94a3b8' : '#475569'
  const range = visibleMachineRange(width, height)
  const bedTopLeft = screenForCanvasPoint(0, 0)
  const bedBottomRight = screenForCanvasPoint(store.machine.widthMm, store.machine.heightMm)

  context.clearRect(0, 0, width, height)
  context.fillStyle = background
  context.fillRect(0, 0, width, height)
  context.fillStyle = bedBackground
  context.fillRect(bedTopLeft.x, bedTopLeft.y, bedBottomRight.x - bedTopLeft.x, bedBottomRight.y - bedTopLeft.y)

  context.strokeStyle = grid
  context.lineWidth = 1
  context.beginPath()
  for (let value = firstGridValue(range.minX, GRID_STEP_MM); value <= range.maxX + 1e-8; value += GRID_STEP_MM) {
    const x = Math.round(screenForMachinePoint(value, 0).x) + .5
    context.moveTo(x, 0); context.lineTo(x, height)
  }
  for (let value = firstGridValue(range.minY, GRID_STEP_MM); value <= range.maxY + 1e-8; value += GRID_STEP_MM) {
    const y = Math.round(screenForMachinePoint(0, value).y) + .5
    context.moveTo(0, y); context.lineTo(width, y)
  }
  context.stroke()

  const origin = screenForMachinePoint(0, 0)
  context.strokeStyle = axis
  context.lineWidth = 1.5
  context.beginPath()
  context.moveTo(Math.round(origin.x) + .5, 0); context.lineTo(Math.round(origin.x) + .5, height)
  context.moveTo(0, Math.round(origin.y) + .5); context.lineTo(width, Math.round(origin.y) + .5)
  context.stroke()
  if (origin.x >= -5 && origin.x <= width + 5 && origin.y >= -5 && origin.y <= height + 5) {
    context.fillStyle = axis
    context.beginPath(); context.arc(origin.x, origin.y, 3, 0, Math.PI * 2); context.fill()
  }
}

function drawRulers() {
  if (!canvas || !stage.value || !bottomRuler.value || !leftRuler.value) return
  const width = stage.value.clientWidth
  const height = stage.value.clientHeight
  const bottom = prepareRuler(bottomRuler.value, Math.max(1, width - RULER_SIZE), RULER_SIZE)
  const left = prepareRuler(leftRuler.value, RULER_SIZE, Math.max(1, height - RULER_SIZE))
  const dark = store.canvasTheme === 'dark'
  const background = dark ? '#1e293b' : '#f8fafc'
  const foreground = dark ? '#cbd5e1' : '#475569'
  const border = dark ? '#475569' : '#cbd5e1'
  const zoom = canvas.getZoom()
  const screenPixelsPerMm = pxPerMm * zoom
  const major = rulerMajorStep(screenPixelsPerMm)
  const minor = major / 5
  const range = visibleMachineRange(width, height)
  const xAt = (mm: number) => screenForMachinePoint(mm, 0).x - RULER_SIZE
  const yAt = (mm: number) => screenForMachinePoint(0, mm).y
  for (const [context, rulerWidth, rulerHeight] of [[bottom, width - RULER_SIZE, RULER_SIZE], [left, RULER_SIZE, height - RULER_SIZE]] as const) {
    context.fillStyle = background
    context.fillRect(0, 0, rulerWidth, rulerHeight)
    context.fillStyle = foreground
    context.strokeStyle = foreground
    context.font = '10px Segoe UI, sans-serif'
  }
  bottom.strokeStyle = border
  bottom.beginPath(); bottom.moveTo(0, .5); bottom.lineTo(width - RULER_SIZE, .5); bottom.stroke()
  left.strokeStyle = border
  left.beginPath(); left.moveTo(0, height - RULER_SIZE - .5); left.lineTo(RULER_SIZE, height - RULER_SIZE - .5); left.moveTo(RULER_SIZE - .5, 0); left.lineTo(RULER_SIZE - .5, height - RULER_SIZE); left.stroke()
  bottom.strokeStyle = foreground
  left.strokeStyle = foreground
  for (let mm = firstGridValue(range.minX, minor); mm <= range.maxX + 1e-8; mm += minor) {
    const x = xAt(mm)
    if (x < -1 || x > width - RULER_SIZE + 1) continue
    const isMajor = Math.abs(mm / major - Math.round(mm / major)) < 1e-7
    const isOrigin = Math.abs(mm) < 1e-7
    bottom.beginPath(); bottom.moveTo(x, 0); bottom.lineTo(x, isMajor ? 11 : 6); bottom.stroke()
    if (isMajor || isOrigin) bottom.fillText(formatRulerValue(mm), x + 3, 24)
  }
  for (let mm = firstGridValue(range.minY, minor); mm <= range.maxY + 1e-8; mm += minor) {
    const y = yAt(mm)
    if (y < -1 || y > height - RULER_SIZE + 1) continue
    const isMajor = Math.abs(mm / major - Math.round(mm / major)) < 1e-7
    const isOrigin = Math.abs(mm) < 1e-7
    left.beginPath(); left.moveTo(RULER_SIZE, y); left.lineTo(RULER_SIZE - (isMajor ? 11 : 6), y); left.stroke()
    if (isMajor || isOrigin) left.fillText(formatRulerValue(mm), 2, Math.max(10, y - 2))
  }
}

function startPan(event: any) {
  const mouse = event.e as MouseEvent
  if (mouse.button !== 1 || !canvas) return
  mouse.preventDefault()
  isPanning = true
  syncingSelection = true
  lastPan = { x: mouse.clientX, y: mouse.clientY }
  canvas.selection = false
  canvas.skipTargetFind = true
  canvas.defaultCursor = 'grabbing'
  canvas.setCursor('grabbing')
}

function movePan(event: any) {
  if (!isPanning || !canvas) return
  const mouse = event.e as MouseEvent
  mouse.preventDefault()
  canvas.relativePan(new Point(mouse.clientX - lastPan.x, mouse.clientY - lastPan.y))
  lastPan = { x: mouse.clientX, y: mouse.clientY }
  viewRevision.value++
  drawGrid()
  drawRulers()
}

function endPan(event?: any) {
  if (!isPanning || !canvas) return
  event?.e?.preventDefault?.()
  isPanning = false
  canvas.selection = true
  canvas.skipTargetFind = false
  canvas.defaultCursor = 'default'
  canvas.setCursor('default')
  syncingSelection = false
  applyStoreSelection()
  canvas.requestRenderAll()
  drawGrid()
  drawRulers()
}

function zoomCanvas(event: any) {
  if (!canvas) return
  const mouse = event.e as WheelEvent
  mouse.preventDefault()
  mouse.stopPropagation()
  const zoom = Math.max(.25, Math.min(4, canvas.getZoom() * Math.pow(.999, mouse.deltaY)))
  canvas.zoomToPoint(new Point(mouse.offsetX, mouse.offsetY), zoom)
  viewZoom.value = zoom
  viewRevision.value++
  canvas.requestRenderAll()
  drawGrid()
  drawRulers()
}

function commonProps(object: LeafDesignObject, referencePreview = false) {
  const layer = store.layers.find(item => item.id === object.layerId)
  const disabled = !store.canEditActivePlate || object.locked || !object.visible || !layer?.visible
  return {
    left: bedLeft + (object.x + object.widthMm / 2) * pxPerMm,
    top: bedTop + (object.y + object.heightMm / 2) * pxPerMm,
    originX: 'center' as const, originY: 'center' as const, angle: object.rotation,
    opacity: referencePreview ? .32 : object.visible && layer?.visible ? 1 : 0,
    selectable: referencePreview ? false : !disabled, evented: referencePreview ? false : !disabled,
    borderColor: '#f97316', cornerColor: '#f97316', cornerStrokeColor: '#fff', transparentCorners: false,
    cornerSize: 8, padding: 1, objectCaching: false,
  }
}

async function fabricFor(object: LeafDesignObject, referencePreview = false, previewTransform?: VectorDesignObject): Promise<FabricObject> {
  const layer = store.layers.find(item => item.id === object.layerId)
  if (object.kind === 'raster') {
    const processed = await processRasterObject(store.canEditActivePlate ? object : { ...object, imagePixelData: null, processedDataUrl: null })
    const image = await FabricImage.fromURL(processed.dataUrl)
    const geometry = previewTransform ?? object
    image.set({
      ...commonProps(geometry, referencePreview),
      scaleX: geometry.widthMm * pxPerMm / Math.max(1, image.width),
      scaleY: geometry.heightMm * pxPerMm / Math.max(1, image.height),
      flipX: referencePreview ? geometry.flipX : false,
      flipY: referencePreview ? geometry.flipY : false,
    })
    ;(image as any).designId = referencePreview ? undefined : object.id
    ;(image as any).isReferencePreview = referencePreview
    return image
  }
  const color = layer?.color ?? object.sourceColor ?? '#111827'
  const shape = createVectorShape(object, layer?.mode ?? 'line', color, Math.max(.15, .6 / pxPerMm))
  shape.set({ ...commonProps(object), scaleX: object.widthMm * pxPerMm / Math.max(.001, shape.width), scaleY: object.heightMm * pxPerMm / Math.max(.001, shape.height), flipX: object.flipX, flipY: object.flipY })
  ;(shape as any).designId = object.id
  return shape
}

async function renderCanvas(keepSelection = true) {
  if (!canvas) return
  const token = ++renderToken
  const plateId = store.activePlateId, revision = store.activeRuntime.revision
  const viewport: [number, number, number, number, number, number] = canvas.viewportTransform
    ? [...canvas.viewportTransform] as [number, number, number, number, number, number]
    : [1, 0, 0, 1, 0, 0]
  configureCanvasSize()
  canvas.setViewportTransform(viewport)
  const selectedIds = keepSelection ? [...store.selectedLeafIds] : []
  syncingSelection = true
  try { canvas.clear() } finally { syncingSelection = false }
  canvas.backgroundColor = 'transparent'
  const bed = new Rect({ left: bedLeft, top: bedTop, width: store.machine.widthMm * pxPerMm, height: store.machine.heightMm * pxPerMm,
    originX: 'left', originY: 'top', fill: 'transparent', stroke: store.canvasTheme === 'light' ? '#94a3b8' : '#64748b', strokeWidth: 1, selectable: false, evented: false, excludeFromExport: true })
  ;(bed as any).isBed = true
  canvas.add(bed)
  const material = store.activePlate.material
  canvas.add(new Rect({ left: bedLeft + material.x * pxPerMm, top: bedTop + material.y * pxPerMm, width: material.widthMm * pxPerMm, height: material.heightMm * pxPerMm,
    originX: 'left', originY: 'top', fill: '#f59e0b0a', stroke: '#d97706', strokeWidth: 1, strokeDashArray: [6, 4], selectable: false, evented: false, excludeFromExport: true }))
  const leaves = store.designObjects.filter((object): object is LeafDesignObject => object.kind !== 'group')
  const preview = referencePreviewSourceId.value
    ? leaves.find(object => object.kind === 'raster' && object.id === referencePreviewSourceId.value)
    : undefined
  const ordered = preview ? [preview, ...leaves.filter(object => object.id !== preview.id)] : leaves
  for (const object of ordered) {
    const isReferencePreview = object === preview
    if (object.kind === 'raster' && object.referenceOnly && !object.visible && !isReferencePreview) continue
    try {
      const item = await fabricFor(object, isReferencePreview, isReferencePreview ? referenceLink.value?.vector : undefined)
      if (token !== renderToken || plateId !== store.activePlateId || revision !== store.activeRuntime.revision || !canvas) return
      canvas.add(item)
    } catch (error) {
      store.addImportMessage('error', `${object.name}: ${String(error)}`)
    }
  }
  canvas.sendObjectToBack(bed)
  canvas.requestRenderAll()
  if (selectedIds.length) applyStoreSelection(selectedIds)
  viewRevision.value++
  drawGrid()
  drawRulers()
}

function toggleReferencePreview() {
  if (!referenceLink.value) return
  referencePreviewSourceId.value = referencePreviewSourceId.value === referenceLink.value.source.id ? null : referenceLink.value.source.id
  void renderCanvas()
}

function designObjectsOnCanvas(ids: string[]) {
  return canvas?.getObjects().filter(item => ids.includes((item as any).designId)) ?? []
}

function applyStoreSelection(ids = store.selectedLeafIds) {
  if (!canvas) return
  syncingSelection = true
  canvas.discardActiveObject()
  const items = designObjectsOnCanvas(ids)
  if (items.length === 1) canvas.setActiveObject(items[0])
  else if (items.length > 1) canvas.setActiveObject(new ActiveSelection(items, { canvas }))
  canvas.requestRenderAll()
  syncingSelection = false
}

function canvasSelectionChanged() {
  if (!canvas || syncingSelection) return
  const active = canvas.getActiveObject()
  if (!active) return store.setSelection([])
  const items = active.type === 'activeselection' ? (active as ActiveSelection).getObjects() : [active]
  store.setSelection(items.map(item => (item as any).designId).filter(Boolean))
}

function snapObject(object: LeafDesignObject) {
  if (!store.snapEnabled) return
  const ratio = anchorRatio()
  const candidatesX = [0, store.machine.widthMm / 2, store.machine.widthMm]
  const candidatesY = [0, store.machine.heightMm / 2, store.machine.heightMm]
  ;(store.designObjects.filter(item => item.kind !== 'group' && item.id !== object.id) as LeafDesignObject[]).forEach(item => {
    const b = getRotatedBounds(item); candidatesX.push(b.minX, (b.minX + b.maxX) / 2, b.maxX); candidatesY.push(b.minY, (b.minY + b.maxY) / 2, b.maxY)
  })
  const ownX = [object.x, object.x + object.widthMm / 2, object.x + object.widthMm]
  const ownY = [object.y, object.y + object.heightMm / 2, object.y + object.heightMm]
  const anchor = toMachineCoords(object.x + object.widthMm * ratio.x, object.y + object.heightMm * ratio.y, store.workArea, store.originAlignment)
  const snappedAnchor = snapMachinePointToGrid(anchor)
  const gridAnchor = toCanvasCoords(snappedAnchor.x, snappedAnchor.y, store.workArea, store.originAlignment)
  let dx = Math.abs(gridAnchor.x - (object.x + object.widthMm * ratio.x)) < 1.2 ? gridAnchor.x - (object.x + object.widthMm * ratio.x) : 0
  let dy = Math.abs(gridAnchor.y - (object.y + object.heightMm * ratio.y)) < 1.2 ? gridAnchor.y - (object.y + object.heightMm * ratio.y) : 0
  for (const own of ownX) for (const target of candidatesX) if (Math.abs(target - own) < Math.abs(dx || 1.2)) dx = target - own
  for (const own of ownY) for (const target of candidatesY) if (Math.abs(target - own) < Math.abs(dy || 1.2)) dy = target - own
  object.x += dx; object.y += dy
}

function syncFabricObject(item: FabricObject) { if (!store.canEditActivePlate) return;
  const id = (item as any).designId as string
  const object = store.getObject(id)
  if (!id || !object || object.kind === 'group') return
  const center = item.getCenterPoint()
  const scaling = item.getObjectScaling()
  initializeImportedSize(object)
  const minimum = minimumObjectSize(object)
  object.widthMm = Math.max(minimum.width, item.width * scaling.x / pxPerMm)
  object.heightMm = Math.max(minimum.height, item.height * scaling.y / pxPerMm)
  object.x = (center.x - bedLeft) / pxPerMm - object.widthMm / 2
  object.y = (center.y - bedTop) / pxPerMm - object.heightMm / 2
  object.rotation = item.getTotalAngle()
  if (object.kind === 'vector') { object.flipX = item.flipX; object.flipY = item.flipY }
  snapObject(object)
}

function objectModified(event: any) { if (!store.canEditActivePlate) return;
  const target = event.target as FabricObject | undefined
  if (!target) return
  const items = target.type === 'activeselection' ? (target as ActiveSelection).getObjects() : [target]
  items.forEach(syncFabricObject)
  store.commitHistory(); store.requestCanvasRender()
}

function triggerImport() { if (!store.canEditActivePlate || loadingFiles.value) return; artInput.value?.click() }
function triggerOpenProject() { if (store.runningJob || loadingFiles.value) return; projectInput.value?.click() }

async function importFiles(files: File[]) {
  if (loadingFiles.value || !files.length || !store.canEditActivePlate) return
  loadingFiles.value = true
  try {
    await importArtworkToStore(store, files)
    welcome.value = false
    store.addImportMessage('success', `${files.length} arquivo(s) importado(s).`)
  } catch (error) { store.addImportMessage('error', String(error instanceof Error ? error.message : error)) }
  finally {
    loadingFiles.value = false
    if (artInput.value) artInput.value.value = ''
  }
}
function pickArtwork(event: Event) { void importFiles([...(event.target as HTMLInputElement).files ?? []]) }
function inDropArea(event: DragEvent, target: EventTarget | null) {
  const area = welcome.value ? event.currentTarget : stage.value
  return area instanceof Node && target instanceof Node && area.contains(target)
}
function trackFileDrag(event: DragEvent) {
  dragging.value = !loadingFiles.value && store.canEditActivePlate &&
    event.dataTransfer?.types.includes('Files') === true && inDropArea(event, event.target)
}
function leaveDropArea(event: DragEvent) {
  if (!inDropArea(event, event.relatedTarget)) dragging.value = false
}
function dropFiles(event: DragEvent) {
  dragging.value = false
  const files = [...(event.dataTransfer?.files ?? [])]
  if (!files.length) return
  const kind = dropKind(files)
  if (kind === 'project') void openProject(files[0])
  else if (kind === 'artwork') void importFiles(files)
  else store.addImportMessage('warning', 'Solte um projeto por vez, separado dos arquivos de arte.')
}

function addToRecents(name: string, contents: Blob | string, plateIds?: string[]) {
  void rememberProject(name, contents, plateIds).catch(() => {
    store.addImportMessage('warning', 'Não foi possível guardar a cópia local nos projetos recentes.')
  })
}

function saveProject() {
  const project = serializeProject(store.machine, store.plates, store.activePlateId)
  const blob = new Blob([JSON.stringify(project, null, 2)], { type: 'application/json' })
  const link = document.createElement('a'); link.href = URL.createObjectURL(blob)
  link.download = `${store.projectName.replace(/\.[^.]+$/, '') || 'trabalho'}.lazentrix`; link.click(); URL.revokeObjectURL(link.href)
  store.projectDirty = false
  addToRecents(link.download, blob, project.plates.map(plate => plate.id))
}

async function openProject(file: File) {
  if (loadingFiles.value) return
  loadingFiles.value = true
  try {
    store.assertProjectReplaceable()
    const contents = await file.text()
    const project = JSON.parse(contents)
    const loaded = parseProject(project, store.machine)
    if (store.projectDirty && !await confirmDialog({ title: 'Descartar alterações?', message: 'Abrir este projeto substitui todas as mesas atuais.', confirmLabel: 'Abrir projeto' })) return
    store.assertProjectReplaceable()
    store.machine = loaded.machine
    store.replacePlates(loaded.plates, loaded.activePlateId)
    if (project.version !== 3) store.addImportMessage('warning', 'Projeto migrado. O próximo salvamento usará a versão 3, com suporte a várias mesas.')
    store.projectName = file.name; store.projectDirty = false
    welcome.value = false
    addToRecents(file.name, contents, project.version === 3 ? loaded.plates.map(plate => plate.id) : undefined)
  } catch (error) { store.addImportMessage('error', `Não foi possível abrir o projeto: ${String(error instanceof Error ? error.message : error)}`) }
  finally {
    loadingFiles.value = false
    if (projectInput.value) projectInput.value.value = ''
  }
}
function pickProject(event: Event) { const file = (event.target as HTMLInputElement).files?.[0]; if (file) void openProject(file) }

async function newProject() {
  if (store.runningJob) return
  if (store.projectDirty && !await confirmDialog({
    title: 'Descartar alterações?',
    message: 'As alterações do trabalho atual serão perdidas.',
    confirmLabel: 'Descartar alterações',
  })) return
  store.clearProject()
  welcome.value = true
}

function duplicateSelection() { if (!store.canEditActivePlate) return;
  const copies: LeafDesignObject[] = store.selectedObjects.map(object => ({ ...cloneData(object), id: makeId(object.kind), name: `${object.name} cópia`, parentId: null, x: object.x + 5, y: object.y + 5, ...(object.kind === 'raster' ? { imagePixelData: null, processedDataUrl: null } : {}) } as LeafDesignObject))
  store.designObjects.push(...copies)
  if (copies.length > 1) {
    const group: GroupDesignObject = { id: makeId('group'), kind: 'group', name: 'Grupo cópia', parentId: null, childIds: copies.map(item => item.id), visible: true, locked: false }
    copies.forEach(item => item.parentId = group.id); store.designObjects.push(group); store.setSelection([group.id])
  } else store.setSelection(copies.map(item => item.id))
  store.commitHistory(); store.requestCanvasRender()
}

function deleteSelection() { if (!store.canEditActivePlate) return; store.removeObjects(store.selectedIds) }
function groupSelection() { if (!store.canEditActivePlate) return; store.groupSelection(); store.requestCanvasRender() }
function ungroupSelection() { if (!store.canEditActivePlate) return; store.ungroupSelection(); store.requestCanvasRender() }

function align(kind: string) { if (!store.canEditActivePlate) return;
  const selection = store.selectedObjects, box = store.selectionBounds
  if (selection.length < 2 || !box) return
  for (const object of selection) {
    if (kind === 'left') object.x = box.x
    if (kind === 'right') object.x = box.maxX - object.widthMm
    if (kind === 'center') object.x = box.x + (box.width - object.widthMm) / 2
    if (kind === 'top') object.y = box.y
    if (kind === 'bottom') object.y = box.maxY - object.heightMm
    if (kind === 'middle') object.y = box.y + (box.height - object.heightMm) / 2
  }
  store.commitHistory(); store.requestCanvasRender()
}

function distribute(axis: string) { if (!store.canEditActivePlate) return;
  const list = [...store.selectedObjects].sort((a, b) => axis === 'horizontal' ? a.x - b.x : a.y - b.y)
  if (list.length < 3) return
  const first = axis === 'horizontal' ? list[0].x : list[0].y
  const lastObject = list[list.length - 1]
  const last = axis === 'horizontal' ? lastObject.x : lastObject.y
  list.forEach((object, index) => axis === 'horizontal' ? object.x = first + (last - first) * index / (list.length - 1) : object.y = first + (last - first) * index / (list.length - 1))
  store.commitHistory(); store.requestCanvasRender()
}

function mirror(axis: 'x' | 'y') { if (!store.canEditActivePlate) return;
  store.selectedObjects.forEach(object => { if (axis === 'x') object.flipX = !object.flipX; else object.flipY = !object.flipY; if (object.kind === 'raster') invalidateRaster(object) })
  store.commitHistory(); store.requestCanvasRender()
}

function fitToView() {
  if (!canvas) return
  configureCanvasSize()
  canvas.setViewportTransform([1, 0, 0, 1, 0, 0])
  viewZoom.value = 1
  viewRevision.value++
  void renderCanvas()
}
function undo() { if (!store.canEditActivePlate) return; store.undo() }
function redo() { if (!store.canEditActivePlate) return; store.redo() }

const arrowSteps: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
}

function onKey(event: KeyboardEvent) {
  const target = event.target
  if (event.defaultPrevented || event.isComposing || !store.canEditActivePlate || document.querySelector('[aria-modal="true"]')) return
  if (target instanceof HTMLElement && (target.closest('input,select,textarea,[role=menu]') || target.isContentEditable)) return
  if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'i') {
    event.preventDefault()
    if (!event.repeat) triggerImport()
    return
  }
  if (target instanceof HTMLElement && target.closest('button,summary,[role=tab]')) return
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') { event.preventDefault(); event.shiftKey ? redo() : undo() }
  else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'y') { event.preventDefault(); redo() }
  else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'd') { event.preventDefault(); duplicateSelection() }
  else if (event.key === 'Delete') deleteSelection()
  else if (arrowSteps[event.key] && !event.ctrlKey && !event.metaKey && !event.altKey) {
    const objects = selected.value.filter(object => !object.locked && object.visible && store.layers.some(layer => layer.id === object.layerId && layer.visible))
    if (!objects.length) return
    event.preventDefault()
    const [dx, dy] = arrowSteps[event.key]
    for (const object of objects) {
      object.x += dx
      object.y += dy
    }
    store.commitHistory(); store.requestCanvasRender()
  }
}

watch(() => store.activePlateId, (_id, previous) => {
  renderToken++
  if (!canvas) return
  const oldRuntime = store.plateRuntimes[previous]
  if (oldRuntime) oldRuntime.viewport = [...canvas.viewportTransform]
  syncingSelection = true
  canvas.discardActiveObject()
  syncingSelection = false
  referencePreviewSourceId.value = null
  const viewport = store.activeRuntime.viewport ?? [1, 0, 0, 1, 0, 0]
  canvas.setViewportTransform(viewport)
  viewZoom.value = viewport[0]
  syncFields()
}, { flush: 'sync' })
watch(() => store.canEditActivePlate, () => void renderCanvas())
watch(() => store.canvasRevision, () => void renderCanvas())
watch(() => store.selectionRevision, () => { applyStoreSelection(); syncFields() })
watch(referenceLink, value => {
  if (!value && referencePreviewSourceId.value) {
    referencePreviewSourceId.value = null
    void renderCanvas()
  }
})
watch(() => [store.machine.widthMm, store.machine.heightMm], () => { syncFields(); fitToView() })
watch(() => store.machine.originAlignment, () => { syncFields(); drawGrid(); drawRulers() })
watch(() => store.canvasTheme, () => void renderCanvas())
watch(bounds, syncFields, { deep: true, immediate: true })

onMounted(async () => {
  await nextTick()
  canvas = new Canvas(canvasElement.value!, { preserveObjectStacking: true, selection: true, fireMiddleClick: true })
  canvas.on('selection:created', canvasSelectionChanged); canvas.on('selection:updated', canvasSelectionChanged); canvas.on('selection:cleared', canvasSelectionChanged); canvas.on('object:modified', objectModified)
  canvas.on('mouse:down:before', startPan); canvas.on('mouse:move', movePan); canvas.on('mouse:up', endPan); canvas.on('mouse:wheel', zoomCanvas)
  resizeObserver = new ResizeObserver(fitToView); resizeObserver.observe(stage.value!)
  window.addEventListener('keydown', onKey)
  window.addEventListener('mouseup', endPan)
  fitToView()
})
onBeforeUnmount(() => { resizeObserver?.disconnect(); window.removeEventListener('keydown', onKey); window.removeEventListener('mouseup', endPan); canvas?.dispose(); canvas = null })

defineExpose({ triggerImport, triggerOpenProject, saveProject, newProject, fitToView, undo, redo, duplicateSelection, deleteSelection, groupSelection, ungroupSelection, align, distribute, mirror })
</script>

<style scoped>
.transform-bar { margin: 0; border: 0; min-width: 0; }
.material-warning { padding: 5px 12px; color: #b45309; background: #f59e0b12; font-size: 12px; }
.editor { height: 100%; min-width: 0; display: flex; flex-direction: column; background: var(--base); }
.transform-bar { min-height: 46px; flex: 0 0 auto; display: flex; align-items: center; gap: 7px; padding: 6px 9px; overflow-x: auto; border-bottom: 1px solid var(--border); background: var(--panel); font-size: 12px; }
.transform-bar label { display: flex; align-items: center; gap: 4px; white-space: nowrap; }.transform-bar label span { display: flex; align-items: center; color: var(--muted); }.transform-bar input { width: 62px; }
input, button { height: 30px; border: 1px solid var(--border); border-radius: 4px; background: var(--surface); color: var(--text); font: inherit; font-size: 12px; padding: 4px 6px; }
button { cursor: pointer; white-space: nowrap; }button:hover:not(:disabled), button.active { border-color: var(--accent); color: var(--accent); background: var(--accent-soft); }button:disabled, input:disabled { opacity: .4; }
.link { width: 31px; padding: 2px; }
.anchor { width: 29px; height: 29px; flex: 0 0 auto; display: grid; grid-template-columns: repeat(3, 1fr); gap: 1px; padding: 3px; border: 1px solid var(--border); border-radius: 4px; }.anchor button { min-width: 0; width: 6px; height: 6px; padding: 0; border-radius: 50%; }
.stage { flex: 1; min-height: 0; position: relative; overflow: hidden; background: #e8edf1; }
.stage.dark { background: #111827; }
.stage.file-over::after { content: ''; position: absolute; inset: 0; z-index: 7; pointer-events: none; border: 3px solid var(--accent); background: #e969170a; }
.grid { position: absolute; inset: 0; z-index: 0; display: block; width: 100%; height: 100%; pointer-events: none; }
.stage :deep(.canvas-container) { position: absolute !important; inset: 0; z-index: 1; }
.ruler { position: absolute; z-index: 5; display: block; pointer-events: none; }.ruler-bottom { bottom: 0; left: 30px; }.ruler-left { top: 0; left: 0; }
.ruler-corner { position: absolute; bottom: 0; left: 0; z-index: 6; width: 30px; height: 30px; display: grid; place-items: center; border-top: 1px solid var(--border); border-right: 1px solid var(--border); background: var(--panel); color: var(--muted); font-size: 9px; pointer-events: none; }
.bed-label { position: absolute; top: 7px; left: 38px; z-index: 2; padding: 3px 6px; border-radius: 3px; background: var(--panel); color: var(--muted); font-size: 12px; pointer-events: none; }
.reference-eye { position: absolute; z-index: 4; width: 30px; height: 30px; padding: 0; border-radius: 50%; background: var(--panel); color: var(--text-strong); box-shadow: 0 2px 8px #11182735; }
</style>

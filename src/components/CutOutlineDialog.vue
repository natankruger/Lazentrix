<template>
  <Teleport to="body">
    <div class="cut-outline-overlay" @mousedown.self="close">
      <form class="dialog" v-execution-host role="dialog" aria-modal="true" aria-labelledby="cut-outline-title" @keydown.esc.prevent="cancelGestureOrClose" @submit.prevent="apply">
        <header><div><h2 id="cut-outline-title">Criar corte destacado</h2><span>{{ source.name }}</span></div><button type="button" title="Fechar" @click="close">×</button></header>
        <main>
          <section class="controls">
            <fieldset>
              <legend>Tipo de corte</legend>
              <label><input v-model="cutType" type="radio" name="cut-type" value="contour" :disabled="busy" /> Contorno</label>
              <label><input v-model="cutType" type="radio" name="cut-type" value="circle" :disabled="busy" /> Círculo</label>
              <label><input v-model="cutType" type="radio" name="cut-type" value="square" :disabled="busy" /> Quadrado</label>
              <label><input v-model="cutType" type="radio" name="cut-type" value="custom" :disabled="busy" /> Personalizado</label>
            </fieldset>
            <template v-if="customMode">
              <label class="spacing">
                Forma
                <select v-model="customShape" :disabled="busy || !!gesture">
                  <option value="rectangle">Retângulo</option>
                  <option value="square">Quadrado</option>
                  <option value="ellipse">Elipse</option>
                  <option value="circle">Círculo</option>
                  <option value="triangle">Triângulo</option>
                </select>
              </label>
              <label v-for="field in dimensionFields" :key="field.axis" class="spacing">
                {{ field.label }}
                <span class="unit">
                  <input
                    :value="dragBounds?.[field.axis] ?? dimensionDraft[field.axis]"
                    type="number" :min="MIN_CUSTOM_CUT_SIZE_MM" step="any" inputmode="decimal"
                    :disabled="busy || !!gesture || !customBounds"
                    :aria-invalid="!!dimensionError"
                    :aria-describedby="dimensionError ? 'custom-cut-dimension-error' : undefined"
                    @input="editDimension(field.axis, $event)"
                  />
                  <i>mm</i>
                </span>
              </label>
              <p v-if="dimensionError" id="custom-cut-dimension-error" class="error" role="alert">{{ dimensionError }}</p>
              <button class="redraw" type="button" :disabled="busy || !!gesture || !customBounds" @click="setCustomBounds(null)">Redesenhar</button>
              <p id="custom-cut-hint" class="hint">Arraste na prévia para desenhar. Use o interior da forma para mover e as alças para redimensionar.</p>
            </template>
            <template v-else>
              <label class="spacing">Espaçamento <span class="unit"><input v-model.number="settings.spacingMm" type="number" min="0" step="0.1" inputmode="decimal" :disabled="busy" /><i>mm</i></span></label>
              <label v-if="cutType === 'contour'" class="spacing">Suavização <span class="unit"><input v-model.number="settings.smoothingMm" type="number" min="0" max="10" step="0.01" inputmode="decimal" :disabled="busy" /><i>mm</i></span></label>
              <details>
                <summary>Detecção do desenho</summary>
                <label class="sensitivity">Sensibilidade <output>{{ settings.detectionSensitivity }}</output><input v-model.number="settings.detectionSensitivity" type="range" min="0" max="100" step="1" :disabled="busy" /></label>
                <p>Menor ignora tons muito claros; maior preserva mais detalhes.</p>
              </details>
              <p class="hint">Contorno: uma única silhueta externa, sem buracos e pequenas ilhas. O espaçamento é medido para fora da borda suavizada. A precisão em relação à imagem depende da resolução e da suavização.</p>
            </template>
            <p v-if="preview?.warning" class="warning" role="alert">{{ preview.warning }}</p>
            <label v-if="preview?.warning" class="hint"><input v-model="acceptFallback" type="checkbox" /> Aceito usar o contorno antigo com margem aproximada.</label>
            <p v-if="error" class="error" role="alert">{{ error }}</p>
          </section>
          <figure class="preview">
            <figcaption>Imagem original + corte em vermelho<span v-if="!customMode"> · {{ settings.spacingMm }} mm</span></figcaption>
            <div class="preview-canvas" :class="{ 'editable-preview': customMode }">
              <span v-if="previewError" class="status error">{{ previewError }}</span>
              <span v-else-if="previewBusy" class="status">Atualizando…</span>
              <svg
                v-else-if="previewImage && (customMode || preview)" ref="previewSvg"
                :viewBox="previewViewBox.join(' ')" preserveAspectRatio="xMidYMid meet"
                aria-label="Imagem e contorno de corte na mesma escala em milímetros"
                :aria-describedby="customMode ? 'custom-cut-hint' : undefined"
                :tabindex="customMode ? 0 : undefined"
                @pointerdown="startGesture($event, 'draw')"
                @lostpointercapture="handleLostCapture"
              >
                <image :href="previewImage" x="0" y="0" :width="source.widthMm" :height="source.heightMm" preserveAspectRatio="none" />
                <rect
                  v-if="customMode && visibleBounds" class="shape-body"
                  :x="visibleBounds.x" :y="visibleBounds.y" :width="visibleBounds.widthMm" :height="visibleBounds.heightMm"
                  @pointerdown.stop="startGesture($event, 'move')"
                />
                <g v-if="preview" :transform="`translate(${preview.centerXmm - preview.widthMm / 2} ${preview.centerYmm - preview.heightMm / 2})`">
                  <path v-for="(contour, index) in preview.contours" :key="index" :d="pathData(contour.points)" />
                </g>
                <g v-if="customMode && visibleBounds" aria-hidden="true">
                  <rect
                    v-for="handle in handles" :key="handle.corner" class="shape-handle" :class="handle.corner"
                    :x="handle.x - handleSize / 2" :y="handle.y - handleSize / 2" :width="handleSize" :height="handleSize"
                    @pointerdown.stop="startGesture($event, handle.corner)"
                  />
                </g>
              </svg>
            </div>
          </figure>
        </main>
        <footer><button type="button" :disabled="busy" @click="close">Cancelar</button><button class="primary" type="submit" :disabled="!canApply">{{ busy ? 'Criando…' : 'Criar corte' }}</button></footer>
      </form>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, shallowRef, watch } from 'vue'
import { vExecutionHost } from '@/composables/executionHost'
import type { CutOutlineKind, CutOutlineResult, CutOutlineSettings, RasterDesignObject, VectorPoint } from '@/types'
import { useAppStore } from '@/stores/appStore'
import {
  buildCutOutline,
  customCutBoundsFromDrag,
  generateCustomCutOutline,
  hasEqualCutDimensions,
  isValidCustomCutBounds,
  MIN_CUSTOM_CUT_SIZE_MM,
  type CustomCutBounds,
  type CustomCutShape,
} from '@/utils/cutOutline'
import { prepareRasterForCutOutline } from '@/utils/rasterProcessor'
import { imageDataToDataUrl } from '@/utils/imageProcessor'

type Dimension = 'widthMm' | 'heightMm'
type ViewBox = [number, number, number, number]
const oppositeCorner = { nw: 'se', ne: 'sw', se: 'nw', sw: 'ne' } as const
type Corner = keyof typeof oppositeCorner
type GestureAction = 'draw' | 'move' | Corner
interface ShapeGesture {
  action: GestureAction
  pointerId: number
  start: VectorPoint
  viewBox: ViewBox
}

const props = defineProps<{ source: RasterDesignObject }>()
const emit = defineEmits<{ close: []; created: [vectorId: string] }>()
const store = useAppStore()
const cutType = ref<CutOutlineKind | 'custom'>('contour')
const settings = reactive<Omit<CutOutlineSettings, 'kind'>>({ spacingMm: 1, detectionSensitivity: 50, smoothingMm: 0.1 })
const customMode = computed(() => cutType.value === 'custom')
const customShape = ref<CustomCutShape>('rectangle')
const customBounds = shallowRef<CustomCutBounds | null>(null)
const dragBounds = shallowRef<CustomCutBounds | null>(null)
const visibleBounds = computed(() => dragBounds.value ?? customBounds.value)
const gesture = shallowRef<ShapeGesture | null>(null)
const dimensionDraft = reactive({ widthMm: '', heightMm: '' })
const dimensionError = ref('')
const dimensionFields = computed<{ axis: Dimension; label: string }[]>(() => {
  if (customShape.value === 'circle') return [{ axis: 'widthMm', label: 'Diâmetro' }]
  if (customShape.value === 'square') return [{ axis: 'widthMm', label: 'Lado' }]
  return [{ axis: 'widthMm', label: 'Largura' }, { axis: 'heightMm', label: 'Altura' }]
})

const busy = ref(false)
const autoPreview = shallowRef<CutOutlineResult | null>(null)
const autoError = ref('')
const imageError = ref('')
const error = ref('')
const previewSvg = ref<SVGSVGElement | null>(null)
const previewImage = ref('')
const acceptFallback = ref(false)
const preview = computed(() => {
  if (!customMode.value) return autoPreview.value
  return visibleBounds.value && generateCustomCutOutline(customShape.value, visibleBounds.value)
})
const previewError = computed(() => imageError.value || (customMode.value ? '' : autoError.value))
const previewBusy = computed(() => !previewError.value && (!previewImage.value || (!customMode.value && !autoPreview.value)))
const canApply = computed(() => {
  const result = preview.value
  return !!result && !busy.value && !gesture.value && !previewBusy.value && !previewError.value
    && (!customMode.value || !dimensionError.value) && (!result.warning || acceptFallback.value)
})
const previewViewBox = computed<ViewBox>(() => {
  if (gesture.value) return gesture.value.viewBox
  const p = preview.value
  const left = p ? Math.min(0, p.centerXmm - p.widthMm / 2) : 0
  const top = p ? Math.min(0, p.centerYmm - p.heightMm / 2) : 0
  const width = (p ? Math.max(props.source.widthMm, p.centerXmm + p.widthMm / 2) : props.source.widthMm) - left
  const height = (p ? Math.max(props.source.heightMm, p.centerYmm + p.heightMm / 2) : props.source.heightMm) - top
  const pad = Math.max(width, height) * 0.05
  return [left - pad, top - pad, width + pad * 2, height + pad * 2]
})
const handleSize = computed(() => {
  const bounds = visibleBounds.value
  if (!bounds) return 0
  const preferredSize = Math.max(previewViewBox.value[2], previewViewBox.value[3]) * 0.035
  return Math.min(preferredSize, bounds.widthMm / 2, bounds.heightMm / 2)
})
const handles = computed(() => {
  const bounds = visibleBounds.value
  const corners = Object.keys(oppositeCorner) as Corner[]
  return bounds ? corners.map(corner => ({ corner, ...cornerPoint(bounds, corner) })) : []
})

let imageTask: Promise<ImageData> | null = null
let debounce: ReturnType<typeof setTimeout> | null = null
let revision = 0

function close() { if (!busy.value) emit('close') }
function pathData(points: VectorPoint[]) { return points.length ? `M ${points.map(point => `${point.x} ${point.y}`).join(' L ')} Z` : '' }

function setCustomBounds(bounds: CustomCutBounds | null) {
  customBounds.value = bounds
  dimensionDraft.widthMm = bounds ? String(bounds.widthMm) : ''
  dimensionDraft.heightMm = bounds ? String(bounds.heightMm) : ''
  dimensionError.value = ''
  error.value = ''
}

function editDimension(axis: Dimension, event: Event) {
  const bounds = customBounds.value
  if (!bounds) return
  dimensionDraft[axis] = (event.currentTarget as HTMLInputElement).value
  const widthMm = Number(dimensionDraft.widthMm)
  const heightMm = hasEqualCutDimensions(customShape.value) ? widthMm : Number(dimensionDraft.heightMm)
  const next = { ...bounds, widthMm, heightMm }
  if (!isValidCustomCutBounds(customShape.value, next)) {
    dimensionError.value = 'Informe medidas válidas de pelo menos 0,001 mm.'
    return
  }
  customBounds.value = next
  dimensionError.value = ''
  error.value = ''
}

function cornerPoint(bounds: CustomCutBounds, corner: Corner): VectorPoint {
  return {
    x: bounds.x + (corner.endsWith('e') ? bounds.widthMm : 0),
    y: bounds.y + (corner.startsWith('s') ? bounds.heightMm : 0),
  }
}

function previewPoint(event: PointerEvent): VectorPoint | null {
  const matrix = previewSvg.value?.getScreenCTM()
  if (!matrix) return null
  const { x, y } = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse())
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null
}

function startGesture(event: PointerEvent, action: GestureAction) {
  if (!customMode.value || busy.value || gesture.value || !event.isPrimary || event.button !== 0) return
  const svg = previewSvg.value
  const start = previewPoint(event)
  if (!svg || !start) return
  event.preventDefault()
  svg.focus({ preventScroll: true })
  svg.setPointerCapture(event.pointerId)
  gesture.value = { action, pointerId: event.pointerId, start, viewBox: previewViewBox.value }
  window.addEventListener('pointermove', updateGesture, true)
  window.addEventListener('pointerup', commitGesture, true)
  window.addEventListener('pointercancel', cancelGesture, true)
  window.addEventListener('blur', resetGesture)
}

function updateGesture(event: PointerEvent) {
  const active = gesture.value
  if (!active || event.pointerId !== active.pointerId) return
  if (event.type === 'pointermove' && event.buttons === 0) {
    resetGesture()
    return
  }
  const point = previewPoint(event)
  if (!point) return
  const dx = point.x - active.start.x
  const dy = point.y - active.start.y
  if (dx === 0 && dy === 0) {
    dragBounds.value = null
    return
  }
  let next: CustomCutBounds
  if (active.action === 'draw') {
    next = customCutBoundsFromDrag(customShape.value, active.start, point)
  } else {
    const bounds = customBounds.value
    if (!bounds) return
    if (active.action === 'move') {
      next = { ...bounds, x: bounds.x + dx, y: bounds.y + dy }
    } else {
      const anchor = cornerPoint(bounds, oppositeCorner[active.action])
      const corner = cornerPoint(bounds, active.action)
      next = customCutBoundsFromDrag(customShape.value, anchor, { x: corner.x + dx, y: corner.y + dy })
    }
  }
  dragBounds.value = isValidCustomCutBounds(customShape.value, next) ? next : null
}

function resetGesture() {
  const active = gesture.value
  if (!active) return
  gesture.value = null
  dragBounds.value = null
  window.removeEventListener('pointermove', updateGesture, true)
  window.removeEventListener('pointerup', commitGesture, true)
  window.removeEventListener('pointercancel', cancelGesture, true)
  window.removeEventListener('blur', resetGesture)
  const svg = previewSvg.value
  if (svg?.hasPointerCapture(active.pointerId)) svg.releasePointerCapture(active.pointerId)
}

function commitGesture(event: PointerEvent) {
  if (gesture.value?.pointerId !== event.pointerId) return
  updateGesture(event)
  if (dragBounds.value) setCustomBounds(dragBounds.value)
  resetGesture()
}

function cancelGesture(event: PointerEvent) {
  if (gesture.value?.pointerId === event.pointerId) resetGesture()
}

function handleLostCapture(event: PointerEvent) {
  if (event.buttons === 0) cancelGesture(event)
}

function cancelGestureOrClose() {
  if (gesture.value) resetGesture()
  else close()
}

async function updateAutoPreview(current: number, recipe: CutOutlineSettings, task: Promise<ImageData>) {
  try {
    const image = await task
    if (current !== revision) return
    const result = await buildCutOutline(props.source, recipe, image)
    if (current === revision) autoPreview.value = result
  } catch (reason) {
    if (current === revision) autoError.value = reason instanceof Error ? reason.message : String(reason)
  }
}

function scheduleAutoPreview() {
  const current = ++revision
  autoPreview.value = null
  autoError.value = ''
  error.value = ''
  acceptFallback.value = false
  if (debounce) clearTimeout(debounce)
  const kind = cutType.value
  const task = imageTask
  if (kind === 'custom' || !task) return
  const recipe = { kind, ...settings }
  debounce = setTimeout(() => void updateAutoPreview(current, recipe, task), 180)
}

function loadSource() {
  resetGesture()
  setCustomBounds(null)
  previewImage.value = ''
  imageError.value = ''
  const task = prepareRasterForCutOutline(props.source, 1_000_000).then(image => {
    if (imageTask === task) previewImage.value = imageDataToDataUrl(image)
    return image
  })
  imageTask = task
  void task.catch(reason => {
    if (imageTask === task) imageError.value = reason instanceof Error ? reason.message : String(reason)
  })
  scheduleAutoPreview()
}

function apply() {
  const result = preview.value
  if (!canApply.value || !result) return
  busy.value = true
  error.value = ''
  try {
    const vector = store.applyCutOutline(props.source.id, result)
    store.addImportMessage('success', `${vector.name} criado com ${vector.contours.length} contorno(s).`)
    emit('created', vector.id)
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : String(reason)
  } finally {
    busy.value = false
  }
}

watch(cutType, () => { resetGesture(); scheduleAutoPreview() }, { flush: 'sync' })
watch(settings, scheduleAutoPreview, { deep: true, flush: 'sync' })
watch(customShape, () => { resetGesture(); setCustomBounds(null) }, { flush: 'sync' })
watch(() => {
  const { id, originalDataUrl, crop, flipX, flipY, widthMm, heightMm } = props.source
  return [id, originalDataUrl, crop.x, crop.y, crop.width, crop.height, flipX, flipY, widthMm, heightMm]
}, loadSource, { immediate: true })
onBeforeUnmount(() => {
  resetGesture()
  revision++
  imageTask = null
  if (debounce) clearTimeout(debounce)
})
</script>

<style scoped>
.warning { margin: 0; color: #d97706; font-size: 12px; line-height: 1.45; }
.cut-outline-overlay { position: fixed; inset: 0 0 var(--execution-height); z-index: 70; display: grid; place-items: center; padding: 18px; background: #0f172acc; }
.dialog { width: min(700px, 100%); max-height: calc(100vh - var(--execution-height) - 36px); overflow: auto; border: 1px solid var(--border); border-radius: 8px; background: var(--panel); color: var(--text); box-shadow: 0 18px 55px #0006; }
header, footer { min-height: 56px; padding: 10px 14px; display: flex; align-items: center; justify-content: space-between; gap: 12px; border-bottom: 1px solid var(--border); }header h2 { margin: 0; color: var(--text-strong); font-size: 17px; }header span { color: var(--muted); font-size: 12px; }header > div { display: grid; gap: 2px; }header button { width: 32px; font-size: 20px; }
main { display: grid; grid-template-columns: minmax(220px, .9fr) minmax(260px, 1.1fr); gap: 16px; padding: 16px 14px; }.controls { display: grid; align-content: start; gap: 16px; }fieldset { display: grid; gap: 9px; margin: 0; padding: 10px; border: 1px solid var(--border); border-radius: 5px; }legend { padding: 0 4px; color: var(--text-strong); font-size: 12px; font-weight: 700; }fieldset label { display: flex; align-items: center; gap: 7px; font-size: 13px; }.spacing { display: flex; align-items: center; justify-content: space-between; gap: 12px; color: var(--text-strong); font-size: 12px; font-weight: 700; }.unit { display: flex; align-items: center; }.unit input { width: 96px; }.unit i { padding-left: 6px; color: var(--muted); font-style: normal; font-weight: 400; }details { padding: 10px; border: 1px solid var(--border); border-radius: 5px; }summary { cursor: pointer; color: var(--text-strong); font-size: 12px; font-weight: 700; }.sensitivity { display: grid; grid-template-columns: 1fr auto; gap: 8px; margin-top: 12px; font-size: 12px; }.sensitivity input { grid-column: 1 / -1; width: 100%; }.sensitivity output { color: var(--muted); }.hint, details p { margin: 0; color: var(--muted); font-size: 12px; line-height: 1.45; }.error { margin: -5px 0 0; color: var(--danger); font-size: 12px; line-height: 1.4; }
.preview { min-width: 0; margin: 0; display: grid; grid-template-rows: auto minmax(210px, 1fr); gap: 6px; }.preview figcaption { color: var(--text-strong); font-size: 12px; font-weight: 700; }.preview-canvas { min-height: 210px; display: grid; place-items: center; overflow: hidden; border: 1px solid var(--border); border-radius: 5px; background-color: #fff; background-image: linear-gradient(45deg,#e5e7eb 25%,transparent 25%),linear-gradient(-45deg,#e5e7eb 25%,transparent 25%),linear-gradient(45deg,transparent 75%,#e5e7eb 75%),linear-gradient(-45deg,transparent 75%,#e5e7eb 75%); background-size: 16px 16px; background-position: 0 0,0 8px,8px -8px,-8px 0; }.preview svg { width: 100%; height: 100%; }.preview path { fill: none; stroke: #dc2626; stroke-width: 1.5; vector-effect: non-scaling-stroke; pointer-events: none; }.status { padding: 14px; color: var(--muted); text-align: center; font-size: 12px; }.status.error { color: var(--danger); }
input, select, button { min-height: 30px; border: 1px solid var(--border); border-radius: 4px; background: var(--surface); color: var(--text); font: inherit; padding: 4px 7px; }input[type=radio], input[type=range] { min-height: auto; }button { cursor: pointer; }button:hover:not(:disabled) { border-color: var(--accent); color: var(--accent); }button:disabled { opacity: .4; cursor: default; }.primary { background: var(--accent); border-color: var(--accent); color: #21140b; font-weight: 700; }.primary:hover:not(:disabled) { color: #21140b; }footer { justify-content: flex-end; border-top: 1px solid var(--border); border-bottom: 0; }
.spacing select { font-weight: 400; }
.redraw { justify-self: start; font-size: 12px; }
.editable-preview { position: relative; align-self: start; aspect-ratio: 1; }
.editable-preview svg { position: absolute; inset: 0; cursor: crosshair; touch-action: none; user-select: none; }
.editable-preview svg:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.shape-body { fill: transparent; stroke: #475569; stroke-dasharray: 4 4; vector-effect: non-scaling-stroke; cursor: move; }
.shape-handle { fill: #fff; stroke: #334155; stroke-width: 1.5; vector-effect: non-scaling-stroke; }
.shape-handle.nw, .shape-handle.se { cursor: nwse-resize; }
.shape-handle.ne, .shape-handle.sw { cursor: nesw-resize; }
@media (max-width: 620px) { main { grid-template-columns: 1fr; }.preview { grid-row: 1; }.preview-canvas { min-height: 170px; } }
</style>

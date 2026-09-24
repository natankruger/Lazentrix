<template>
  <Teleport to="body">
    <div class="cut-outline-overlay" @mousedown.self="close">
      <form class="dialog" role="dialog" aria-modal="true" aria-labelledby="cut-outline-title" @keydown.esc.prevent="close" @submit.prevent="apply">
        <header><div><h2 id="cut-outline-title">Criar corte destacado</h2><span>{{ source.name }}</span></div><button type="button" title="Fechar" @click="close">×</button></header>
        <main>
          <section class="controls">
            <fieldset>
              <legend>Tipo de corte</legend>
              <label><input v-model="settings.kind" type="radio" value="contour" :disabled="busy" /> Contorno</label>
              <label><input v-model="settings.kind" type="radio" value="circle" :disabled="busy" /> Círculo</label>
              <label><input v-model="settings.kind" type="radio" value="square" :disabled="busy" /> Quadrado</label>
            </fieldset>
            <label class="spacing">Espaçamento <span class="unit"><input v-model.number="settings.spacingMm" type="number" min="0" step="0.1" inputmode="decimal" :disabled="busy" /><i>mm</i></span></label>
            <label v-if="settings.kind === 'contour'" class="spacing">Suavização <span class="unit"><input v-model.number="settings.smoothingMm" type="number" min="0" max="10" step="0.01" inputmode="decimal" :disabled="busy" /><i>mm</i></span></label>
            <details>
              <summary>Detecção do desenho</summary>
              <label class="sensitivity">Sensibilidade <output>{{ settings.detectionSensitivity }}</output><input v-model.number="settings.detectionSensitivity" type="range" min="0" max="100" step="1" :disabled="busy" /></label>
              <p>Menor ignora tons muito claros; maior preserva mais detalhes.</p>
            </details>
            <p class="hint">Contorno: uma única silhueta externa, sem buracos e pequenas ilhas. O espaçamento é medido para fora da borda suavizada. A precisão em relação à imagem depende da resolução e da suavização.</p>
            <p v-if="preview?.warning" class="warning" role="alert">{{ preview.warning }}</p>
            <label v-if="preview?.warning" class="hint"><input v-model="acceptFallback" type="checkbox" /> Aceito usar o contorno antigo com margem aproximada.</label>
            <p v-if="error" class="error" role="alert">{{ error }}</p>
          </section>
          <figure class="preview">
            <figcaption>Imagem original + corte em vermelho · {{ settings.spacingMm }} mm</figcaption>
            <div class="preview-canvas">
              <span v-if="previewBusy" class="status">Atualizando…</span>
              <span v-else-if="previewError" class="status error">{{ previewError }}</span>
              <svg v-else-if="preview" :viewBox="previewViewBox" preserveAspectRatio="xMidYMid meet" aria-label="Imagem e contorno de corte na mesma escala em milímetros">
                <image :href="previewImage" x="0" y="0" :width="source.widthMm" :height="source.heightMm" preserveAspectRatio="none" />
                <g :transform="`translate(${preview.centerXmm - preview.widthMm / 2} ${preview.centerYmm - preview.heightMm / 2})`"><path v-for="(contour, index) in preview.contours" :key="index" :d="pathData(contour.points)" /></g>
              </svg>
            </div>
          </figure>
        </main>
        <footer><button type="button" :disabled="busy" @click="close">Cancelar</button><button class="primary" type="submit" :disabled="busy || previewBusy || !preview || (!!preview.warning && !acceptFallback)">{{ busy ? 'Criando…' : 'Criar corte' }}</button></footer>
      </form>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import type { CutOutlineResult, CutOutlineSettings, RasterDesignObject, VectorContour } from '@/types'
import { useAppStore } from '@/stores/appStore'
import { buildCutOutline } from '@/utils/cutOutline'
import { prepareRasterForCutOutline } from '@/utils/rasterProcessor'
import { imageDataToDataUrl } from '@/utils/imageProcessor'

const props = defineProps<{ source: RasterDesignObject }>()
const emit = defineEmits<{ close: []; created: [vectorId: string] }>()
const store = useAppStore()
const settings = reactive<CutOutlineSettings>({ kind: 'contour', spacingMm: 1, detectionSensitivity: 50, smoothingMm: 0.1 })
const busy = ref(false)
const previewBusy = ref(false)
const preview = ref<CutOutlineResult | null>(null)
const previewError = ref('')
const error = ref('')
const previewImage = ref('')
const acceptFallback = ref(false)
let preparedImage: ImageData | null = null
const previewViewBox = computed(() => {
  const p = preview.value
  if (!p) return ''
  const x = Math.min(0, p.centerXmm - p.widthMm / 2)
  const y = Math.min(0, p.centerYmm - p.heightMm / 2)
  const w = Math.max(props.source.widthMm, p.centerXmm + p.widthMm / 2) - x
  const h = Math.max(props.source.heightMm, p.centerYmm + p.heightMm / 2) - y
  const pad = Math.max(w, h) * 0.05
  return `${x - pad} ${y - pad} ${w + pad * 2} ${h + pad * 2}`
})
let debounce: ReturnType<typeof setTimeout> | null = null
let revision = 0

function close() { if (!busy.value) emit('close') }
function pathData(points: VectorContour['points']) { return points.length ? `M ${points.map(point => `${point.x} ${point.y}`).join(' L ')} Z` : '' }

async function updatePreview(current: number) {
  try {
    if (!preparedImage) {
      const image = await prepareRasterForCutOutline(props.source, 1_000_000)
      if (current !== revision) return
      preparedImage = image
      previewImage.value = imageDataToDataUrl(image)
    }
    const result = await buildCutOutline(props.source, { ...settings }, preparedImage)
    if (current !== revision) return
    preview.value = result
  } catch (reason) {
    if (current !== revision) return
    preview.value = null
    previewError.value = reason instanceof Error ? reason.message : String(reason)
  } finally {
    if (current === revision) previewBusy.value = false
  }
}

function schedulePreview() {
  const current = ++revision
  preview.value = null
  previewBusy.value = true
  previewError.value = ''
  acceptFallback.value = false
  if (debounce) clearTimeout(debounce)
  debounce = setTimeout(() => void updatePreview(current), 180)
}

async function apply() {
  if (previewBusy.value || !preview.value || (preview.value.warning && !acceptFallback.value)) return
  if (!Number.isFinite(settings.spacingMm) || settings.spacingMm < 0) {
    error.value = 'Informe um espaçamento maior ou igual a zero.'
    return
  }
  busy.value = true
  error.value = ''
  try {
    const vector = store.applyCutOutline(props.source.id, preview.value)
    store.addImportMessage('success', `${vector.name} criado com ${vector.contours.length} contorno(s).`)
    emit('created', vector.id)
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : String(reason)
  } finally {
    busy.value = false
  }
}

watch(settings, schedulePreview, { deep: true, flush: 'sync' })
watch(() => props.source, () => { preparedImage = null; schedulePreview() }, { deep: true, flush: 'sync' })
onMounted(schedulePreview)
onBeforeUnmount(() => { revision++; if (debounce) clearTimeout(debounce) })
</script>

<style scoped>
.preview path { stroke-width: 1.5 !important; }
.warning { margin: 0; color: #d97706; font-size: 12px; line-height: 1.45; }
.cut-outline-overlay { position: fixed; inset: 0; z-index: 70; display: grid; place-items: center; padding: 18px; background: #0f172acc; }
.dialog { width: min(700px, 96vw); overflow: hidden; border: 1px solid var(--border); border-radius: 8px; background: var(--panel); color: var(--text); box-shadow: 0 18px 55px #0006; }
header, footer { min-height: 56px; padding: 10px 14px; display: flex; align-items: center; justify-content: space-between; gap: 12px; border-bottom: 1px solid var(--border); }header h2 { margin: 0; color: var(--text-strong); font-size: 17px; }header span { color: var(--muted); font-size: 12px; }header > div { display: grid; gap: 2px; }header button { width: 32px; font-size: 20px; }
main { display: grid; grid-template-columns: minmax(220px, .9fr) minmax(260px, 1.1fr); gap: 16px; padding: 16px 14px; }.controls { display: grid; align-content: start; gap: 16px; }fieldset { display: grid; gap: 9px; margin: 0; padding: 10px; border: 1px solid var(--border); border-radius: 5px; }legend { padding: 0 4px; color: var(--text-strong); font-size: 12px; font-weight: 700; }fieldset label { display: flex; align-items: center; gap: 7px; font-size: 13px; }.spacing { display: flex; align-items: center; justify-content: space-between; gap: 12px; color: var(--text-strong); font-size: 12px; font-weight: 700; }.unit { display: flex; align-items: center; }.unit input { width: 96px; }.unit i { padding-left: 6px; color: var(--muted); font-style: normal; font-weight: 400; }details { padding: 10px; border: 1px solid var(--border); border-radius: 5px; }summary { cursor: pointer; color: var(--text-strong); font-size: 12px; font-weight: 700; }.sensitivity { display: grid; grid-template-columns: 1fr auto; gap: 8px; margin-top: 12px; font-size: 12px; }.sensitivity input { grid-column: 1 / -1; width: 100%; }.sensitivity output { color: var(--muted); }.hint, details p { margin: 0; color: var(--muted); font-size: 12px; line-height: 1.45; }.error { margin: -5px 0 0; color: var(--danger); font-size: 12px; line-height: 1.4; }
.preview { min-width: 0; margin: 0; display: grid; grid-template-rows: auto minmax(210px, 1fr); gap: 6px; }.preview figcaption { color: var(--text-strong); font-size: 12px; font-weight: 700; }.preview-canvas { min-height: 210px; display: grid; place-items: center; overflow: hidden; border: 1px solid var(--border); border-radius: 5px; background-color: #fff; background-image: linear-gradient(45deg,#e5e7eb 25%,transparent 25%),linear-gradient(-45deg,#e5e7eb 25%,transparent 25%),linear-gradient(45deg,transparent 75%,#e5e7eb 75%),linear-gradient(-45deg,transparent 75%,#e5e7eb 75%); background-size: 16px 16px; background-position: 0 0,0 8px,8px -8px,-8px 0; }.preview svg { width: 100%; height: 100%; }.preview path { fill: none; stroke: #dc2626; stroke-width: .3; vector-effect: non-scaling-stroke; }.status { padding: 14px; color: var(--muted); text-align: center; font-size: 12px; }.status.error { color: var(--danger); }
input, button { min-height: 30px; border: 1px solid var(--border); border-radius: 4px; background: var(--surface); color: var(--text); font: inherit; padding: 4px 7px; }input[type=radio], input[type=range] { min-height: auto; }button { cursor: pointer; }button:hover:not(:disabled) { border-color: var(--accent); color: var(--accent); }button:disabled { opacity: .4; cursor: default; }.primary { background: var(--accent); border-color: var(--accent); color: #21140b; font-weight: 700; }.primary:hover:not(:disabled) { color: #21140b; }footer { justify-content: flex-end; border-top: 1px solid var(--border); border-bottom: 0; }
@media (max-width: 620px) { main { grid-template-columns: 1fr; }.preview { grid-row: 1; }.preview-canvas { min-height: 170px; } }
</style>

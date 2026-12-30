<template>
  <Teleport to="body">
    <div class="vectorize-overlay" @mousedown.self="$emit('close')">
      <section class="dialog" v-execution-host role="dialog" aria-modal="true" aria-labelledby="vectorize-title">
        <header><div><h2 id="vectorize-title">Vetorizar para corte</h2><span>{{ source.name }}</span></div><button title="Fechar" @click="$emit('close')">×</button></header>
        <div class="body">
          <aside class="controls">
            <label>Limiar preto/branco <output>{{ settings.threshold }}</output><input v-model.number="settings.threshold" type="range" min="0" max="255" /></label>
            <label class="check"><input v-model="settings.invert" type="checkbox" /> Inverter preto e branco</label>
            <label>Remover manchas <span class="unit"><input v-model.number="settings.speckAreaMm2" type="number" min="0" max="5" step="0.01" /><i>mm²</i></span></label>
            <label>Suavização <select v-model="settings.smoothing"><option value="none">Nenhuma</option><option value="low">Baixa</option><option value="medium">Média</option><option value="high">Alta</option></select></label>
            <details>
              <summary>Configurações avançadas</summary>
              <label>Simplificação <span class="unit"><input v-model.number="settings.simplifyToleranceMm" type="number" min="0.01" max="0.5" step="0.01" /><i>mm</i></span></label>
              <label>Detalhe <select v-model="settings.detail"><option value="fast">Rápido</option><option value="normal">Normal</option><option value="high">Alto</option></select></label>
            </details>
            <label>Camada de destino
              <select v-model="targetLayerId"><option value="">Nova “Corte vetorizado”</option><option v-for="layer in lineLayers" :key="layer.id" :value="layer.id">{{ layer.name }}</option></select>
            </label>
            <p class="hint">Contornos internos serão cortados antes dos externos. Linha central não faz parte desta versão.</p>
          </aside>
          <main class="previews">
            <figure><figcaption>Imagem processada</figcaption><div class="preview"><img v-if="sourcePreviewUrl" :src="sourcePreviewUrl" alt="Imagem original processada" /></div></figure>
            <figure><figcaption>Resultado vetorial</figcaption><div class="preview vector"><span v-if="busy" class="status">Vetorizando…</span><span v-else-if="error" class="status error">{{ error }}</span><svg v-else-if="result" :viewBox="`0 0 ${result.sourceWidthMm} ${result.sourceHeightMm}`" preserveAspectRatio="xMidYMid meet"><path v-for="(contour, index) in result.contours" :key="index" :d="pathData(contour.points)" /></svg></div></figure>
          </main>
        </div>
        <footer><span>{{ result ? `${result.stats.contourCount.toLocaleString('pt-BR')} contornos · ${result.stats.pointCount.toLocaleString('pt-BR')} pontos` : error || 'Preparando prévia…' }}</span><div><button @click="$emit('close')">Cancelar</button><button class="primary" :disabled="busy || !result" @click="apply">Aplicar vetorização</button></div></footer>
      </section>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { vExecutionHost } from '@/composables/executionHost'
import type { RasterDesignObject, VectorContour, VectorizationResult, VectorizationSettings } from '@/types'
import { cloneData, useAppStore } from '@/stores/appStore'
import { imageDataToDataUrl } from '@/utils/imageProcessor'
import { prepareRasterForVectorization } from '@/utils/rasterProcessor'
import { DEFAULT_VECTORIZATION_SETTINGS, vectorizeRaster } from '@/utils/vectorizer'

const props = defineProps<{ source: RasterDesignObject }>()
const emit = defineEmits<{ close: []; applied: [vectorId: string] }>()
const store = useAppStore()
const settings = reactive<VectorizationSettings>(cloneData(DEFAULT_VECTORIZATION_SETTINGS))
const lineLayers = computed(() => store.layers.filter(layer => layer.mode === 'line'))
const targetLayerId = ref(store.activeLayer?.mode === 'line' ? store.activeLayer.id : lineLayers.value[0]?.id ?? '')
const sourcePreviewUrl = ref('')
const result = ref<VectorizationResult | null>(null)
const busy = ref(false)
const error = ref('')
let debounce: ReturnType<typeof setTimeout> | null = null
let revision = 0

function pathData(points: VectorContour['points']) { return points.length ? `M ${points.map(point => `${point.x} ${point.y}`).join(' L ')} Z` : '' }

async function updatePreview() {
  const current = ++revision
  busy.value = true
  error.value = ''
  try {
    const next = await vectorizeRaster(props.source, cloneData(settings))
    if (current !== revision) return
    result.value = next
  } catch (reason) {
    if (current !== revision) return
    result.value = null
    error.value = reason instanceof Error ? reason.message : String(reason)
  } finally {
    if (current === revision) busy.value = false
  }
}

function schedulePreview() {
  if (debounce) clearTimeout(debounce)
  debounce = setTimeout(() => void updatePreview(), 200)
}

function apply() {
  if (!result.value) return
  const vector = store.applyVectorization(props.source.id, result.value, targetLayerId.value || undefined)
  result.value.warnings.forEach(message => store.addImportMessage('warning', message))
  store.addImportMessage('success', `${vector.name} criado com ${result.value.stats.contourCount} contorno(s).`)
  emit('applied', vector.id)
}

watch(settings, schedulePreview, { deep: true })
onMounted(async () => {
  try { sourcePreviewUrl.value = imageDataToDataUrl(await prepareRasterForVectorization(props.source, 500_000)) } catch {}
  schedulePreview()
})
onBeforeUnmount(() => { revision++; if (debounce) clearTimeout(debounce) })
</script>

<style scoped>
.vectorize-overlay { position: fixed; inset: 0 0 var(--execution-height); z-index: 70; display: grid; place-items: center; padding: 20px; background: #0f172acc; }
.dialog { width: min(1060px, 96vw); max-height: min(92vh, calc(100vh - var(--execution-height) - 40px)); display: grid; grid-template-rows: auto minmax(0, 1fr) auto; overflow: hidden; border: 1px solid var(--border); border-radius: 8px; background: var(--panel); color: var(--text); box-shadow: 0 18px 55px #0006; }
header, footer { min-height: 58px; padding: 10px 14px; display: flex; align-items: center; justify-content: space-between; gap: 12px; border-bottom: 1px solid var(--border); }header h2 { margin: 0; color: var(--text-strong); font-size: 17px; }header span, footer > span { color: var(--muted); font-size: 12px; }header > div { display: grid; gap: 2px; }header button { width: 32px; font-size: 20px; }
.body { min-height: 0; display: grid; grid-template-columns: 260px minmax(0, 1fr); }.controls { overflow-y: auto; padding: 12px; border-right: 1px solid var(--border); }.controls label { min-height: 46px; display: grid; grid-template-columns: 1fr auto; align-items: center; gap: 6px; font-size: 12px; }.controls label > input[type=range], .controls label > select { grid-column: 1 / -1; }.controls .check { display: flex; min-height: 36px; }.controls .check input { width: auto; }.controls details { margin-block: 5px 10px; padding: 8px 0; border-block: 1px solid var(--border); }.controls summary { cursor: pointer; color: var(--text-strong); }.unit { display: flex; align-items: center; }.unit input { width: 82px; }.unit i { padding-left: 5px; color: var(--muted); font-style: normal; }.hint { color: var(--muted); font-size: 11px; line-height: 1.45; }
input, select, button { min-height: 30px; border: 1px solid var(--border); border-radius: 4px; background: var(--surface); color: var(--text); font: inherit; padding: 4px 7px; }button { cursor: pointer; }button:hover:not(:disabled) { border-color: var(--accent); color: var(--accent); }button:disabled { opacity: .4; }.primary { background: var(--accent); border-color: var(--accent); color: #21140b; font-weight: 700; }
.previews { min-height: 0; display: grid; grid-template-columns: 1fr 1fr; gap: 10px; padding: 12px; }.previews figure { min-width: 0; min-height: 0; margin: 0; display: grid; grid-template-rows: auto minmax(220px, 1fr); gap: 6px; }.previews figcaption { color: var(--text-strong); font-size: 12px; font-weight: 700; }.preview { min-height: 0; position: relative; display: grid; place-items: center; overflow: hidden; border: 1px solid var(--border); border-radius: 5px; background-color: white; background-image: linear-gradient(45deg,#e5e7eb 25%,transparent 25%),linear-gradient(-45deg,#e5e7eb 25%,transparent 25%),linear-gradient(45deg,transparent 75%,#e5e7eb 75%),linear-gradient(-45deg,transparent 75%,#e5e7eb 75%); background-size: 16px 16px; background-position: 0 0,0 8px,8px -8px,-8px 0; }.preview img, .preview svg { width: 100%; height: 100%; object-fit: contain; }.preview.vector { color: #111827; background: #fff; }.preview path { fill: none; stroke: currentColor; stroke-width: .3; vector-effect: non-scaling-stroke; }.status { padding: 14px; color: var(--muted); text-align: center; }.status.error { color: var(--danger); }
footer { border-top: 1px solid var(--border); border-bottom: 0; }footer div { display: flex; gap: 7px; }
@media (max-width: 800px) { .body { grid-template-columns: 220px 1fr; }.previews { grid-template-columns: 1fr; overflow-y: auto; }.previews figure { min-height: 240px; } }
</style>

<template>
  <aside class="inspector">
    <div class="tabs">
      <button v-for="item in tabs" :key="item.id" :class="{ active: tab === item.id }" @click="tab = item.id">{{ item.label }}</button>
    </div>

    <fieldset v-if="tab === 'object'" class="content" :disabled="!store.canEditActivePlate">
      <template v-if="selected.length">
        <section>
          <h3>{{ selected.length === 1 ? selected[0].name : `${selected.length} objetos` }}</h3>
          <label>Camada
            <select :value="commonLayer" @change="assignLayer(($event.target as HTMLSelectElement).value)">
              <option value="">— múltiplas —</option>
              <option v-for="item in store.layers" :key="item.id" :value="item.id" :disabled="!layerUsable(item)">{{ item.name }} · {{ modeLabel(item.mode) }} · {{ LASER_MODES[item.laserMode].label }}</option>
            </select>
          </label>
          <div class="scale-controls">
            <div class="scale-fields">
              <label v-for="field in scaleFields" :key="field.axis">{{ field.label }}
                <span class="unit-input"><input v-model="scaleDraft[field.axis]" type="number" min="0.01" step="0.01" placeholder="—" :disabled="!store.canScaleSelection" :aria-label="field.label" :aria-invalid="!!scaleError" :aria-describedby="scaleError ? 'object-scale-error' : undefined" @change="applyScale(field.axis)" /><span>%</span></span>
              </label>
            </div>
            <button class="scale-reset" title="Restaurar escala para 100%" aria-label="Restaurar escala para 100%" :disabled="!store.canScaleSelection" @click="resetScale">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 10a9 9 0 1 1 2 8M3 4v6h6" /></svg>
            </button>
          </div>
          <p v-if="scaleError" id="object-scale-error" class="scale-error" role="alert">{{ scaleError }}</p>
          <div class="button-row">
            <button @click="$emit('mirror', 'x')">Espelhar H</button>
            <button @click="$emit('mirror', 'y')">Espelhar V</button>
          </div>
        </section>
        <section v-if="selected.length > 1">
          <h3>ALINHAR E DISTRIBUIR</h3>
          <div class="button-grid">
            <button @click="$emit('align', 'left')">Esquerda</button><button @click="$emit('align', 'center')">Centro</button><button @click="$emit('align', 'right')">Direita</button>
            <button @click="$emit('align', 'top')">Topo</button><button @click="$emit('align', 'middle')">Meio</button><button @click="$emit('align', 'bottom')">Base</button>
            <button @click="$emit('distribute', 'horizontal')">Distribuir H</button><button @click="$emit('distribute', 'vertical')">Distribuir V</button>
          </div>
        </section>
        <section v-if="raster">
          <h3>IMAGEM</h3>
          <button class="primary wide vectorize" @click="$emit('cutOutline', raster.id)">Criar corte destacado…</button>
          <button class="primary wide vectorize" @click="$emit('vectorize', raster.id)">Vetorizar para corte…</button>
          <label>Brilho <input v-model.number="raster.brightness" type="range" min="-100" max="100" @change="rasterChanged" /><output>{{ raster.brightness }}</output></label>
          <label>Contraste <input v-model.number="raster.contrast" type="range" min="-100" max="100" @change="rasterChanged" /><output>{{ raster.contrast }}</output></label>
          <label>Gamma <input v-model.number="raster.gamma" type="range" min="0.2" max="3" step="0.1" @change="rasterChanged" /><output>{{ raster.gamma.toFixed(1) }}</output></label>
          <label>Processamento
            <select v-model="raster.conversionTool" @change="rasterChanged"><option value="scanline">Escala de cinza</option><option value="dither">Dithering</option><option value="crosshatch">Cruzado</option></select>
          </label>
          <label v-if="raster.conversionTool === 'dither'">Algoritmo
            <select v-model="raster.ditherAlgorithm" @change="rasterChanged"><option value="floyd-steinberg">Floyd-Steinberg</option><option value="atkinson">Atkinson</option><option value="stucki">Stucki</option><option value="jarvis">Jarvis</option></select>
          </label>
          <h3>RECORTE NÃO DESTRUTIVO</h3>
          <div class="crop-grid">
            <label>X %<input v-model.number="cropPct.x" type="number" min="0" max="99" @change="applyCrop" /></label>
            <label>Y %<input v-model.number="cropPct.y" type="number" min="0" max="99" @change="applyCrop" /></label>
            <label>L %<input v-model.number="cropPct.width" type="number" min="1" max="100" @change="applyCrop" /></label>
            <label>A %<input v-model.number="cropPct.height" type="number" min="1" max="100" @change="applyCrop" /></label>
          </div>
        </section>
      </template>
      <div v-else class="empty">Selecione um objeto para editar.<br /><small>Shift adiciona à seleção.</small></div>
    </fieldset>

    <fieldset v-else-if="tab === 'layer'" class="content layers-content" :disabled="!store.canEditActivePlate">
      <section class="layer-list-section">
        <div class="section-heading"><h3>CAMADAS UTILIZADAS</h3><button @click="store.addLayer('line')">＋</button></div>
        <div class="layer-list">
          <div v-for="(item, index) in store.layers" :key="item.id" class="layer-row" :class="{ active: item.id === store.activeLayerId }" :draggable="store.canEditActivePlate" @dragstart="dragLayer = index" @dragover.prevent @drop="store.canEditActivePlate && store.reorderLayer(dragLayer, index)" @click="store.activeLayerId = item.id">
            <input v-model="item.color" type="color" title="Cor" @change="finishLayer" />
            <div class="layer-summary"><strong>{{ item.name }}</strong><span>{{ modeLabel(item.mode) }} · {{ LASER_MODES[item.laserMode].label }}</span><span>{{ item.feedRate }} mm/min · {{ item.maxPowerPct }}% · {{ item.passes }}× · {{ objectCount(item.id) }} obj.</span></div>
            <button :title="item.output ? 'Saída ativa' : 'Saída desativada'" @click.stop="item.output = !item.output; finishLayer()">{{ item.output ? '▶' : '—' }}</button>
            <button :title="item.visible ? 'Visível' : 'Oculta'" @click.stop="item.visible = !item.visible; finishLayer()">{{ item.visible ? '◉' : '○' }}</button>
          </div>
        </div>
      </section>
      <template v-if="layer">
        <section class="profiles">
          <div class="section-heading">
            <h3>PERFIL DE GRAVAÇÃO</h3>
            <button :disabled="!!store.runningJob || store.isHoming || store.isStreaming"
              :title="store.runningJob ? 'Disponível após o trabalho em andamento' : 'Gerenciar materiais'" @click="emit('materials')">Gerenciar</button>
          </div>
          <p v-if="store.materialLibraryStatus === 'loading' || store.materialLibraryStatus === 'saving'" role="status" class="hint">{{ store.materialLibraryStatus === 'loading' ? 'Carregando materiais…' : 'Salvando materiais…' }}</p>
          <p v-if="store.materialLibraryError" role="alert" class="scale-error">{{ store.materialLibraryError }}</p>
          <button v-if="store.materialLibraryStatus === 'error'" @click="store.initializeMaterialLibrary(true)">Tentar carregar novamente</button>
          <p v-if="store.materialLibraryWarning" role="status" class="hint">{{ store.materialLibraryWarning }}</p>
          <div class="profile-select">
            <select aria-label="Perfil de gravação" :value="activeMaterial?.id ?? ''" :disabled="store.materialLibraryStatus !== 'ready'" @change="selectMaterial(($event.target as HTMLSelectElement).value)">
              <option value="">{{ store.materialLibraryStatus === 'loading' ? 'Carregando…' : store.materialLibraryStatus === 'error' ? 'Biblioteca indisponível' : 'Personalizado' }}</option>
              <option v-for="preset in matchingPresets" :key="preset.id" :value="preset.id">{{ preset.favorite === true ? '★ ' : '' }}{{ materialLabel(preset) }}</option>
            </select>
            <button :disabled="store.materialLibraryStatus !== 'ready'" title="Criar perfil com os ajustes desta camada" @click="openNewMaterial">Novo</button>
          </div>
          <div v-if="activeMaterial" class="material-description">
            <strong v-if="!profileMatchesLayer(activeMaterial, layer)" class="changed">O perfil e a camada têm ajustes diferentes.</strong>
            <strong>{{ activeMaterial.settings.feedRate }} mm/min · {{ activeMaterial.settings.maxPowerPct }}% · {{ activeMaterial.settings.passes }}×</strong>
            <span>{{ activeMaterial.settings.laserMode ? LASER_MODES[activeMaterial.settings.laserMode].label : 'Mantém o disparo da camada.' }}</span>
            <span v-if="activeMaterial.description">{{ activeMaterial.description }}</span>
            <div class="profile-select">
              <button :disabled="store.materialLibraryStatus !== 'ready'" @click="selectMaterial(activeMaterial.id)">Reaplicar à camada</button>
              <button :disabled="store.materialLibraryStatus !== 'ready'" @click="openEditMaterial">Editar</button>
            </div>
          </div>
          <div v-else-if="store.materialLibraryStatus === 'ready'" class="hint">Ajustes personalizados · {{ modeLabel(layer.mode) }}</div>
        </section>
        <section>
          <div class="section-heading"><h3>AJUSTES RÁPIDOS</h3><div><button title="Selecionar objetos da camada" @click="selectLayerObjects">Sel.</button><button title="Copiar ajustes" @click="copyLayerSettings">Copiar</button><button title="Colar ajustes" :disabled="!layerClipboard" @click="pasteLayerSettings">Colar</button><button title="Duplicar camada" @click="store.duplicateLayer(layer.id)">⧉</button><button title="Excluir camada vazia" @click="removeLayer">⌫</button></div></div>
          <label>Nome <input v-model="layer.name" @change="finishLayer" /></label>
          <label>Operação <select v-model="layer.mode" aria-describedby="operation-description" @change="finishCustomLayer"><option v-for="(operation, mode) in LAYER_OPERATIONS" :key="mode" :value="mode" :disabled="mode === 'image' ? layerHasVector : layerHasRaster">{{ operation.label }}</option></select></label>
          <p id="operation-description" class="setting-description">{{ LAYER_OPERATIONS[layer.mode].description }}</p>
          <label>Disparo do laser <select v-model="layer.laserMode" aria-describedby="laser-description" @change="finishCustomLayer"><option v-for="(laser, mode) in LASER_MODES" :key="mode" :value="mode">{{ laser.label }}</option></select></label>
          <p id="laser-description" class="setting-description">{{ laserModeDescription(layer.laserMode, layer.mode) }}</p>
          <label>Velocidade <span class="unit-input"><input v-model.number="layer.feedRate" type="number" min="1" max="10000" @change="finishCustomLayer" /><span>mm/min</span></span></label>
          <template v-if="layer.laserMode === 'dynamic'">
            <label>Potência mínima <span class="unit-input"><input v-model.number="layer.minPowerPct" type="number" min="0" :max="layer.maxPowerPct" @change="finishCustomLayer" /><span>%</span></span></label>
            <label>Potência máxima <span class="unit-input"><input v-model.number="layer.maxPowerPct" type="number" :min="layer.minPowerPct" max="100" @change="finishCustomLayer" /><span>%</span></span></label>
            <div class="hint">S{{ Math.round(layer.minPowerPct * store.machine.maxS / 100) }} a S{{ Math.round(layer.maxPowerPct * store.machine.maxS / 100) }} de S{{ store.machine.maxS }}</div>
          </template>
          <template v-else>
            <label>Potência <span class="unit-input"><input v-model.number="layer.maxPowerPct" type="number" min="0" max="100" @change="finishCustomLayer" /><span>%</span></span></label>
            <div class="hint">S{{ Math.round(layer.maxPowerPct * store.machine.maxS / 100) }} de S{{ store.machine.maxS }}</div>
          </template>
          <label>Passes <input v-model.number="layer.passes" type="number" min="1" max="100" @change="finishCustomLayer" /></label>
          <label v-if="layer.mode !== 'line'">Densidade <span class="unit-input"><input v-model.number="layer.linesPerMm" type="number" min="0.5" max="20" step="0.5" @change="densityChanged" /><span>linhas/mm</span></span></label>
        </section>
        <details>
          <summary>Configurações avançadas</summary>
          <div class="details-body">
            <label v-if="layer.mode === 'image'">DPI <input v-model.number="layer.dpi" type="number" min="72" max="1200" @change="finishLayer" /></label>
            <label v-if="layer.mode !== 'line'">Intervalo <span class="unit-input"><input v-model.number="layer.lineSpacing" type="number" min="0.05" max="2" step="0.01" @change="spacingChanged" /><span>mm</span></span></label>
            <label v-if="layer.mode !== 'line'">Direção <select v-model="layer.scanDirection" @change="finishLayer"><option value="horizontal">Horizontal</option><option value="vertical">Vertical</option><option value="crosshatch">Cruzada</option></select></label>
          </div>
        </details>
      </template>
    </fieldset>

    <fieldset v-else class="content" :disabled="!!store.runningJob">
      <section>
        <h3>CONEXÃO GRBL</h3>
        <label>Porta <span class="inline"><select v-model="store.machine.port"><option v-for="port in ports" :key="port" :value="port">{{ port }}</option><option v-if="!ports.includes(store.machine.port)" :value="store.machine.port">{{ store.machine.port }}</option></select><button @click="refreshPorts">↻</button></span></label>
        <label>Baud <select v-model.number="store.machine.baud"><option :value="115200">115200</option><option :value="250000">250000</option><option :value="9600">9600</option></select></label>
        <button v-if="!store.isConnected" class="primary wide" :disabled="store.isHoming" @click="$emit('connect')">Conectar</button>
        <button v-else class="wide" :disabled="store.isStreaming || store.isHoming" @click="$emit('disconnect')">Desconectar {{ store.machine.port }}</button>
      </section>
      <section v-if="firmwareSuggestion" class="warning-box">
        <strong>GRBL diferente da configuração</strong>
        <span>$30={{ firmwareSuggestion.maxS }}, $130={{ firmwareSuggestion.widthMm }}, $131={{ firmwareSuggestion.heightMm }}</span>
        <button :disabled="store.isStreaming || store.isHoming" @click="applyFirmware">Usar valores do GRBL</button>
      </section>
      <section>
        <h3>MÁQUINA</h3>
        <div class="two-cols"><label>Largura<input v-model.number="store.machine.widthMm" type="number" min="10" max="2000" @change="machineChanged" /></label><label>Altura<input v-model.number="store.machine.heightMm" type="number" min="10" max="2000" @change="machineChanged" /></label></div>
        <label>Origem <select v-model="store.machine.originAlignment" @change="machineChanged"><option value="esquerda">Inferior esquerda</option><option value="centro">Centro</option><option value="direita">Inferior direita</option></select></label>
        <label>Deslocamento <span class="unit-input"><input v-model.number="store.machine.travelSpeed" type="number" min="1" max="10000" @change="machineChanged" /><span>mm/min</span></span></label>
        <label class="laser-default">Disparo padrão para novas camadas <select v-model="store.machine.laserMode" @change="machineChanged"><option v-for="(laser, mode) in LASER_MODES" :key="mode" :value="mode">{{ laser.label }}</option></select></label>
        <p class="setting-description">Copiado ao criar uma camada. Camadas existentes mantêm seu disparo.</p>
        <label>S máximo <input v-model.number="store.machine.maxS" type="number" min="1" max="100000" @change="machineChanged" /></label>
      </section>
      <section aria-labelledby="movement-title">
        <h3 id="movement-title">MOVIMENTO</h3>
        <div class="jog-step" role="group" aria-label="Passo em milímetros">
          <span>Passo</span>
          <button v-for="step in jogSteps" :key="step" :aria-pressed="jogStep === step"
            :disabled="store.isStreaming || store.isHoming" @click="jogStep = step">{{ step.toLocaleString('pt-BR') }} mm</button>
        </div>
        <fieldset class="jog" aria-label="Movimentação manual" :disabled="!store.isConnected || store.isStreaming || store.isHoming">
          <button class="up" :aria-label="`Mover Y+ ${stepLabel}`" @click="$emit('jog', 0, jogStep)">↑ Y+</button>
          <button class="left" :aria-label="`Mover X− ${stepLabel}`" @click="$emit('jog', -jogStep, 0)">← X−</button>
          <button class="home" title="Referenciar máquina (homing)" aria-label="Referenciar máquina (homing)" @click="$emit('home')">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true">
              <path d="m3 11 9-8 9 8v10h-6v-7H9v7H3z" />
            </svg>
          </button>
          <button class="right" :aria-label="`Mover X+ ${stepLabel}`" @click="$emit('jog', jogStep, 0)">X+ →</button>
          <button class="down" :aria-label="`Mover Y− ${stepLabel}`" @click="$emit('jog', 0, -jogStep)">↓ Y−</button>
        </fieldset>
      </section>
      <section><button class="wide" @click="store.toggleCanvasTheme()">Tema da mesa: {{ store.canvasTheme === 'light' ? 'claro' : 'escuro' }}</button></section>
    </fieldset>
    <MaterialDialog v-if="materialDialogOpen && layer" :layer="layer" :preset="editingPreset" @close="materialDialogOpen = false" @saved="materialSaved" @deleted="materialDeleted" />
  </aside>
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { cloneData, useAppStore } from '@/stores/appStore'
import { invalidateRaster } from '@/utils/rasterProcessor'
import type { LayerMode, LayerSettings, MaterialPreset, RasterDesignObject } from '@/types'
import { isLayerCompatible } from '@/utils/designGeometry'
import { LASER_MODES, LAYER_OPERATIONS, laserModeDescription } from '@/utils/laserMode'
import MaterialDialog from '@/components/MaterialDialog.vue'
import { filterMaterialProfiles, materialLabel, profileMatchesLayer } from '@/utils/materialProfiles'
import { commonObjectScale, type ScaleAxis } from '@/utils/objectScale'

const props = defineProps<{ ports: string[]; firmwareSuggestion?: { maxS: number; widthMm: number; heightMm: number } | null }>()
const emit = defineEmits<{ materials: []; mirror: [axis: 'x' | 'y']; align: [kind: string]; distribute: [axis: string]; vectorize: [sourceId: string]; cutOutline: [sourceId: string]; connect: []; disconnect: []; home: []; jog: [x: number, y: number]; refreshPorts: [] }>()
const store = useAppStore()
const tab = ref<'object' | 'layer' | 'machine'>('object')
defineExpose({ showMachine: () => { tab.value = 'machine' } })
const jogSteps = [0.1, 1, 10] as const
const jogStep = ref<typeof jogSteps[number]>(10)
const stepLabel = computed(() => `${jogStep.value.toLocaleString('pt-BR')} mm`)
const tabs = [{ id: 'object' as const, label: 'Objeto' }, { id: 'layer' as const, label: 'Camada' }, { id: 'machine' as const, label: 'Máquina' }]
watch(() => store.activePlateId, () => { materialDialogOpen.value = false; dragLayer.value = -1 }, { flush: 'sync' })
const dragLayer = ref(-1)
const layerClipboard = ref<Partial<LayerSettings> | null>(null)
const materialDialogOpen = ref(false)
const editingPreset = ref<MaterialPreset | null>(null)
const selected = computed(() => store.selectedObjects)
const scaleDraft = reactive<Record<ScaleAxis, string | number>>({ both: '', x: '', y: '' })
const scaleError = ref('')
const scaleFields = computed(() => store.aspectLocked
  ? [{ axis: 'both' as const, label: 'Escala' }]
  : [{ axis: 'x' as const, label: 'Escala X' }, { axis: 'y' as const, label: 'Escala Y' }])
const selectionScale = computed(() => ({
  both: commonObjectScale(selected.value, 'both'),
  x: commonObjectScale(selected.value, 'x'),
  y: commonObjectScale(selected.value, 'y'),
}))

function syncScaleDraft() {
  for (const axis of ['both', 'x', 'y'] as const) {
    const value = selectionScale.value[axis]
    scaleDraft[axis] = value === null ? '' : String(Number(value.toFixed(6)))
  }
}
watch([selectionScale, () => store.selectionRevision, () => store.aspectLocked], () => {
  syncScaleDraft()
  scaleError.value = ''
}, { immediate: true })

function applyScale(axis: ScaleAxis) {
  if (!store.canScaleSelection) return
  try {
    const draft = String(scaleDraft[axis]).trim()
    if (!draft) throw new Error('Informe uma escala de pelo menos 0,01%.')
    store.scaleSelection(Number(draft), axis)
    scaleError.value = ''
    syncScaleDraft()
  } catch (error) {
    scaleError.value = error instanceof Error ? error.message : String(error)
  }
}

function resetScale() {
  if (!store.canScaleSelection) return
  store.scaleSelection(100)
  scaleError.value = ''
  syncScaleDraft()
}
const raster = computed(() => selected.value.length === 1 && selected.value[0].kind === 'raster' ? selected.value[0] as RasterDesignObject : null)
const layer = computed(() => store.layers.find(item => item.id === store.activeLayerId) ?? null)
const commonLayer = computed(() => selected.value.length && selected.value.every(item => item.layerId === selected.value[0].layerId) ? selected.value[0].layerId : '')
const matchingPresets = computed(() => filterMaterialProfiles(store.materialPresets, '', layer.value?.mode))
const activeMaterial = computed(() => matchingPresets.value.find(item => item.id === layer.value?.materialPresetId) ?? null)
const layerHasRaster = computed(() => store.designObjects.some(item => item.kind === 'raster' && item.layerId === layer.value?.id))
const layerHasVector = computed(() => store.designObjects.some(item => item.kind === 'vector' && item.layerId === layer.value?.id))
const cropPct = reactive({ x: 0, y: 0, width: 100, height: 100 })

watch(raster, value => {
  if (!value) return
  cropPct.x = Math.round(value.crop.x * 100); cropPct.y = Math.round(value.crop.y * 100)
  cropPct.width = Math.round(value.crop.width * 100); cropPct.height = Math.round(value.crop.height * 100)
}, { immediate: true })
watch(() => store.selectionRevision, () => { if (store.selectedIds.length) tab.value = 'object' })

function finishLayer() { store.commitHistory(); store.requestCanvasRender() }
function finishCustomLayer() { if (layer.value) store.unlinkLayerMaterial(layer.value.id); finishLayer() }
function objectCount(id: string) { return store.designObjects.filter(item => item.kind !== 'group' && item.layerId === id).length }
function modeLabel(mode: LayerMode) { return LAYER_OPERATIONS[mode].label }
function layerUsable(target: LayerSettings) { return selected.value.some(object => isLayerCompatible(object, target)) }
function densityChanged() { if (layer.value) layer.value.lineSpacing = 1 / Math.max(.5, layer.value.linesPerMm); finishLayer() }
function spacingChanged() { if (layer.value) layer.value.linesPerMm = 1 / Math.max(.05, layer.value.lineSpacing); finishLayer() }
function removeLayer() { if (layer.value && !store.removeLayer(layer.value.id)) store.addImportMessage('warning', 'A camada precisa estar vazia para ser excluída.') }
function selectLayerObjects() { if (layer.value) store.setSelection(store.designObjects.filter(item => item.kind !== 'group' && item.layerId === layer.value!.id).map(item => item.id)) }
function copyLayerSettings() { if (!layer.value) return; const { id: _id, color: _color, name: _name, materialPresetId: _material, ...settings } = cloneData(layer.value); layerClipboard.value = settings }
function pasteLayerSettings() { if (!layer.value || !layerClipboard.value) return; Object.assign(layer.value, cloneData(layerClipboard.value)); finishCustomLayer() }

function assignLayer(id: string) {
  if (!id) return
  const kinds = new Map(selected.value.map(object => [object.id, object.kind]))
  const result = store.assignSelectionToLayer(id)
  const ignoredRaster = result.ignoredIds.filter(item => kinds.get(item) === 'raster').length
  const ignoredVector = result.ignoredIds.filter(item => kinds.get(item) === 'vector').length
  const changed = result.changedIds.length
  const parts = [`${changed} ${changed === 1 ? 'objeto alterado' : 'objetos alterados'}`]
  if (ignoredRaster) parts.push(`${ignoredRaster} ${ignoredRaster === 1 ? 'imagem incompatível mantida' : 'imagens incompatíveis mantidas'}`)
  if (ignoredVector) parts.push(`${ignoredVector} ${ignoredVector === 1 ? 'vetor incompatível mantido' : 'vetores incompatíveis mantidos'}`)
  if (result.changedIds.length || result.ignoredIds.length) store.addImportMessage(result.ignoredIds.length ? 'warning' : 'success', `${parts.join('; ')}.`)
}

function rasterChanged() { if (!raster.value) return; invalidateRaster(raster.value); store.commitHistory(); store.requestCanvasRender() }
function applyCrop() {
  if (!raster.value) return
  const x = Math.max(0, Math.min(.99, cropPct.x / 100)), y = Math.max(0, Math.min(.99, cropPct.y / 100))
  raster.value.crop = { x, y, width: Math.max(.01, Math.min(1 - x, cropPct.width / 100)), height: Math.max(.01, Math.min(1 - y, cropPct.height / 100)) }
  rasterChanged()
}

function selectMaterial(id: string) {
  if (!layer.value || !store.applyMaterialToLayer(layer.value.id, id || null)) return
  store.addImportMessage('success', id ? 'Material aplicado à camada.' : 'A camada agora usa ajustes personalizados.')
}
function openNewMaterial() { if (store.materialLibraryStatus !== 'ready') return; editingPreset.value = null; materialDialogOpen.value = true }
function openEditMaterial() { if (store.materialLibraryStatus === 'ready' && activeMaterial.value) { editingPreset.value = activeMaterial.value; materialDialogOpen.value = true } }
function materialSaved(preset: MaterialPreset, created: boolean) {
  materialDialogOpen.value = false
  const action = layer.value?.materialPresetId === preset.id ? 'criado e aplicado à camada' : 'criado na biblioteca'
  store.addImportMessage('success', created ? `${preset.material} ${action}.` : `${preset.material} atualizado no cadastro. Reaplique para usar os novos valores.`)
}
function materialDeleted() {
  materialDialogOpen.value = false
  store.addImportMessage('success', 'Material excluído do cadastro; as camadas mantiveram seus valores.')
}
function machineChanged() { store.projectDirty = true; store.gcodeDirty = true; store.requestCanvasRender() }
function applyFirmware() {
  if (!props.firmwareSuggestion || !store.controllerProfile) return
  store.applyControllerProfile(store.controllerProfile)
  store.addImportMessage('warning', 'Valores do GRBL aplicados. A arte não foi redimensionada; ajuste-a à nova mesa e valide o G-code novamente.')
}
function refreshPorts() { emit('refreshPorts') }
</script>

<style scoped>
.inspector { height: 100%; display: flex; flex-direction: column; min-width: 0; background: var(--panel); border-left: 1px solid var(--border); color: var(--text); }
.scale-controls { display: flex; align-items: center; gap: 6px; }
.scale-fields { flex: 1; min-width: 0; }
.scale-reset { display: grid; place-items: center; flex: 0 0 28px; padding: 4px; }
.scale-error { margin: 4px 0; color: var(--danger); font-size: 12px; }
.tabs { height: 40px; display: grid; grid-template-columns: repeat(3, 1fr); border-bottom: 1px solid var(--border); }
.tabs button { border: 0; border-bottom: 2px solid transparent; border-radius: 0; background: transparent; }
.tabs button.active { color: var(--accent); border-bottom-color: var(--accent); background: var(--accent-soft); }
.content { margin: 0; border: 0; padding: 0; min-width: 0; flex: 1; overflow-y: auto; min-height: 0; }
section, details { padding: 12px; border-bottom: 1px solid var(--border); }
h3 { margin: 0 0 10px; font-size: 12px; color: var(--text-strong); letter-spacing: .5px; }
label { min-height: 34px; display: grid; grid-template-columns: minmax(88px, 1fr) minmax(90px, 1.2fr); align-items: center; gap: 8px; font-size: 12px; }
input, select, button { min-height: 28px; min-width: 0; border: 1px solid var(--border); border-radius: 4px; background: var(--surface); color: var(--text); font: inherit; font-size: 12px; padding: 4px 7px; }
button { cursor: pointer; }
button:hover { border-color: var(--accent); color: var(--accent); }
button.primary { background: var(--accent); color: #16110b; border-color: var(--accent); font-weight: 700; }
.wide { width: 100%; }
.vectorize { margin-bottom: 8px; }
.button-row, .button-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
.button-grid { grid-template-columns: repeat(3, 1fr); }
.button-grid button { padding: 3px; }
.crop-grid, .two-cols { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
.crop-grid label, .two-cols label { display: flex; flex-direction: column; align-items: stretch; gap: 3px; }
output { text-align: right; }
.unit-input, .inline { display: flex; align-items: center; min-width: 0; }
.unit-input input, .inline select { flex: 1; min-width: 0; }
.unit-input span { padding: 0 5px; font-size: 12px; color: var(--muted); }
.inline button { width: 30px; margin-left: 4px; }
.hint { color: var(--muted); font-size: 12px; margin: 4px 0; }
.setting-description { margin: 4px 0 10px; color: var(--muted); font-size: 12px; line-height: 1.5; }
.laser-default { grid-template-columns: 1fr; gap: 4px; margin-top: 5px; }
.empty { padding: 30px 15px; color: var(--muted); text-align: center; line-height: 1.7; font-size: 12px; }
.section-heading { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; }
.section-heading h3 { margin: 0; }
.section-heading > div { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 3px; }.section-heading button { width: auto; min-width: 28px; padding: 2px 5px; }
.layer-list { margin: 9px -6px -5px; display: grid; gap: 4px; }
.layer-row { display: grid; grid-template-columns: 24px 1fr 26px 26px; align-items: center; gap: 5px; padding: 5px; border: 1px solid transparent; border-radius: 4px; cursor: pointer; }
.layer-row.active { border-color: var(--accent); background: var(--accent-soft); }
.layer-row input[type=color] { width: 24px; padding: 1px; }
.layer-row button { padding: 0; border: 0; background: transparent; }
.layer-summary { display: grid; overflow: hidden; }
.layer-summary strong, .layer-summary span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.layer-summary span { font-size: 12px; color: var(--muted); }
summary { cursor: pointer; font-size: 12px; color: var(--text-strong); }
.details-body { padding-top: 8px; }
.profiles .section-heading { align-items: center; }
.profiles button:disabled { cursor: default; opacity: .5; }
.profile-select { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 6px; margin-top: 7px; }
.material-description { display: grid; gap: 3px; margin-top: 7px; padding: 8px; border-radius: 4px; background: var(--accent-soft); font-size: 12px; }
.material-description span { color: #526174; line-height: 1.35; white-space: pre-wrap; overflow-wrap: anywhere; }
.changed { color: #99420b; }
.warning-box { margin: 10px; border: 1px solid #bd7b21; border-radius: 4px; display: grid; gap: 7px; background: #bd7b2115; font-size: 12px; }
.jog-step { display: grid; grid-template-columns: auto repeat(3, 1fr); align-items: center; gap: 4px; margin-bottom: 10px; }
.jog-step span { margin-right: 6px; }
.jog-step button[aria-pressed="true"] { background: var(--accent-soft); border-color: var(--accent); color: #993f05; font-weight: 700; }
.jog {
  margin: 0; padding: 0; border: 0; display: grid; gap: 5px;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  grid-template-areas: ". up ." "left home right" ". down .";
}
.jog button { min-height: 34px; font-size: 14px; font-weight: 600; }
.jog .up { grid-area: up; }
.jog .left { grid-area: left; }
.jog .home { grid-area: home; display: grid; place-items: center; }
.jog .right { grid-area: right; }
.jog .down { grid-area: down; }
.jog button:disabled, .jog-step button:disabled { opacity: .55; color: var(--text); cursor: default; border-color: var(--border); }
</style>

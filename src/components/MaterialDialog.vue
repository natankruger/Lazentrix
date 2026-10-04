<template>
  <Teleport to="body">
    <div class="material-overlay" @mousedown.self="!busy && $emit('close')">
      <form class="material-dialog" role="dialog" aria-modal="true" aria-labelledby="material-title" :aria-busy="busy" novalidate @submit.prevent="save">
        <header>
          <div><h2 id="material-title">{{ preset ? 'Editar material' : 'Novo material' }}</h2><span>{{ modeLabel }} · disponível somente para este tipo de impressão</span></div>
          <button type="button" title="Fechar" :disabled="busy" @click="$emit('close')">×</button>
        </header>

        <fieldset :disabled="busy">
          <label>Nome <input ref="nameInput" v-model.trim="draft.material" maxlength="80" required /></label>
          <label class="description">Descrição <textarea v-model="draft.description" maxlength="500" rows="4" placeholder="Ex.: compensado de 3 mm, foco na superfície…" /></label>
          <label>Disparo do laser <select v-model="draft.laserMode" aria-describedby="material-laser-description"><option v-for="(laser, mode) in LASER_MODES" :key="mode" :value="mode">{{ laser.label }}</option></select></label>
          <p id="material-laser-description" class="laser-description">{{ laserModeDescription(draft.laserMode, draft.operation) }}</p>
          <template v-if="draft.laserMode === 'dynamic'">
            <label>Potência mínima <span class="unit"><input v-model.number="draft.minPowerPct" type="number" min="0" :max="draft.maxPowerPct" step="0.1" required /><i>%</i></span></label>
            <label>Potência máxima <span class="unit"><input v-model.number="draft.maxPowerPct" type="number" :min="draft.minPowerPct" max="100" step="0.1" required /><i>%</i></span></label>
            <div class="equivalent">Equivale a S{{ Math.round(draft.minPowerPct * store.machine.maxS / 100) }} a S{{ Math.round(draft.maxPowerPct * store.machine.maxS / 100) }} de S{{ store.machine.maxS }}</div>
          </template>
          <template v-else>
            <label>Potência <span class="unit"><input v-model.number="draft.maxPowerPct" type="number" min="0" max="100" step="0.1" required /><i>%</i></span></label>
            <div class="equivalent">Equivale a S{{ Math.round(draft.maxPowerPct * store.machine.maxS / 100) }} de S{{ store.machine.maxS }}</div>
          </template>
          <label>Velocidade <span class="unit"><input v-model.number="draft.feedRate" type="number" min="1" max="10000" step="1" required /><i>mm/min</i></span></label>
          <label>Passadas <input v-model.number="draft.passes" type="number" min="1" max="100" step="1" required /></label>

          <div v-if="errors.length" class="errors" role="alert"><span v-for="message in errors" :key="message">{{ message }}</span></div>
          <div v-if="confirmDelete" class="delete-confirm">
            <span>Excluir este material? As camadas manterão os valores atuais como “Personalizado”.</span>
            <div><button type="button" @click="confirmDelete = false">Cancelar</button><button type="button" class="danger" @click="remove">Confirmar exclusão</button></div>
          </div>
        </fieldset>

        <footer>
          <button v-if="preset && !confirmDelete" type="button" class="danger-link" :disabled="busy || store.materialLibraryStatus !== 'ready'" @click="confirmDelete = true">Excluir material</button><span v-else />
          <div><button type="button" :disabled="busy" @click="$emit('close')">Cancelar</button><button type="submit" class="primary" :disabled="busy || store.materialLibraryStatus !== 'ready'">{{ busy ? 'Salvando…' : preset ? 'Salvar alterações' : 'Criar e aplicar' }}</button></div>
        </footer>
      </form>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, reactive, ref } from 'vue'
import type { LayerSettings, MaterialPreset } from '@/types'
import { useAppStore, validateMaterialPresetDraft, type MaterialPresetDraft } from '@/stores/appStore'
import { LASER_MODES, LAYER_OPERATIONS, laserModeDescription } from '@/utils/laserMode'

const props = defineProps<{ layer: LayerSettings; preset?: MaterialPreset | null }>()
const emit = defineEmits<{ close: []; saved: [preset: MaterialPreset, created: boolean]; deleted: [presetId: string] }>()
const store = useAppStore()
const sourcePlateId = store.activePlateId, sourceRuntime = store.activeRuntime
const nameInput = ref<HTMLInputElement>()
const errors = ref<string[]>([])
const confirmDelete = ref(false)
const busy = ref(false)
const draft = reactive<MaterialPresetDraft>({
  id: props.preset?.id,
  material: props.preset?.material ?? '',
  description: props.preset?.description ?? '',
  operation: props.preset?.operation ?? props.layer.mode,
  laserMode: props.preset?.settings.laserMode ?? props.layer.laserMode,
  feedRate: props.preset?.settings.feedRate ?? props.layer.feedRate,
  minPowerPct: props.preset?.settings.minPowerPct ?? props.layer.minPowerPct,
  maxPowerPct: props.preset?.settings.maxPowerPct ?? props.layer.maxPowerPct,
  passes: props.preset?.settings.passes ?? props.layer.passes,
})
const modeLabel = computed(() => LAYER_OPERATIONS[draft.operation].label)

async function save() {
  if (busy.value || store.materialLibraryStatus !== 'ready') return
  errors.value = validateMaterialPresetDraft(draft)
  if (errors.value.length) return
  busy.value = true
  try {
    if (store.activePlateId !== sourcePlateId || store.activeRuntime !== sourceRuntime) throw new Error('A mesa mudou. Abra o material novamente.')
    const created = !draft.id
    const saved = await store.saveMaterialPreset(draft, props.layer.id)
    emit('saved', saved, created)
  } catch (error) {
    errors.value = [error instanceof Error ? error.message : String(error)]
  } finally { busy.value = false }
}

async function remove() {
  if (!props.preset || busy.value || store.materialLibraryStatus !== 'ready') return
  busy.value = true
  try {
    if (await store.deleteMaterialPreset(props.preset.id)) emit('deleted', props.preset.id)
  } catch (error) { errors.value = [error instanceof Error ? error.message : String(error)] }
  finally { busy.value = false }
}

onMounted(() => nextTick(() => nameInput.value?.focus()))
</script>

<style scoped>
.material-overlay { position: fixed; inset: 0; z-index: 70; display: grid; place-items: center; padding: 18px; background: #0f172acc; }
.material-dialog { width: min(540px, 96vw); max-height: 94vh; display: grid; grid-template-rows: auto minmax(0, 1fr) auto; overflow: hidden; border: 1px solid var(--border); border-radius: 8px; background: var(--panel); color: var(--text); box-shadow: 0 18px 55px #0006; }
header, footer { min-height: 60px; padding: 11px 14px; display: flex; align-items: center; justify-content: space-between; gap: 12px; }header { border-bottom: 1px solid var(--border); }footer { border-top: 1px solid var(--border); }
header > div { display: grid; gap: 3px; }h2 { margin: 0; color: var(--text-strong); font-size: 17px; }header span { color: var(--muted); font-size: 12px; }header > button { width: 32px; font-size: 20px; }
fieldset { overflow-y: auto; padding: 14px; margin: 0; border: 0; min-width: 0; }label { min-height: 44px; display: grid; grid-template-columns: 130px minmax(0, 1fr); align-items: center; gap: 10px; font-size: 12px; }.description { align-items: start; padding-top: 7px; }
input, textarea, select, button { min-height: 32px; min-width: 0; border: 1px solid var(--border); border-radius: 4px; background: var(--surface); color: var(--text); font: inherit; font-size: 12px; padding: 5px 8px; }textarea { width: 100%; resize: vertical; line-height: 1.4; }button { cursor: pointer; }button:hover { border-color: var(--accent); color: var(--accent); }
.laser-description { margin: 0 0 8px; color: var(--muted); font-size: 12px; line-height: 1.5; }
.unit { display: flex; align-items: center; }.unit input { flex: 1; }.unit i { padding-left: 7px; color: var(--muted); font-style: normal; }.equivalent { margin: -3px 0 4px 140px; color: var(--muted); font-size: 12px; }
.errors { display: grid; gap: 3px; margin-top: 9px; padding: 9px 10px; border-left: 3px solid var(--danger); background: #c9373710; color: var(--danger); font-size: 12px; }
.delete-confirm { display: grid; gap: 9px; margin-top: 10px; padding: 10px; border: 1px solid #dc8b8b; border-radius: 5px; background: #c9373710; font-size: 12px; }.delete-confirm div, footer div { display: flex; justify-content: flex-end; gap: 7px; }
.primary { background: var(--accent); border-color: var(--accent); color: #21140b; font-weight: 700; }.danger, .danger-link { color: var(--danger); border-color: #dc8b8b; }.danger-link { border-color: transparent; background: transparent; }
@media (max-width: 560px) { label { grid-template-columns: 1fr; gap: 4px; padding-block: 4px; }.equivalent { margin-left: 0; }footer { align-items: flex-end; } }
</style>

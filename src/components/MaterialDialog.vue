<template>
  <Teleport to="body">
    <dialog ref="dialog" v-execution-host role="dialog" aria-modal="true" aria-labelledby="material-title" @cancel.prevent="cancel">
      <form class="material-dialog" :aria-busy="busy" novalidate @submit.prevent="save">
        <header>
          <div><h2 id="material-title">{{ duplicate ? 'Duplicar perfil' : preset ? 'Editar perfil' : 'Novo perfil de material' }}</h2>
            <span>{{ layer && !preset ? 'Os ajustes serão aplicados à camada atual.' : 'As camadas existentes mantêm seus ajustes.' }}</span>
          </div>
          <button type="button" aria-label="Fechar formulário" :disabled="busy" @click="cancel">×</button>
        </header>

        <fieldset :disabled="busy">
          <label>Nome <input ref="nameInput" v-model="draft.material" maxlength="80" placeholder="Ex. MDF natural" required /></label>
          <label>Operação
            <select v-model="draft.operation" :disabled="!!preset || !!layer">
              <option v-for="(item, mode) in LAYER_OPERATIONS" :key="mode" :value="mode">{{ item.label }}</option>
            </select>
          </label>
          <label>Espessura <span class="unit"><input :value="draft.thicknessMm" type="number" min="0" step="any" placeholder="Opcional" @input="setThickness" /><i>mm</i></span></label>
          <label class="description">Descrição <textarea v-model="draft.description" maxlength="500" rows="2" placeholder="Anotações sobre o material e o resultado…" /></label>
          <label>Disparo do laser <select v-model="draft.laserMode" aria-describedby="material-laser-description">
            <option v-if="preset && !preset.settings.laserMode" value="inherit">Manter o disparo da camada</option>
            <option v-for="(laser, mode) in LASER_MODES" :key="mode" :value="mode">{{ laser.label }}</option>
          </select></label>
          <p id="material-laser-description" class="laser-description">{{ draft.laserMode === 'inherit' ? 'Este perfil antigo mantém o disparo escolhido na camada.' : laserModeDescription(draft.laserMode, draft.operation) }}</p>
          <template v-if="draft.laserMode !== 'constant'">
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

          <div v-if="errors.length" ref="errorBox" class="errors" role="alert"><span v-for="message in errors" :key="message">{{ message }}</span></div>
          <div v-if="confirmDelete" ref="deleteBox" class="delete-confirm">
            <span>Excluir este material? As camadas manterão os valores atuais como “Personalizado”.</span>
            <div><button type="button" @click="confirmDelete = false">Cancelar</button><button type="button" class="danger" @click="remove">Confirmar exclusão</button></div>
          </div>
        </fieldset>

        <footer>
          <button v-if="layer && preset && !confirmDelete" type="button" class="danger-link" :disabled="busy || store.materialLibraryStatus !== 'ready'" @click="confirmDelete = true">Excluir perfil</button><span v-else />
          <div><button type="button" :disabled="busy" @click="cancel">Cancelar</button><button type="submit" class="primary" :disabled="busy || confirmDelete || store.materialLibraryStatus !== 'ready'">{{ busy ? 'Salvando…' : duplicate ? 'Criar cópia' : preset ? 'Salvar alterações' : layer ? 'Criar e aplicar' : 'Criar perfil' }}</button></div>
        </footer>
      </form>
    </dialog>
  </Teleport>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { vExecutionHost } from '@/composables/executionHost'
import type { LayerMode, LayerSettings, MaterialPreset } from '@/types'
import { createLayer, useAppStore, validateMaterialPresetDraft, type MaterialPresetDraft } from '@/stores/appStore'
import { LASER_MODES, LAYER_OPERATIONS, laserModeDescription } from '@/utils/laserMode'

const props = defineProps<{ layer?: LayerSettings; preset?: MaterialPreset | null; duplicate?: boolean; initialOperation?: LayerMode }>()
const emit = defineEmits<{ close: []; saved: [preset: MaterialPreset, created: boolean]; deleted: [presetId: string] }>()
const store = useAppStore()
const sourcePlateId = store.activePlateId, sourceRuntime = store.activeRuntime
const dialog = ref<HTMLDialogElement>()
const nameInput = ref<HTMLInputElement>()
const errorBox = ref<HTMLElement>()
const deleteBox = ref<HTMLElement>()
const errors = ref<string[]>([])
const confirmDelete = ref(false)
const busy = ref(false)
const operation = props.preset?.operation ?? props.layer?.mode ?? props.initialOperation ?? 'image'
const settings = props.preset?.settings ?? props.layer ?? createLayer(operation, undefined, 0, store.machine.laserMode)
const draft = reactive<MaterialPresetDraft>({
  id: props.duplicate ? undefined : props.preset?.id,
  duplicateOf: props.duplicate ? props.preset?.id : undefined,
  material: props.duplicate && props.preset ? props.preset.material.slice(0, 72) + ' (cópia)' : props.preset?.material ?? '',
  thicknessMm: props.preset?.thicknessMm ?? null,
  description: props.preset?.description ?? '',
  operation, laserMode: settings.laserMode ?? 'inherit', feedRate: settings.feedRate,
  minPowerPct: settings.minPowerPct, maxPowerPct: settings.maxPowerPct, passes: settings.passes,
})

function setThickness(event: Event) {
  const input = event.target as HTMLInputElement
  draft.thicknessMm = input.value === '' && !input.validity.badInput ? null : input.valueAsNumber
}

function cancel() {
  if (busy.value) return
  if (confirmDelete.value) confirmDelete.value = false
  else emit('close')
}

async function save() {
  if (busy.value || confirmDelete.value || store.materialLibraryStatus !== 'ready') return
  errors.value = validateMaterialPresetDraft(draft)
  if (errors.value.length) return
  busy.value = true
  try {
    if (store.activePlateId !== sourcePlateId || store.activeRuntime !== sourceRuntime) throw new Error('A mesa mudou. Abra o material novamente.')
    const created = !draft.id
    const saved = await store.saveMaterialPreset(draft, props.layer?.id)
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

watch([errors, confirmDelete], () => {
  const target = confirmDelete.value ? deleteBox.value : errorBox.value
  target?.scrollIntoView({ block: 'nearest' })
}, { flush: 'post' })
onMounted(() => { dialog.value?.showModal(); nameInput.value?.select() })
onBeforeUnmount(() => dialog.value?.close())
</script>

<style scoped>
dialog { bottom: var(--execution-height); padding: 0; border: 0; border-radius: 9px; max-width: 96vw; max-height: 96vh; box-shadow: 0 18px 55px #0003; }
dialog::backdrop { background: #0f172a80; }
button:disabled { cursor: default; opacity: .55; }
.material-dialog { width: min(540px, 96vw); max-height: min(94vh, calc(100vh - var(--execution-height) - 24px)); display: grid; grid-template-rows: auto minmax(0, 1fr) auto; overflow: hidden; border: 1px solid var(--border); border-radius: 8px; background: var(--panel); color: var(--text); box-shadow: 0 18px 55px #0006; }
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

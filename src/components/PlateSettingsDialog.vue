<template>
  <Teleport to="body">
    <div class="plate-settings-overlay" @click.self="$emit('close')" @keydown="onKey">
      <form ref="form" class="plate-settings" v-execution-host role="dialog" aria-modal="true" aria-labelledby="plate-settings-title" tabindex="-1" @submit.prevent="save">
        <header><div><h2 id="plate-settings-title">Configurar mesa</h2><span>{{ plate?.name }}</span></div><button type="button" aria-label="Fechar configurações" @click="$emit('close')">×</button></header>
        <fieldset :disabled="locked || !plate">
          <label>Material da mesa <input ref="nameInput" v-model="draft.name" maxlength="80" /></label>
          <label>Formato <select v-model="format" @change="changeFormat"><option value="custom">Personalizado</option><option value="portrait">A4 retrato</option><option value="landscape">A4 paisagem</option></select></label>
          <div class="columns">
            <label>Largura (mm) <input v-model.number="draft.widthMm" type="number" min="0.1" step="any" required @input="format = 'custom'" /></label>
            <label>Altura (mm) <input v-model.number="draft.heightMm" type="number" min="0.1" step="any" required @input="format = 'custom'" /></label>
            <label>X (mm) <input v-model.number="draft.x" type="number" step="any" required /></label>
            <label>Y (mm) <input v-model.number="draft.y" type="number" step="any" required /></label>
          </div>
        </fieldset>
        <p>Posição do canto superior esquerdo do material em relação à máquina. Estas medidas não movem nem redimensionam os desenhos.</p>
        <p v-if="locked" class="notice">Mesa em execução: as configurações estão disponíveis somente para consulta.</p>
        <p v-if="error" class="error" role="alert">{{ error }}</p>
        <footer><button type="button" @click="$emit('close')">{{ locked ? 'Fechar' : 'Cancelar' }}</button><button class="primary" type="submit" :disabled="locked || !plate">Salvar</button></footer>
      </form>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import { vExecutionHost } from '@/composables/executionHost'
import { cloneData, useAppStore } from '@/stores/appStore'
const props = defineProps<{ plateId: string }>()
const emit = defineEmits<{ close: [] }>()
const store = useAppStore()
const plate = computed(() => store.plates.find(p => p.id === props.plateId))
const runtime = store.plateRuntimes[props.plateId]
const revision = runtime?.revision
const draft = reactive(cloneData(plate.value!.material))
const locked = computed(() => store.runningJob?.plateId === props.plateId)
const format = ref(draft.widthMm === 210 && draft.heightMm === 297 ? 'portrait' : draft.widthMm === 297 && draft.heightMm === 210 ? 'landscape' : 'custom')
const form = ref<HTMLFormElement>(), nameInput = ref<HTMLInputElement>()
const error = ref('')
const previousFocus = document.activeElement as HTMLElement | null
function changeFormat() {
  if (format.value === 'custom') return
  draft.widthMm = format.value === 'portrait' ? 210 : 297
  draft.heightMm = format.value === 'portrait' ? 297 : 210
}
function save() {
  try {
    if (!plate.value || store.plateRuntimes[props.plateId] !== runtime) throw new Error('Esta mesa não está mais disponível.')
    store.updatePlateMaterial(draft, props.plateId, revision)
    emit('close')
  } catch (reason) { error.value = reason instanceof Error ? reason.message : String(reason) }
}
function onKey(event: KeyboardEvent) {
  if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); emit('close'); return }
  if (event.key !== 'Tab') return
  const items = Array.from(form.value?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled)') ?? []).filter(el => !el.matches(':disabled'))
  const first = items[0], last = items[items.length - 1]
  if (event.shiftKey && (document.activeElement === first || document.activeElement === form.value)) { event.preventDefault(); last?.focus() }
  else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus() }
}
onMounted(async () => { await nextTick(); if (locked.value) form.value?.focus(); else nameInput.value?.focus() })
onBeforeUnmount(() => { if (previousFocus?.isConnected) previousFocus.focus() })
</script>

<style scoped>
.plate-settings-overlay { position: fixed; inset: 0 0 var(--execution-height); z-index: 70; display: grid; place-items: center; padding: 20px; background: #0f172a99; }
.plate-settings { width: min(460px, 94vw); max-height: min(90vh, calc(100vh - var(--execution-height) - 40px)); overflow-y: auto; color: var(--text); background: var(--panel); border: 1px solid var(--border); border-radius: 10px; box-shadow: 0 15px 50px #0004; }
header { display: flex; justify-content: space-between; align-items: center; padding: 18px 22px; border-bottom: 1px solid var(--border); }
h2 { margin: 0 0 4px; font-size: 17px; color: var(--text-strong); } header span { font-size: 12px; color: var(--muted); }
header button { font-size: 20px; background: none; border: 0; }
fieldset { padding: 18px 22px 0; margin: 0; border: 0; min-width: 0; }
label { display: grid; gap: 6px; margin-bottom: 14px; font-size: 12px; } .columns { display: grid; grid-template-columns: 1fr 1fr; gap: 0 14px; }
input, select, button { min-width: 0; padding: 8px 10px; color: var(--text); background: var(--surface); border: 1px solid var(--border); border-radius: 5px; font: inherit; font-size: 13px; }
button { cursor: pointer; } button:disabled { cursor: default; opacity: .45; } button:focus-visible { outline: 2px solid var(--accent); }
p { padding: 0 22px; margin: 0 0 14px; font-size: 12px; line-height: 1.5; color: var(--muted); } .error { color: var(--danger); } .notice { color: var(--accent); }
footer { display: flex; justify-content: flex-end; gap: 8px; padding: 14px 22px; border-top: 1px solid var(--border); }
.primary { background: var(--accent); color: #21140b; border-color: var(--accent); font-weight: 600; }
</style>

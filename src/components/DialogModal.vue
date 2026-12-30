<template>
  <Teleport to="body">
    <div class="dialog-overlay" @mousedown.self="$emit('cancel')">
      <form v-if="dialog.kind === 'prompt'" class="dialog" v-execution-host role="dialog" aria-modal="true" aria-labelledby="dialog-title" @keydown.esc.prevent="$emit('cancel')" @submit.prevent="$emit('resolve', draft)">
        <header><h2 id="dialog-title">{{ dialog.title }}</h2></header>
        <main>
          <p v-if="dialog.message">{{ dialog.message }}</p>
          <label class="dialog-field"><span>{{ dialog.label }}</span><input ref="inputRef" v-model="draft" :placeholder="dialog.placeholder" :maxlength="dialog.maxLength ?? 80" /></label>
        </main>
        <footer><button ref="cancelRef" type="button" @click="$emit('cancel')">{{ dialog.cancelLabel ?? 'Cancelar' }}</button><button type="submit" class="primary">{{ dialog.confirmLabel ?? 'Confirmar' }}</button></footer>
      </form>

      <section v-else class="dialog" v-execution-host role="dialog" aria-modal="true" aria-labelledby="dialog-title" @keydown.esc.prevent="$emit('cancel')">
        <header><h2 id="dialog-title">{{ dialog.title }}</h2></header>
        <main><p v-if="dialog.message">{{ dialog.message }}</p></main>
        <footer><button ref="cancelRef" type="button" @click="$emit('cancel')">{{ dialog.cancelLabel ?? 'Cancelar' }}</button><button type="button" class="primary" @click="$emit('resolve', true)">{{ dialog.confirmLabel ?? 'Confirmar' }}</button></footer>
      </section>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { nextTick, onMounted, ref } from 'vue'
import { vExecutionHost } from '@/composables/executionHost'
import type { ActiveDialog } from '@/composables/useDialog'

const props = defineProps<{ dialog: ActiveDialog }>()
defineEmits<{ resolve: [value: boolean | string]; cancel: [] }>()

const inputRef = ref<HTMLInputElement>()
const cancelRef = ref<HTMLButtonElement>()
const draft = ref(props.dialog.kind === 'prompt' ? props.dialog.value : '')

onMounted(() => nextTick(() => {
  if (props.dialog.kind === 'prompt') {
    inputRef.value?.focus()
    inputRef.value?.select()
  } else cancelRef.value?.focus()
}))
</script>

<style scoped>
.dialog-overlay { position: fixed; inset: 0 0 var(--execution-height); z-index: 80; display: grid; place-items: center; padding: 18px; background: #0f172acc; }
.dialog { width: min(460px, 96vw); max-height: calc(100vh - var(--execution-height) - 36px); overflow: auto; border: 1px solid var(--border); border-radius: 8px; background: var(--panel); color: var(--text); box-shadow: 0 18px 55px #0006; }
header, footer { min-height: 58px; padding: 11px 14px; display: flex; align-items: center; }header { border-bottom: 1px solid var(--border); }footer { justify-content: flex-end; gap: 8px; border-top: 1px solid var(--border); }h2 { margin: 0; color: var(--text-strong); font-size: 17px; }
main { padding: 15px 14px; }p { margin: 0; color: var(--text); line-height: 1.5; white-space: pre-line; }.dialog-field { display: grid; gap: 6px; margin-top: 13px; color: var(--text-strong); font-size: 12px; font-weight: 600; }.dialog-field input, button { min-height: 32px; border: 1px solid var(--border); border-radius: 4px; background: var(--surface); color: var(--text); font: inherit; font-size: 12px; padding: 5px 8px; }button { cursor: pointer; }button:hover { border-color: var(--accent); color: var(--accent); }.primary { background: var(--accent); border-color: var(--accent); color: #21140b; font-weight: 700; }.primary:hover { border-color: #bd5612; color: #21140b; }
</style>

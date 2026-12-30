<template>
  <Teleport to="body">
    <div class="transfer-overlay" @click.self="$emit('close')" @keydown.esc="$emit('close')">
      <form class="transfer-dialog" v-execution-host role="dialog" aria-modal="true" aria-labelledby="transfer-title" @submit.prevent="apply">
        <h3 id="transfer-title">{{ move ? 'Mover' : 'Copiar' }} para outra mesa</h3>
        <label>Destino <select v-model="destinationId" autofocus required><option value="" disabled>Selecione uma mesa</option><option v-for="plate in destinations" :key="plate.id" :value="plate.id">{{ plate.name }}</option></select></label>
        <p v-if="move">Mover reinicia os históricos de Desfazer das duas mesas. As posições e configurações dos objetos serão preservadas.</p>
        <p v-else>A cópia mantém posições e configurações. Você poderá desfazer na mesa de destino.</p>
        <p v-if="!destinations.length">Crie outra mesa para transferir os objetos.</p>
        <p v-if="error" role="alert">{{ error }}</p>
        <footer><button type="button" @click="$emit('close')">Cancelar</button><button :disabled="!destinationId" type="submit">{{ move ? 'Mover e reiniciar históricos' : 'Copiar' }}</button></footer>
      </form>
    </div>
  </Teleport>
</template>
<script setup lang="ts">
import { computed, ref } from 'vue'
import { vExecutionHost } from '@/composables/executionHost'
import { useAppStore } from '@/stores/appStore'
const props = defineProps<{ move: boolean }>()
const emit = defineEmits<{ close: [] }>()
const store = useAppStore()
const sourceId = store.activePlateId, selected = [...store.selectedIds]
const sourceRevision = store.activeRuntime.revision
const destinations = computed(() => store.plates.filter(p => p.id !== sourceId && p.id !== store.runningJob?.plateId))
const destinationId = ref(destinations.value[0]?.id ?? '')
const error = ref('')
function apply() {
  try {
    if (store.plateRuntimes[sourceId]?.revision !== sourceRevision) throw new Error('A seleção mudou. Abra a transferência novamente.')
    store.transferObjects(destinationId.value, props.move, sourceId, selected)
    emit('close')
  } catch (reason) { error.value = reason instanceof Error ? reason.message : String(reason) }
}
</script>
<style scoped>
.transfer-overlay { position: fixed; inset: 0 0 var(--execution-height); z-index: 75; display: grid; place-items: center; background: #0f172aaa; }
.transfer-dialog { width: min(430px, 90vw); max-height: calc(100vh - var(--execution-height) - 36px); overflow: auto; background: var(--panel); color: var(--text); border: 1px solid var(--border); border-radius: 8px; }
label { display: grid; gap: 8px; } p { font-size: 13px; line-height: 1.5; } footer { display: flex; justify-content: flex-end; gap: 8px; margin-top: 20px; }
button, select { background: var(--surface); color: var(--text); border: 1px solid var(--border); padding: 8px; border-radius: 4px; }
</style>

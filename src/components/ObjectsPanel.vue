<template>
  <aside class="objects-panel">
    <div class="panel-title">
      <span>OBJETOS</span>
      <output class="object-count" aria-label="Objetos nesta mesa" title="Quantidade de objetos, sem contar os grupos">{{ objectCount }}</output>
    </div>

    <div v-if="!objectCount" class="empty">
      <strong>Nenhum objeto nesta mesa.</strong>
      <span v-if="store.canEditActivePlate">Arraste arquivos para a mesa ou use <b>Importar arte</b>.</span>
    </div>

    <div v-else class="object-list">
      <div
        v-for="row in rows"
        :key="row.object.id"
        class="object-row"
        :class="{ selected: store.selectedIds.includes(row.object.id), group: row.object.kind === 'group' }"
        :style="{ paddingLeft: `${8 + row.depth * 16}px` }"
        :draggable="store.canEditActivePlate"
        @dragstart="dragId = row.object.id"
        @dragover.prevent
        @drop="dropOn(row.object.id)"
        @click="select(row.object.id, $event)"
        @dblclick="rename(row.object.id)"
      >
        <span class="kind">{{ row.object.kind === 'group' ? '▾' : row.object.kind === 'raster' ? '▧' : '◇' }}</span>
        <span v-if="row.object.kind !== 'group'" class="swatch" :style="{ background: layerColor(row.object.layerId) }" />
        <span class="name" :title="row.object.name">{{ row.object.name }} <small v-if="row.object.kind === 'raster' && row.object.referenceOnly">Referência</small></span>
        <button :disabled="!store.canEditActivePlate" title="Mostrar/ocultar" @click.stop="toggleVisible(row.object.id)">{{ row.object.visible ? '◉' : '○' }}</button>
        <button :disabled="!store.canEditActivePlate" title="Bloquear/desbloquear" @click.stop="toggleLocked(row.object.id)">{{ row.object.locked ? '🔒' : '⌁' }}</button>
      </div>
    </div>

    <div v-if="objectCount" class="object-actions">
      <button :disabled="!store.canEditActivePlate || !store.selectedIds.length" title="Duplicar" @click="$emit('duplicate')">Duplicar</button>
      <button :disabled="!store.canEditActivePlate || store.selectedLeafIds.length < 2" title="Agrupar" @click="store.groupSelection()">Agrupar</button>
      <button :disabled="!store.canEditActivePlate || !canUngroup" title="Desagrupar" @click="store.ungroupSelection()">Desagrupar</button>
      <button class="danger" :disabled="!store.canEditActivePlate || !store.selectedIds.length" title="Excluir" @click="$emit('delete')">Excluir</button>
      <button :disabled="!store.canEditActivePlate || !store.selectedIds.length || store.plates.length < 2" @click="transferMode = 'copy'">Copiar para mesa…</button>
      <button :disabled="!store.canEditActivePlate || !store.selectedIds.length || store.plates.length < 2" @click="transferMode = 'move'">Mover para mesa…</button>
    </div>
    <TransferObjectsDialog v-if="transferMode" :move="transferMode === 'move'" @close="transferMode = null" />
  </aside>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useAppStore } from '@/stores/appStore'
import { useDialog } from '@/composables/useDialog'
import TransferObjectsDialog from '@/components/TransferObjectsDialog.vue'
import type { DesignObject } from '@/types'

defineEmits<{ duplicate: []; delete: [] }>()
const store = useAppStore()
const { prompt: promptDialog } = useDialog()
const transferMode = ref<'copy' | 'move' | null>(null)
watch(() => store.activePlateId, () => { transferMode.value = null; lastSelectedIndex.value = -1; dragId.value = '' })
const dragId = ref('')
const lastSelectedIndex = ref(-1)
const objectCount = computed(() => store.designObjects.filter(object => object.kind !== 'group').length)

const rows = computed(() => {
  const result: Array<{ object: DesignObject; depth: number }> = []
  const visit = (object: DesignObject, depth: number) => {
    result.push({ object, depth })
    if (object.kind === 'group') object.childIds.map(store.getObject).filter(Boolean).forEach(child => visit(child!, depth + 1))
  }
  store.designObjects.filter(object => !object.parentId).forEach(object => visit(object, 0))
  return result
})

const canUngroup = computed(() => store.selectedIds.some(id => {
  const object = store.getObject(id)
  return object?.kind === 'group' || !!object?.parentId
}))

function layerColor(id: string) { return store.layers.find(layer => layer.id === id)?.color ?? '#777' }

function select(id: string, event: MouseEvent) {
  const index = rows.value.findIndex(row => row.object.id === id)
  if (event.shiftKey && lastSelectedIndex.value >= 0) {
    const [start, end] = [lastSelectedIndex.value, index].sort((a, b) => a - b)
    store.setSelection(rows.value.slice(start, end + 1).map(row => row.object.id))
  } else if (event.ctrlKey || event.metaKey) {
    store.setSelection(store.selectedIds.includes(id) ? store.selectedIds.filter(item => item !== id) : [...store.selectedIds, id])
  } else store.setSelection([id])
  lastSelectedIndex.value = index
}

async function rename(id: string) {
  if (!store.canEditActivePlate) return
  const plateId = store.activePlateId
  const object = store.getObject(id)
  if (!object) return
  const name = (await promptDialog({
    title: 'Renomear objeto',
    label: 'Nome do objeto',
    value: object.name,
    confirmLabel: 'Renomear',
  }))?.trim()
  if (store.activePlateId !== plateId || !store.canEditActivePlate || !name || name === object.name) return
  object.name = name
  store.commitHistory()
}

function toggleVisible(id: string) {
  if (!store.canEditActivePlate) return
  const object = store.getObject(id)
  if (!object) return
  const value = !object.visible
  const apply = (targetId: string) => {
    const target = store.getObject(targetId)
    if (!target) return
    target.visible = value
    if (target.kind === 'group') target.childIds.forEach(apply)
  }
  apply(id)
  store.commitHistory()
  store.requestCanvasRender()
}

function toggleLocked(id: string) {
  if (!store.canEditActivePlate) return
  const object = store.getObject(id)
  if (!object) return
  const value = !object.locked
  const apply = (targetId: string) => {
    const target = store.getObject(targetId)
    if (!target) return
    target.locked = value
    if (target.kind === 'group') target.childIds.forEach(apply)
  }
  apply(id)
  store.commitHistory()
  store.requestCanvasRender()
}

function dropOn(targetId: string) {
  if (!store.canEditActivePlate) return
  if (!dragId.value || dragId.value === targetId) return
  const from = store.designObjects.findIndex(object => object.id === dragId.value)
  const to = store.designObjects.findIndex(object => object.id === targetId)
  if (from < 0 || to < 0) return
  const [object] = store.designObjects.splice(from, 1)
  store.designObjects.splice(to, 0, object)
  store.commitHistory()
  store.requestCanvasRender()
}
</script>

<style scoped>
.objects-panel { height: 100%; display: flex; flex-direction: column; background: var(--panel); border-right: 1px solid var(--border); color: var(--text); min-width: 0; }
.panel-title { height: 40px; padding: 0 10px; display: flex; align-items: center; justify-content: space-between; font-weight: 700; font-size: 12px; border-bottom: 1px solid var(--border); }
button { min-height: 28px; border: 1px solid var(--border); border-radius: 4px; background: var(--surface); color: var(--text); font: inherit; font-size: 12px; cursor: pointer; }
button:hover:not(:disabled) { border-color: var(--accent); color: var(--accent); }
button:disabled { opacity: .38; cursor: default; }
.object-count { min-width: 24px; padding: 2px 7px; border-radius: 10px; background: #e5ebf1; color: #475569; text-align: center; font-variant-numeric: tabular-nums; }
.empty { display: grid; gap: 6px; padding: 28px 14px; color: #526174; text-align: center; font-size: 12px; line-height: 1.5; text-wrap: balance; }
.empty strong, .empty b { color: var(--text); font-weight: 600; }
.object-list { flex: 1; overflow: auto; padding: 6px; }
.object-row { height: 34px; display: flex; align-items: center; gap: 6px; border-radius: 4px; cursor: default; font-size: 12px; border: 1px solid transparent; }
.object-row:hover { background: var(--surface); }
.object-row.selected { background: var(--accent-soft); border-color: var(--accent); }
.kind { width: 14px; color: var(--muted); }
.swatch { width: 9px; height: 9px; border-radius: 50%; flex: 0 0 auto; }
.name { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; flex: 1; }
.name small { margin-left: 4px; color: var(--accent); font-size: 10px; }
.object-row button { width: 26px; min-height: 24px; border: 0; background: transparent; padding: 0; }
.object-actions { padding: 8px; border-top: 1px solid var(--border); display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
.danger { color: var(--danger); }
</style>

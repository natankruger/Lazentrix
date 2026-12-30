<template>
  <div class="plate-bar" @dragover.prevent @drop.stop.prevent>
    <div ref="list" class="plate-list" role="tablist" aria-label="Mesas do projeto" :style="{ flexBasis: `${store.plates.length * 200}px` }" @keydown="navigate">
      <div v-for="plate in store.plates" :key="plate.id" class="plate-tab" :class="{ active: plate.id === store.activePlateId, dragging: dragId === plate.id, 'drop-target': dropId === plate.id }" role="presentation"
        draggable="true" @dragstart="startDrag($event, plate.id)" @dragend="endDrag" @dragover.stop.prevent="dropId = plate.id" @drop.stop.prevent="drop(plate.id)"
        @contextmenu.prevent="openMenu($event, plate.id)" @keydown.shift.f10.prevent.stop="openMenu($event, plate.id)">
        <button :id="`plate-tab-${plate.id}`" class="tab-select" role="tab" aria-controls="plate-editor" :aria-selected="plate.id === store.activePlateId" :tabindex="plate.id === store.activePlateId ? 0 : -1" :title="plate.name" @click="select(plate.id)" @dblclick="rename(plate.id)">
          <span class="tab-icon" :class="{ running: store.runningJob?.plateId === plate.id }" :aria-label="store.runningJob?.plateId === plate.id ? 'Em execução' : undefined">{{ store.runningJob?.plateId === plate.id ? '▶' : '▱' }}</span>
          <span class="tab-name">{{ plate.name }}</span>
        </button>
        <button class="tab-close" :disabled="store.plates.length === 1 || store.runningJob?.plateId === plate.id" :aria-label="`Excluir mesa ${plate.name}`" :title="`Excluir mesa ${plate.name}`" @click.stop="remove(plate.id)" @mousedown.stop @dragstart.prevent>×</button>
      </div>
    </div>
    <button class="add-plate" title="Criar mesa" aria-label="Criar mesa" @click="store.createPlate()">＋</button>
    <Teleport to="body">
      <div v-if="context && contextPlate" class="menu-backdrop" @pointerdown.self="closeMenu()" @contextmenu.prevent.self="closeMenu()">
        <div ref="menu" class="plate-context-menu" role="menu" :aria-label="`Opções de ${contextPlate.name}`" :style="{ left: `${context.x}px`, top: `${context.y}px` }" @keydown="menuKey">
          <button role="menuitem" @click="configure(context.id)">Configurar mesa…</button>
          <button role="menuitem" :disabled="contextLocked" @click="rename(context.id)">Renomear…</button>
          <button role="menuitem" @click="duplicate(context.id)">Duplicar</button>
          <div class="menu-divider" role="separator" />
          <button role="menuitem" :disabled="contextIndex === 0" @click="reorder(context.id, -1)">Mover à esquerda</button>
          <button role="menuitem" :disabled="contextIndex === store.plates.length - 1" @click="reorder(context.id, 1)">Mover à direita</button>
          <div class="menu-divider" role="separator" />
          <button role="menuitem" :disabled="store.plates.length === 1 || contextLocked" @click="remove(context.id)">Excluir mesa…</button>
        </div>
      </div>
    </Teleport>
    <PlateSettingsDialog v-if="settingsId" :key="settingsId" :plate-id="settingsId" @close="settingsId = null" />
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useAppStore } from '@/stores/appStore'
import { useDialog } from '@/composables/useDialog'
import PlateSettingsDialog from './PlateSettingsDialog.vue'
const store = useAppStore()
const dialog = useDialog()
const list = ref<HTMLElement>()
const menu = ref<HTMLElement>()
const settingsId = ref<string | null>(null)
const context = ref<{ id: string; x: number; y: number } | null>(null)
const contextPlate = computed(() => store.plates.find(p => p.id === context.value?.id))
const contextLocked = computed(() => store.runningJob?.plateId === context.value?.id)
const contextIndex = computed(() => store.plates.findIndex(p => p.id === context.value?.id))
const dragId = ref(''), dropId = ref('')
let menuTrigger: HTMLElement | null = null
function closeMenu(restoreFocus = true) {
  context.value = null
  if (restoreFocus) menuTrigger?.focus()
}
async function openMenu(event: MouseEvent | KeyboardEvent, id: string) {
  const target = event.currentTarget as HTMLElement
  menuTrigger = target.querySelector<HTMLElement>('[role="tab"]')
  const bounds = target.getBoundingClientRect()
  context.value = { id, x: event instanceof MouseEvent ? event.clientX : bounds.left, y: event instanceof MouseEvent ? event.clientY : bounds.bottom }
  await nextTick()
  if (!context.value || !menu.value) return
  const size = menu.value.getBoundingClientRect()
  context.value.x = Math.max(8, Math.min(context.value.x, window.innerWidth - size.width - 8))
  context.value.y = Math.max(8, Math.min(context.value.y, (menu.value.parentElement?.clientHeight ?? window.innerHeight) - size.height - 8))
  menu.value.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
}
function menuKey(event: KeyboardEvent) {
  if (event.key === 'Escape' || event.key === 'Tab') { event.preventDefault(); event.stopPropagation(); closeMenu(); return }
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
  event.preventDefault(); event.stopPropagation()
  const items = Array.from(menu.value?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])
  const current = items.indexOf(document.activeElement as HTMLButtonElement)
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (current + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
  items[next]?.focus()
}
function select(id: string) { closeMenu(false); store.switchPlate(id) }
function configure(id: string) { closeMenu(); store.switchPlate(id); settingsId.value = id }
function duplicate(id: string) { closeMenu(); store.duplicatePlate(id) }
function reorder(id: string, direction: number) { closeMenu(); store.reorderPlate(id, direction) }
async function rename(id: string) {
  closeMenu()
  if (store.runningJob?.plateId === id) return
  const plate = store.plates.find(p => p.id === id)
  if (!plate) return
  const name = await dialog.prompt({ title: 'Renomear mesa', label: 'Nome', value: plate.name, maxLength: 80, confirmLabel: 'Renomear' })
  if (name && store.runningJob?.plateId !== id) store.renamePlate(id, name)
}
async function remove(id: string) {
  closeMenu()
  const plate = store.plates.find(p => p.id === id)
  if (!plate || store.plates.length === 1 || store.runningJob?.plateId === id) return
  if (await dialog.confirm({ title: 'Excluir mesa?', message: `Excluir “${plate.name}” e todo seu conteúdo? Esta ação não pode ser desfeita.`, confirmLabel: 'Excluir' })) {
    try { store.removePlate(id); await focusActive() } catch (error) { store.addImportMessage('error', String(error)) }
  }
}
function startDrag(event: DragEvent, id: string) {
  closeMenu(false); dragId.value = id
  if (event.dataTransfer) { event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', id) }
}
function endDrag() { dragId.value = ''; dropId.value = '' }
function drop(id: string) {
  const target = store.plates.findIndex(p => p.id === id)
  if (dragId.value && target >= 0) store.reorderPlateTo(dragId.value, target)
  endDrag()
}
async function focusActive() {
  await nextTick(); list.value?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus()
}
async function navigate(event: KeyboardEvent) {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
  event.preventDefault(); event.stopPropagation()
  const index = store.plates.findIndex(p => p.id === store.activePlateId), last = store.plates.length - 1
  const target = event.key === 'Home' ? 0 : event.key === 'End' ? last : Math.max(0, Math.min(last, index + (event.key === 'ArrowLeft' ? -1 : 1)))
  store.switchPlate(store.plates[target].id)
  await focusActive()
}
watch(() => store.activePlateId, async () => {
  closeMenu(false); await nextTick()
  list.value?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
})
</script>

<style scoped>
.plate-bar { display: flex; align-items: flex-start; gap: 5px; height: 50px; flex: 0 0 50px; min-width: 0; padding: 7px 8px 0; box-sizing: border-box; background: var(--surface); border-bottom: 1px solid var(--border); }
.plate-list { display: flex; flex-grow: 0; flex-shrink: 1; min-width: 0; min-height: 0; overflow-x: auto; overflow-y: hidden; scrollbar-width: auto; align-self: stretch; }
.plate-list::-webkit-scrollbar { height: 6px; }
.plate-list::-webkit-scrollbar-track { background: transparent; }
.plate-list::-webkit-scrollbar-thumb { background: #94a3b866; border-radius: 999px; }
.plate-list::-webkit-scrollbar-thumb:hover { background: #94a3b8aa; }
.plate-list::-webkit-scrollbar-button { display: none; width: 0; height: 0; }
@supports not selector(::-webkit-scrollbar) {
  .plate-list { scrollbar-width: thin; scrollbar-color: #94a3b866 transparent; }
}
.plate-tab { position: relative; display: flex; align-items: center; flex: 1 1 200px; min-width: 110px; max-width: 220px; height: 34px; box-sizing: border-box; border: 1px solid transparent; border-bottom: 0; border-radius: 9px 9px 0 0; color: var(--muted); }
.plate-tab::after { content: ''; position: absolute; right: -1px; top: 9px; height: 15px; border-right: 1px solid var(--border-strong); }
.plate-tab:hover { background: var(--accent-soft); }
.plate-tab.active { background: var(--panel); color: var(--text-strong); border-color: var(--border); box-shadow: 0 1px var(--panel); }
.plate-tab.active::after, .plate-tab:has(+ .active)::after { display: none; }
.plate-tab.dragging { opacity: .45; }
.plate-tab.drop-target:not(.dragging) { box-shadow: inset 3px 0 var(--accent); }
button { min-height: 0; font: inherit; font-size: 12px; cursor: pointer; color: inherit; }
button:focus-visible { outline: 2px solid var(--accent); outline-offset: -3px; }
.tab-select { display: flex; align-items: center; gap: 8px; flex: 1; min-width: 0; height: 100%; padding: 0 7px 0 12px; background: none; border: 0; border-radius: 8px 0 0 0; text-align: left; }
.tab-icon { font-size: 17px; color: var(--muted); }
.active .tab-icon { color: var(--accent); }
.tab-icon.running { color: #15803d; font-size: 11px; }
.tab-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tab-close { flex: 0 0 22px; height: 22px; padding: 0; margin-right: 6px; border: 0; border-radius: 50%; background: transparent; font-size: 17px; }
.tab-close:hover:not(:disabled) { background: #64748b22; }
.tab-close:disabled { opacity: .25; cursor: default; }
.add-plate { flex: 0 0 30px; height: 30px; margin-top: 1px; padding: 0; border: 0; border-radius: 50%; background: transparent; font-size: 20px; color: var(--text); }
.add-plate:hover { background: var(--accent-soft); }
.menu-backdrop { position: fixed; inset: 0 0 var(--execution-height); z-index: 65; }
.plate-context-menu { position: fixed; display: grid; width: 220px; padding: 5px; border: 1px solid var(--border); border-radius: 7px; box-shadow: 0 6px 24px #0003; background: var(--panel); color: var(--text); }
.plate-context-menu button { border: 0; border-radius: 4px; padding: 8px 12px; text-align: left; background: transparent; }
.plate-context-menu button:hover:not(:disabled), .plate-context-menu button:focus-visible { background: var(--accent-soft); }
.plate-context-menu button:disabled { opacity: .4; cursor: default; }
.menu-divider { border-top: 1px solid var(--border); margin: 4px 6px; }
</style>

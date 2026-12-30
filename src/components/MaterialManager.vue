<template>
  <Teleport to="body">
    <dialog ref="dialog" v-execution-host role="dialog" aria-modal="true" aria-labelledby="library-title" @cancel.prevent="close">
      <div class="library" :aria-busy="busy">
        <header>
          <svg class="library-icon" viewBox="0 0 24 24" aria-hidden="true">
            <path d="m2 7 10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5" />
          </svg>
          <div class="heading">
            <h2 id="library-title">Gerenciador de materiais</h2>
            <span>Perfis de gravação e corte disponíveis em todos os projetos</span>
          </div>
          <button v-if="profiles.length" class="primary" :disabled="!ready || !!deleting" @click="edit('new')">＋ Novo perfil</button>
          <button class="icon" aria-label="Fechar gerenciador" :disabled="saving" @click="close">×</button>
        </header>

        <div v-if="store.materialLibraryError || store.materialLibraryWarning" class="alert" role="alert">
          <span>{{ store.materialLibraryError || store.materialLibraryWarning }}</span>
          <button v-if="store.materialLibraryStatus === 'error'" @click="store.initializeMaterialLibrary(true)">Tentar novamente</button>
        </div>
        <div v-if="!profiles.length" class="empty">
          <p v-if="busy" role="status">Carregando perfis…</p>
          <p v-else-if="!ready">A biblioteca está indisponível. Seus dados foram preservados.</p>
          <template v-else>
            <svg viewBox="0 0 72 64" aria-hidden="true">
              <path fill="#edf2f7" d="M3 42 36 27l33 15-33 16z" />
              <path fill="white" d="M3 32 36 17l33 15-33 16z" />
              <path fill="#fff4e8" stroke="#e96917" d="M3 22 36 7l33 15-33 16z" />
              <path stroke="#e96917" d="M27 22h18m-9-5v10" />
            </svg>
            <h3>Crie seu primeiro perfil</h3>
            <p>Guarde a velocidade, a potência e as passadas de cada material para reutilizar em outras camadas.</p>
            <button class="primary" @click="edit('new')">＋ Novo perfil</button>
          </template>
        </div>
        <div v-else class="body" :inert="!!deleting">
          <aside>
            <div class="filters">
              <label class="search">
                <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10" cy="10" r="7"/><path d="m15.5 15.5 6 6"/></svg>
                <input ref="search" v-model="query" type="search" aria-label="Buscar perfis" placeholder="Buscar material ou descrição" />
              </label>
              <select v-model="operation" aria-label="Filtrar por operação">
                <option value="">Todas as operações</option>
                <option v-for="(item, key) in LAYER_OPERATIONS" :key="key" :value="key">{{ item.label }}</option>
              </select>
              <button :aria-pressed="favoritesOnly" @click="favoritesOnly = !favoritesOnly">
                <span class="star" aria-hidden="true">{{ favoritesOnly ? '★' : '☆' }}</span>Favoritos
              </button>
            </div>
            <div class="count">{{ filtered.length }} de {{ profiles.length }} {{ profiles.length === 1 ? 'perfil' : 'perfis' }}</div>
            <ul ref="list" aria-label="Perfis de material">
              <li v-for="item in filtered" :key="item.id" :class="{ selected: selected?.id === item.id }">
                <button class="pick" :aria-pressed="selected?.id === item.id" @click="selectedId = item.id">
                  <strong :title="materialLabel(item)">{{ materialLabel(item) }}</strong>
                  <span><b :class="item.operation">{{ LAYER_OPERATIONS[item.operation].label }}</b>
                    {{ item.settings.feedRate }} mm/min · {{ item.settings.maxPowerPct }}% · {{ item.settings.passes }}×</span>
                </button>
                <button class="icon star" :aria-pressed="item.favorite === true" :disabled="!ready"
                  :aria-label="favoriteAction(item)" :title="favoriteAction(item)" @click="toggleFavorite(item)">
                  {{ item.favorite === true ? '★' : '☆' }}
                </button>
              </li>
            </ul>
          </aside>

          <section v-if="selected" class="details" aria-label="Configurações do perfil">
            <div class="detail-heading">
              <h3>{{ materialLabel(selected) }}</h3>
              <button :disabled="!ready" @click="edit('edit')">Editar</button>
              <button :disabled="!ready" @click="edit('copy')">Duplicar</button>
              <button class="icon danger" aria-label="Excluir perfil" title="Excluir perfil" :disabled="!ready" @click="confirmDelete">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18M9 6V3h6v3m4 0-1 15H6L5 6m5 4v7m4-7v7" /></svg>
              </button>
            </div>
            <p v-if="selected.description" class="description">{{ selected.description }}</p>
            <label class="compare">
              Comparar com
              <select v-model="compareTo">
                <option value="">Sem comparação</option>
                <option v-if="layer" :value="null">Camada atual · {{ layer.name }}</option>
                <option v-for="item in alternatives" :key="item.id" :value="item.id">{{ materialLabel(item) }} · {{ LAYER_OPERATIONS[item.operation].label }}</option>
              </select>
            </label>
            <table>
              <thead><tr>
                <th scope="col">Parâmetro</th>
                <th scope="col">{{ reference ? materialLabel(selected) : 'Perfil' }}</th>
                <th v-if="reference" scope="col">{{ 'settings' in reference ? materialLabel(reference) : 'Camada atual' }}</th>
              </tr></thead>
              <tbody>
                <tr v-for="row in rows" :key="row.label" :class="{ different: row.different }">
                  <th scope="row">{{ row.label }} <span v-if="row.different" aria-label="Valor diferente">≠</span></th>
                  <td>{{ row.selected }}</td>
                  <td v-if="reference">{{ row.compared }}</td>
                </tr>
              </tbody>
            </table>
            <p v-if="reference" class="tip" role="status">
              {{ differences === 0 ? 'Os parâmetros exibidos coincidem.' : differences === 1 ? '1 diferença destacada.' : `${differences} diferenças destacadas.` }}
            </p>
            <p class="tip">A aplicação preserva o DPI, a densidade e a direção da camada.</p>
          </section>
          <section v-else class="empty">
            <h3>Nenhum perfil encontrado</h3>
            <p>Experimente outro nome ou ajuste os filtros.</p>
            <button @click="clearFilters">Limpar filtros</button>
          </section>
        </div>

        <footer v-if="deleting" class="confirm">
          <div class="heading">
            <strong>Excluir “{{ materialLabel(deleting) }}”?</strong>
            <span>As camadas manterão os valores atuais.</span>
          </div>
          <button ref="cancelDelete" :disabled="busy" @click="deleting = null">Cancelar</button>
          <button class="delete" :disabled="!ready" @click="remove">Confirmar exclusão</button>
        </footer>
        <footer v-else>
          <div class="heading" role="status">
            <strong v-if="layer">{{ layer.name }} · {{ LAYER_OPERATIONS[layer.mode].label }}</strong>
            <span v-if="saving">Salvando alterações…</span>
            <span v-else-if="layer && selected && selected.operation !== layer.mode" class="incompatible">Escolha um perfil de {{ LAYER_OPERATIONS[layer.mode].label.toLowerCase() }} para esta camada.</span>
            <span v-else-if="message">{{ message }}</span>
            <span v-else-if="!layer">Para aplicar um perfil, abra a aba Camada no editor.</span>
            <span v-else>{{ linked ? 'Perfil vinculado à camada.' : 'A aplicação altera somente a camada atual.' }}</span>
          </div>
          <button :disabled="saving" @click="close">Fechar</button>
          <button v-if="layer" class="primary" :disabled="!canApply" @click="apply">{{ linked ? 'Reaplicar' : 'Aplicar' }} à camada</button>
        </footer>
      </div>
    </dialog>
    <MaterialDialog v-if="editor" :preset="editor.preset" :duplicate="editor.kind === 'copy'"
      :initial-operation="operation || layer?.mode" @close="editor = null" @saved="saved" />
  </Teleport>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { vExecutionHost } from '@/composables/executionHost'
import MaterialDialog from '@/components/MaterialDialog.vue'
import { useAppStore } from '@/stores/appStore'
import type { LayerMode, LayerSettings, MaterialPreset } from '@/types'
import { LAYER_OPERATIONS } from '@/utils/laserMode'
import { compareMaterialProfile, filterMaterialProfiles, materialLabel } from '@/utils/materialProfiles'

const props = defineProps<{ layer?: LayerSettings }>()
const emit = defineEmits<{ close: [] }>()
const store = useAppStore()
const dialog = ref<HTMLDialogElement>()
const list = ref<HTMLUListElement>()
const search = ref<HTMLInputElement>()
const cancelDelete = ref<HTMLButtonElement>()
const selectedId = ref(props.layer?.materialPresetId ?? '')
const compareTo = ref<string | null>(props.layer ? null : '')
const query = ref('')
const operation = ref<LayerMode | ''>('')
const favoritesOnly = ref(false)
const message = ref('')
type EditKind = 'new' | 'edit' | 'copy'
const editor = shallowRef<{ kind: EditKind; preset?: MaterialPreset } | null>(null)
const deleting = shallowRef<MaterialPreset | null>(null)

const ready = computed(() => store.materialLibraryStatus === 'ready')
const saving = computed(() => store.materialLibraryStatus === 'saving')
const busy = computed(() => saving.value || store.materialLibraryStatus === 'loading')
const profiles = computed(() => filterMaterialProfiles(store.materialPresets))
const filtered = computed(() => query.value || operation.value || favoritesOnly.value
  ? filterMaterialProfiles(store.materialPresets, query.value, operation.value, favoritesOnly.value) : profiles.value)
const selected = computed(() => filtered.value.find(item => item.id === selectedId.value)
  ?? filtered.value.find(item => item.operation === props.layer?.mode) ?? filtered.value[0])
const alternatives = computed(() => profiles.value.filter(item => item.id !== selected.value?.id))
const reference = computed(() => compareTo.value === null ? props.layer : alternatives.value.find(item => item.id === compareTo.value))
const rows = computed(() => selected.value ? compareMaterialProfile(selected.value, reference.value) : [])
const differences = computed(() => rows.value.filter(row => row.different).length)
const linked = computed(() => !!selected.value && props.layer?.materialPresetId === selected.value.id)
const canApply = computed(() => ready.value && !!props.layer && selected.value?.operation === props.layer.mode
  && store.canEditActivePlate && props.layer === store.activeLayer)

function revealSelection() {
  list.value?.querySelector('.selected')?.scrollIntoView({ block: 'nearest' })
}
watch(() => selected.value?.id, id => {
  if (id === compareTo.value) compareTo.value = ''
  message.value = ''
  revealSelection()
}, { flush: 'post' })
onMounted(() => { dialog.value?.showModal(); search.value?.focus(); revealSelection() })
onBeforeUnmount(() => dialog.value?.close())

function clearFilters() {
  query.value = ''
  operation.value = ''
  favoritesOnly.value = false
}
function close() {
  if (saving.value) return
  if (deleting.value) deleting.value = null
  else emit('close')
}
function edit(kind: EditKind) {
  editor.value = { kind, preset: kind === 'new' ? undefined : selected.value }
}
async function saved(profile: MaterialPreset, created: boolean) {
  editor.value = null
  if (!filtered.value.some(item => item.id === profile.id)) clearFilters()
  selectedId.value = profile.id
  await nextTick()
  revealSelection()
  message.value = created ? 'Perfil salvo na biblioteca.' : 'Perfil atualizado. As camadas mantiveram os valores anteriores.'
}
function favoriteAction(item: MaterialPreset) {
  return item.favorite === true ? `Remover ${materialLabel(item)} dos favoritos` : `Adicionar ${materialLabel(item)} aos favoritos`
}
async function toggleFavorite(item: MaterialPreset) {
  if (!ready.value) return
  selectedId.value = selected.value.id
  try {
    await store.toggleMaterialFavorite(item.id)
    await nextTick()
    revealSelection()
  } catch (error) { message.value = store.materialLibraryError ? '' : String(error) }
}
async function confirmDelete() {
  deleting.value = selected.value
  await nextTick()
  cancelDelete.value?.focus()
}
async function remove() {
  if (!ready.value || !deleting.value) return
  try {
    const removed = await store.deleteMaterialPreset(deleting.value.id)
    message.value = removed ? 'Perfil excluído. As camadas mantiveram seus valores.' : 'O perfil já foi removido.'
  } catch (error) { message.value = store.materialLibraryError ? '' : String(error) }
  finally { deleting.value = null }
}
function apply() {
  if (!canApply.value || !props.layer || !selected.value) return
  if (!store.applyMaterialToLayer(props.layer.id, selected.value.id)) return
  store.addImportMessage('success', `${selected.value.material} aplicado à camada ${props.layer.name}.`)
  emit('close')
}
</script>

<style scoped>
dialog { bottom: var(--execution-height); width: min(960px, 96vw); max-width: 96vw; max-height: 96vh; padding: 0; border: 0; border-radius: 12px; color: var(--text); background: var(--surface); box-shadow: 0 20px 64px #0f172a42; }
dialog::backdrop { background: #0f172a80; }
.library { display: flex; flex-direction: column; height: min(650px, 94vh, calc(100vh - var(--execution-height) - 24px)); font-size: 13px; }
header, footer, .detail-heading, .alert { display: flex; align-items: center; gap: 10px; }
header, footer { flex-shrink: 0; padding: 14px 20px; }
header { border-bottom: 1px solid var(--border); }
.heading { flex: 1; display: grid; min-width: 0; gap: 3px; }
.heading strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.heading span, .tip, .empty p { font-size: 12px; color: #526174; line-height: 1.45; }
h2, h3, p { margin: 0; }
h2, h3 { font-size: 19px; letter-spacing: -.35px; color: var(--text-strong); }
h3 { flex: 1; overflow-wrap: anywhere; }
svg { width: 17px; height: 17px; fill: none; stroke: currentColor; stroke-width: 1.7; stroke-linecap: round; stroke-linejoin: round; }
.library-icon { width: 38px; height: 38px; padding: 8px; color: #b45309; background: var(--accent-soft); border-radius: 9px; }
button, select, input { min-width: 0; font: inherit; padding: 7px 10px; border: 1px solid var(--border); border-radius: 6px; background: var(--surface); color: var(--text); }
button { cursor: pointer; font-weight: 600; white-space: nowrap; display: inline-flex; align-items: center; justify-content: center; gap: 5px; min-height: 34px; }
button:hover:not(:disabled) { border-color: #b4bfcc; background: #f1f5f9; }
button:disabled { cursor: default; opacity: .5; }
:focus-visible { outline: 2px solid #2563eb; outline-offset: 1px; }
.primary { background: #fa812c; color: #291504; border-color: #e86711; padding-inline: 14px; }
.primary:hover:not(:disabled) { background: #ff943f; border-color: #c75503; }
.icon { width: 34px; padding: 0; font-size: 22px; color: var(--muted); border-color: transparent; background: transparent; }
.danger:hover:not(:disabled) { background: #fff1f2; color: var(--danger); border-color: #fecaca; }
.body { flex: 1; min-height: 0; display: grid; grid-template-columns: minmax(300px, 36%) 1fr; }
aside { display: flex; flex-direction: column; min-height: 0; background: var(--panel); border-right: 1px solid var(--border); }
.filters { display: grid; grid-template-columns: 1fr auto; gap: 9px; padding: 16px 15px 10px; }
.search { grid-column: 1 / -1; position: relative; }
.search svg { position: absolute; left: 11px; top: 10px; color: var(--muted); }
.search input { width: 100%; padding: 9px 12px 9px 36px; }
.filters button[aria-pressed=true] { color: #984309; background: #fff3e8; border-color: #ed9748; }
.star { font-size: 18px; line-height: 1; }
.star[aria-pressed=true] { color: #b45309; }
.count { padding: 2px 17px 7px; color: var(--muted); font-size: 12px; }
ul { list-style: none; margin: 0; padding: 2px 9px 12px; overflow-y: auto; }
li { display: flex; align-items: center; border-radius: 7px; border: 1px solid transparent; padding-right: 5px; }
li + li { margin-top: 3px; }
li:hover { background: var(--surface); }
li.selected { border-color: #f1ae79; background: #fff5eb; }
li .pick, li .pick:hover:not(:disabled) { flex: 1; padding: 10px; display: grid; text-align: left; justify-content: stretch; grid-template-columns: minmax(0, 1fr); background: transparent; border: none; }
.pick strong { color: var(--text-strong); overflow: hidden; text-overflow: ellipsis; font-size: 14px; }
.pick span { display: flex; align-items: center; gap: 6px; font-size: 11px; color: #526174; font-weight: 500; white-space: normal; }
.pick b { padding: 2px 5px; border-radius: 4px; font-size: 11px; font-weight: 600; }
.image { background: #e0ebfc; color: #204e95; }
.line { background: #d9f4e9; color: #105f51; }
.fill { background: #ebe5fa; color: #5c398f; }
.details { min-width: 0; overflow-y: auto; padding: 20px 22px; }
.detail-heading { gap: 6px; }
.detail-heading button { font-size: 12px; }
.description { color: #526174; line-height: 1.45; margin-top: 8px; white-space: pre-wrap; overflow-wrap: anywhere; }
.compare { display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: center; gap: 12px; margin: 18px 0 12px; font-weight: 600; }
.compare select { font-weight: 400; }
table { table-layout: fixed; width: 100%; border-spacing: 0; border: 1px solid var(--border); border-radius: 7px; overflow: hidden; }
th, td { text-align: left; padding: 9px 11px; overflow-wrap: anywhere; font-variant-numeric: tabular-nums; }
thead { background: #f1f5f9; font-size: 12px; }
thead th:first-child { width: 34%; }
tbody th, td { border-top: 1px solid #e2e8f0; }
tbody th { font-weight: 400; }
td { font-weight: 600; color: var(--text-strong); }
.different { background: #fff7ed; }
.different span, .heading .incompatible { color: #984309; font-weight: 600; }
.tip { margin-top: 10px; }
.empty { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 12px; text-align: center; padding: 24px; }
.empty h3 { flex: none; }
.empty p { max-width: 345px; font-size: 14px; }
.empty svg { width: 72px; height: 64px; color: #94a3b8; }
footer { border-top: 1px solid var(--border); min-height: 68px; }
.alert, .confirm { background: #fff1ed; color: #97321b; }
.confirm .heading strong { overflow-wrap: anywhere; white-space: normal; }
.alert { justify-content: space-between; padding: 9px 20px; overflow-wrap: anywhere; }
.delete, .delete:hover:not(:disabled) { color: white; background: #b42323; border-color: #a61b1b; }
@media (max-height: 680px) {
  header, footer { padding-block: 10px; min-height: 58px; }
  .details { padding-block: 14px; }
  th, td { padding-block: 7px; }
}
</style>

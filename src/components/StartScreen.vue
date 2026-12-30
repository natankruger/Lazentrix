<template>
  <section class="start-screen" :class="{ dragging }" :aria-busy="busy" aria-labelledby="start-title">
    <div class="start-panel">
      <div class="drop-zone">
        <svg class="engraver" viewBox="0 0 200 126" fill="none" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">
          <g stroke="#bbc7d6" stroke-width="1.4">
            <path d="m18 85 73-34 91 28v10l-72 34-92-28z" fill="#e4eaf2" />
            <path d="m18 85 92 28 72-34-91-28z" fill="#fff" />
            <path d="m110 113v10M18 90l92 28 72-34" />
          </g>
          <path d="m62 86 34-16 42 13-34 16z" stroke="#e96917" stroke-width="2" />
          <path d="m84 85 14-7 18 6-14 7z" fill="#f59a55" />
          <g stroke="#334155" stroke-width="1.6">
            <path d="M35 22h130v12H35z" fill="#eef2f7" />
            <path d="M42 28h116" stroke="#94a3b8" />
            <path d="M79 6h42v40l-8 11H87l-8-11z" fill="#475569" />
            <rect x="84" y="10" width="32" height="32" rx="3" fill="#fff" />
            <path d="M91 57h18l-4 9H95z" fill="#cbd5e1" />
            <path d="M91 17h18m-18 5h18m-18 5h18" />
            <circle cx="100" cy="35" r="2.5" fill="#e96917" stroke="none" />
          </g>
          <g class="beam" stroke="#eb620b">
            <path d="M100 67v17" stroke-width="2.5" />
            <path d="m91 79-5-4m23 4 5-4m-14 14v4" stroke-width="1.6" />
            <circle cx="100" cy="84" r="4" fill="#fff4da" stroke-width="2" />
          </g>
        </svg>
        <h1 id="start-title">{{ dragging ? 'Solte os arquivos aqui' : 'Comece um projeto' }}</h1>
        <p role="status">{{ busy ? 'Carregando arquivos…' : 'Arraste sua arte para cá ou escolha um arquivo.' }}</p>
        <div class="actions">
          <button class="primary" :disabled="busy" title="Importar arte (Ctrl+I)" aria-keyshortcuts="Control+I" @click="$emit('import')">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 16V3m-5 5 5-5 5 5M4 15v5h16v-5" /></svg>
            Importar arte
          </button>
          <button :disabled="busy" @click="$emit('open')">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 19V5h7l2 3h8v3M3 19l3-8h16l-3 8z" /></svg>
            Abrir projeto
          </button>
        </div>
        <span class="formats">PNG · JPG · SVG · LAC</span>
      </div>

      <div class="projects">
        <h2>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 4v6h6M3 10a9 9 0 1 1 2 8M12 7v5l3 2" /></svg>
          Projetos recentes
        </h2>
        <div v-if="projects.length" class="recent-list">
          <div v-for="project in projects" :key="project.id" class="recent">
            <button class="reopen" :disabled="busy" :title="project.file.name" @click="$emit('recent', project.file)">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 3h9l5 5v13H5zM14 3v6h5M9 13h6m-6 4h4" /></svg>
              <span><strong>{{ project.file.name }}</strong><small>{{ dateFormat.format(project.file.lastModified) }}</small></span>
            </button>
            <button class="remove" :disabled="busy" :aria-label="`Remover ${project.file.name} dos recentes`"
              title="Remover dos recentes" @click="remove(project.id)">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
            </button>
          </div>
          <small>Cópias locais. Abra o arquivo original para ver alterações externas.</small>
        </div>
        <div v-else class="empty">
          <svg viewBox="0 0 36 36" aria-hidden="true"><path d="m3 13 15-8 15 8-15 8zM3 18l15 8 15-8M3 23l15 8 15-8" /></svg>
          <p>{{ unavailable ? 'O histórico local está indisponível.' : 'Ao abrir ou salvar um projeto, uma cópia local aparecerá aqui.' }}</p>
        </div>
        <button class="blank" :disabled="busy" @click="$emit('blank')">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
          Começar com mesa em branco
        </button>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { onMounted, shallowRef, ref } from 'vue'
import { listRecentProjects, removeRecentProject, type RecentProject } from '@/utils/recentProjects'
import { useAppStore } from '@/stores/appStore'

defineProps<{ dragging: boolean; busy: boolean }>()
defineEmits<{ import: []; open: []; blank: []; recent: [file: File] }>()
const store = useAppStore()
const projects = shallowRef<RecentProject[]>([])
const unavailable = ref(false)
const dateFormat = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' })

onMounted(async () => {
  try { projects.value = await listRecentProjects() }
  catch { unavailable.value = true }
})

async function remove(id: string) {
  try { projects.value = await removeRecentProject(id) }
  catch { store.addImportMessage('warning', 'Não foi possível remover a cópia local dos recentes.') }
}
</script>

<style scoped>
.start-screen {
  flex: 1; min-height: 0; display: grid; justify-items: center; align-items: safe center; overflow: auto; padding: 24px;
  background: radial-gradient(#bac8d780 .8px, transparent 1px) 50% 50% / 18px 18px, #f1f4f8;
}
.start-panel {
  width: min(880px, 100%); display: grid; grid-template-columns: 1.4fr 1fr; background: var(--surface);
  border: 1px solid var(--border); border-radius: 14px; box-shadow: 0 10px 32px #1935510d, 0 2px 4px #19355108;
}
.drop-zone { margin: 16px; padding: 30px 12px; display: grid; justify-items: center; align-content: center; border: 1.5px dashed #bdc9d6; border-radius: 9px; }
.dragging .drop-zone { border-color: var(--accent); background: #fff7ed; }
.engraver { width: 185px; margin-bottom: 20px; }
@media (prefers-reduced-motion: no-preference) {
  .beam { transform-origin: 100px 66px; animation: light-beam 280ms ease-out; }
  @keyframes light-beam { from { opacity: 0; transform: scaleY(0); } }
}
h1, h2, p { margin: 0; }
h1, h2 { color: var(--text-strong); }
h1 { font-size: 26px; letter-spacing: -.7px; }
p { margin-top: 7px; color: #546477; font-size: 14px; line-height: 1.5; text-align: center; }
.actions { display: flex; gap: 10px; margin: 24px 0 14px; }
button {
  display: flex; justify-content: center; align-items: center; gap: 8px; padding: 0 17px; height: 40px;
  border: 1px solid var(--border); border-radius: 6px; background: white; color: var(--text); font-size: 13px; font-weight: 600; cursor: pointer;
}
svg:not(.engraver) { width: 18px; height: 18px; flex-shrink: 0; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; fill: none; }
button:hover:not(:disabled) { border-color: var(--border-strong); background: var(--panel); }
button:disabled { cursor: progress; opacity: .6; }
.primary { border-color: #e86711; background: #fa812c; color: #291504; }
.primary:hover:not(:disabled) { background: #ff943f; border-color: #c75503; }
.formats { font-size: 11px; letter-spacing: 1.3px; font-weight: 600; color: var(--muted); }
.projects { display: flex; flex-direction: column; padding: 32px 30px; min-width: 0; border-left: 1px solid #e1e7ed; }
h2 { display: flex; align-items: center; gap: 9px; font-size: 17px; letter-spacing: -.3px; }
h2 svg { color: var(--muted); }
.empty { flex: 1; display: grid; align-content: center; justify-items: center; padding: 24px; }
.empty svg:not(.engraver) { width: 40px; height: 40px; color: #94a3b8; stroke-width: 1.4; }
.empty p { max-width: 230px; font-size: 13px; }
.recent-list { flex: 1; margin: 16px 0; }
.recent { display: flex; align-items: center; border-bottom: 1px solid #e7ecf2; gap: 4px; }
.recent button { border: none; padding: 0; }
.reopen { height: 60px; flex: 1; min-width: 0; justify-content: flex-start; text-align: left; gap: 10px; }
.reopen svg { color: #ae4c0a; }
.reopen span { min-width: 0; }
.reopen strong { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
small { display: block; margin-top: 3px; color: var(--muted); font-size: 12px; font-weight: 400; line-height: 1.4; }
.recent-list > small { margin-top: 12px; }
.remove { width: 28px; height: 28px; color: var(--muted); }
.remove:hover:not(:disabled) { color: var(--danger); }
.blank { border-color: transparent; background: var(--panel); }
@media (max-height: 700px) {
  .start-screen { padding: 14px; }
  .drop-zone { padding-block: 18px; }
  .engraver { width: 148px; margin-bottom: 12px; }
  .projects { padding-block: 22px; }
}
</style>

<template>
  <Teleport :to="executionHost">
    <section class="execution-bar" aria-label="Controles do trabalho em execução">
      <div class="job">
        <div class="summary">
          <span class="status" role="status" :class="{ paused: controls.paused || store.isHoming, offline: !store.isConnected }">{{ controls.status }}</span>
          <span>{{ job?.kind === 'frame' ? 'Frame' : 'Impressão' }}</span>
        </div>
        <strong :title="job?.plateName">{{ job?.plateName ?? 'G-code' }}</strong>
        <span v-if="editing" class="editing" :title="editing">Em edição · {{ editing }}</span>
      </div>
      <div class="progress">
        <div class="progress-label">
          <span v-if="controls.error" role="alert">{{ controls.error }}</span>
          <span v-else>Envio de G-code</span>
          <b>{{ controls.percent }}%</b>
        </div>
        <progress aria-label="G-code enviado" :value="controls.percent" max="100" />
      </div>
      <div class="actions">
        <button type="button" class="pause" :disabled="!controls.canToggle" @click="controls.setPaused(!controls.paused)">
          <svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
            <path v-if="controls.paused" d="M5 2 18 10 5 18z" />
            <path v-else d="M4 3h4v14H4zM12 3h4v14h-4z" />
          </svg>
          {{ controls.paused ? 'Retomar' : 'Pausar' }}
        </button>
        <button type="button" :disabled="!controls.canStop" title="Cancelar o trabalho em execução" @click="controls.stop(false)">
          <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 4l12 12M4 16 16 4" /></svg>
          Cancelar trabalho
        </button>
        <button type="button" class="stop" :disabled="!controls.canStop" title="Parada de emergência por software" aria-label="Parar agora — parada de emergência por software" @click="controls.stop(true)">
          <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
            <path d="M6 1h8l5 5v8l-5 5H6l-5-5V6z" /><path d="M7 7h6v6H7z" fill="currentColor" stroke="none" />
          </svg>
          Parar agora
        </button>
      </div>
    </section>
  </Teleport>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useAppStore } from '@/stores/appStore'
import { executionHost } from '@/composables/executionHost'
import type { useExecutionControls } from '@/composables/useExecutionControls'

defineProps<{ controls: ReturnType<typeof useExecutionControls> }>()
const store = useAppStore()
const job = computed(() => store.runningJob)
const editing = computed(() => job.value && job.value.plateId !== store.activePlateId ? store.activePlate.name : '')
</script>

<style scoped>
.execution-bar {
  position: fixed; inset: auto 0 0; z-index: 100; height: var(--execution-height);
  display: grid; grid-template-columns: minmax(0, 1.2fr) minmax(0, 1fr) auto; align-items: center;
  gap: clamp(16px, 2.5vw, 40px); padding: 0 18px; background: #172436; color: #fff;
  box-shadow: 0 -2px 8px #0f172a24; font-size: 13px; line-height: 1.35; text-align: left;
}
.job, .progress { display: grid; grid-template-columns: minmax(0, 1fr); gap: 5px; }
.job { gap: 2px; }
.summary, .progress-label, .actions, button { display: flex; align-items: center; gap: 8px; }
.summary, .progress-label, .editing { color: #cbd5e1; font-size: 12px; }
.status { display: inline-flex; align-items: center; gap: 6px; color: #83e6bd; font-weight: 700; }
.status::before { content: ''; width: 7px; height: 7px; background: currentColor; border-radius: 50%; }
.status.paused { color: #ffcf79; }
.summary > span + span { border-left: 1px solid #58677b; padding-left: 8px; }
.job strong, .editing, .progress-label span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.job strong { font-size: 14px; }
.progress-label b { margin-left: auto; font-variant-numeric: tabular-nums; font-size: 14px; color: white; }
[role="alert"], .status.offline { color: #ffb3b3; font-weight: 600; }
progress { appearance: none; width: 100%; height: 7px; border: 0; border-radius: 4px; overflow: hidden; }
progress::-webkit-progress-bar { background: #46556b; }
progress::-webkit-progress-value { background: #ff9349; border-radius: 4px; }
button {
  justify-content: center; height: 44px; padding: 0 16px; background: #25354a; color: white;
  border: 1px solid #8291a6; border-radius: 6px; font-size: 13px; font-weight: 650; white-space: nowrap; cursor: pointer;
}
button:hover:enabled { background: #3e5068; }
button:focus-visible { outline: 2px solid #fff; outline-offset: 3px; }
button:disabled { opacity: .55; cursor: default; }
button svg { width: 17px; height: 17px; }
.pause { min-width: 116px; color: #182333; background: #f1f5f9; border-color: #f1f5f9; }
.pause:hover:enabled { background: #dce4ed; }
.stop { background: #c52733; border-color: #f15f68; margin-left: 6px; }
.stop:hover:enabled { background: #ad1925; }
@media (max-width: 1100px) {
  .execution-bar { padding-inline: 12px; gap: 16px; }
  button { padding-inline: 12px; }
}
</style>

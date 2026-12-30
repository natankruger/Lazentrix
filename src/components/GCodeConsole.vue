<template>
  <div class="gcode-console">
    <!-- Console Header -->
    <div class="console-header">
      <div class="console-title">
        <span class="blink-dot" :class="{ active: store.isConnected }"/>
        CONSOLE G-CODE
      </div>
      <div class="console-actions">
        <span class="msg-count">{{ store.consoleMessages.length }} mensagens</span>
        <button class="console-btn" @click="scrollToBottom" title="Ir ao final">↓</button>
        <button class="console-btn" @click="store.clearConsole()" title="Limpar">✕</button>
        <button class="console-btn" @click="copyAll" title="Copiar tudo">⎘</button>
        <button class="console-btn toggle" @click="showGcode = !showGcode">
          {{ showGcode ? 'CONSOLE' : 'G-CODE' }}
        </button>
      </div>
    </div>

    <!-- Toggle: Console / G-code viewer -->
    <div class="console-body" ref="bodyRef">

      <!-- Console messages view -->
      <div v-if="!showGcode" class="messages-list" ref="messagesRef">
        <div
          v-for="msg in store.consoleMessages"
          :key="msg.id"
          class="msg-line"
          :class="'msg-' + msg.type"
        >
          <span class="msg-time">{{ formatTime(msg.timestamp) }}</span>
          <span class="msg-type-badge">{{ typeBadge(msg.type) }}</span>
          <span class="msg-text">{{ msg.text }}</span>
        </div>
        <div v-if="store.consoleMessages.length === 0" class="empty-console">
          Aguardando conexão...
        </div>
      </div>

      <!-- G-code viewer -->
      <div v-else class="gcode-view">
        <div v-if="!store.generatedGcode" class="empty-console">
          Nenhum G-code validado. Use Validar ou Pré-visualizar.
        </div>
        <pre v-else class="gcode-pre">{{ store.generatedGcode }}</pre>
      </div>
    </div>

    <!-- Command input -->
    <div class="cmd-input-row">
      <span class="cmd-prompt">&gt;</span>
      <input
        ref="cmdInputRef"
        v-model="cmdInput"
        class="cmd-input"
        placeholder="Digite um comando G-code e pressione Enter..."
        @keydown.enter="sendCommand"
        @keydown.up="historyUp"
        @keydown.down="historyDown"
        :disabled="!store.isConnected"
      />
      <button class="send-btn" @click="sendCommand" :disabled="!store.isConnected || !cmdInput.trim()">
        ENVIAR
      </button>
    </div>

    <!-- Quick command palette -->
    <div class="quick-cmds">
      <button
        v-for="cmd in quickCommands"
        :key="cmd.cmd"
        class="quick-cmd"
        :title="cmd.label"
        @click="quickSend(cmd.cmd)"
        :disabled="!store.isConnected"
      >
        {{ cmd.label }}
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, watch, nextTick } from 'vue'
import { useAppStore } from '@/stores/appStore'
import { useSerial } from '@/composables/useSerial'
import type { ConsoleMessageType } from '@/types'

const store = useAppStore()
const serial = useSerial()
const emit = defineEmits<{ hold: [paused: boolean] }>()

const bodyRef      = ref<HTMLDivElement>()
const messagesRef  = ref<HTMLDivElement>()
const cmdInputRef  = ref<HTMLInputElement>()
const cmdInput     = ref('')
const showGcode    = ref(false)
const cmdHistory   = ref<string[]>([])
const historyIndex = ref(-1)

const quickCommands = [
  { label: '?',      cmd: '?'    },
  { label: '$H',     cmd: '$H'   },
  { label: '$X',     cmd: '$X'   },
  { label: 'M5',     cmd: 'M5'   },
  { label: 'M3 S100', cmd: 'M3 S100' },
  { label: '$$',     cmd: '$$'   },
  { label: 'G28',    cmd: 'G28'  },
  { label: 'G0 X0 Y0', cmd: 'G0 X0 Y0' },
]

watch(() => store.consoleMessages.length, async () => {
  await nextTick()
  scrollToBottom()
})

function scrollToBottom() {
  nextTick(() => {
    const el = messagesRef.value
    if (el) el.scrollTop = el.scrollHeight
  })
}

function formatTime(d: Date): string {
  return d.toTimeString().slice(0, 8)
}

function typeBadge(type: ConsoleMessageType): string {
  const badges: Record<ConsoleMessageType, string> = {
    info:    'INF',
    send:    'SND',
    receive: 'RCV',
    error:   'ERR',
    success: 'OK ',
    warning: 'WRN',
  }
  return badges[type] ?? '   '
}

async function sendCommand() {
  const cmd = cmdInput.value.trim()
  if (!cmd || !store.isConnected) return

  cmdHistory.value.unshift(cmd)
  if (cmdHistory.value.length > 50) cmdHistory.value.pop()
  historyIndex.value = -1

  cmdInput.value = ''

  if (store.isStreaming && (cmd === '!' || cmd === '~')) {
    emit('hold', cmd === '!')
    return
  }

  try {
    await serial.sendLine(cmd)
  } catch {
  }
}

async function quickSend(cmd: string) {
  if (!store.isConnected) return
  try { await serial.sendLine(cmd) } catch {}
}

function historyUp() {
  if (historyIndex.value < cmdHistory.value.length - 1) {
    historyIndex.value++
    cmdInput.value = cmdHistory.value[historyIndex.value]
  }
}

function historyDown() {
  if (historyIndex.value > -1) {
    historyIndex.value--
    cmdInput.value = historyIndex.value >= 0 ? cmdHistory.value[historyIndex.value] : ''
  }
}

async function copyAll() {
  const text = store.consoleMessages
    .map(m => `[${formatTime(m.timestamp)}] [${typeBadge(m.type)}] ${m.text}`)
    .join('\n')
  await navigator.clipboard.writeText(text)
  store.addConsoleMessage('info', 'Registro do console copiado.')
}
</script>

<style scoped>
.gcode-console {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--bg-panel);
  border-top: 1px solid var(--border);
  overflow: hidden;
}

/* ── Console Header ── */
.console-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 14px;
  background: var(--bg-surface);
  border-bottom: 1px solid var(--border);
  height: 36px;
  flex-shrink: 0;
  user-select: none;
}

.console-title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-family: var(--display);
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 1.5px;
  color: var(--text-bright);
}

.blink-dot {
  width: 6px;
  height: 6px;
  background: var(--danger);
  border-radius: 50%;
}

.blink-dot.active {
  background: #24914b;
  box-shadow: 0 0 0 3px #24914b20;
}

@media (prefers-reduced-motion: no-preference) {
  .blink-dot { transition: background-color 150ms ease, box-shadow 150ms ease; }
}

.console-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.msg-count {
  font-size: 9px;
  color: var(--text-dim);
  font-family: var(--mono);
}

.console-btn {
  background: transparent;
  border: 1px solid var(--border);
  color: var(--text);
  font-family: var(--mono);
  font-size: 10px;
  padding: 2px 6px;
  border-radius: 2px;
  cursor: pointer;
}

.console-btn:hover {
  border-color: var(--accent);
  color: var(--accent);
  background: var(--accent-dim);
}

.console-btn.toggle {
  background: var(--bg-panel);
  color: var(--text-bright);
  font-size: 9px;
  letter-spacing: 0.5px;
  padding: 2px 8px;
}

.console-btn.toggle:hover {
  border-color: var(--accent);
  color: var(--accent);
}

/* ── Console Body ── */
.console-body {
  flex: 1;
  overflow: hidden;
  background: #050808;
  position: relative;
}

.messages-list {
  height: 100%;
  overflow-y: auto;
  padding: 10px 14px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  scrollbar-width: thin;
  scrollbar-color: var(--border) transparent;
}

.msg-line {
  display: flex;
  font-size: 11px;
  font-family: var(--mono);
  line-height: 1.4;
  word-break: break-all;
  white-space: pre-wrap;
}

.msg-time {
  color: var(--text-dim);
  margin-right: 8px;
  flex-shrink: 0;
  user-select: none;
}

.msg-type-badge {
  padding: 0 4px;
  border-radius: 2px;
  font-size: 9px;
  font-weight: bold;
  margin-right: 8px;
  flex-shrink: 0;
  user-select: none;
  min-width: 32px;
  text-align: center;
}

/* Badge & Line Color Themes */
.msg-info { color: #88c0d0; }
.msg-info .msg-type-badge { background: rgba(136, 192, 208, 0.15); color: #88c0d0; border: 1px solid rgba(136, 192, 208, 0.3); }

.msg-send { color: #d8dee9; }
.msg-send .msg-type-badge { background: rgba(216, 222, 233, 0.1); color: #a3be8c; border: 1px solid rgba(163, 190, 140, 0.3); }

.msg-receive { color: var(--text); }
.msg-receive .msg-type-badge { background: rgba(122, 184, 184, 0.1); color: var(--text); border: 1px solid var(--border); }

.msg-error { color: #bf616a; }
.msg-error .msg-type-badge { background: rgba(191, 97, 106, 0.15); color: #bf616a; border: 1px solid rgba(191, 97, 106, 0.3); }

.msg-success { color: var(--green); }
.msg-success .msg-type-badge { background: rgba(68, 204, 136, 0.15); color: var(--green); border: 1px solid rgba(68, 204, 136, 0.3); }

.msg-warning { color: #ebcb8b; }
.msg-warning .msg-type-badge { background: rgba(235, 203, 139, 0.15); color: #ebcb8b; border: 1px solid rgba(235, 203, 139, 0.3); }

.empty-console {
  display: flex;
  height: 100%;
  align-items: center;
  justify-content: center;
  font-size: 11px;
  color: var(--text-dim);
  font-family: var(--mono);
  text-align: center;
  padding: 20px;
}

/* Gcode Preview inside console */
.gcode-view {
  height: 100%;
  overflow-y: auto;
  padding: 10px 14px;
  scrollbar-width: thin;
  scrollbar-color: var(--border) transparent;
}

.gcode-pre {
  margin: 0;
  font-family: var(--mono);
  font-size: 11px;
  color: var(--text);
  line-height: 1.5;
  white-space: pre-wrap;
}

/* ── Command Input Row ── */
.cmd-input-row {
  display: flex;
  align-items: center;
  background: var(--bg-surface);
  border-top: 1px solid var(--border);
  padding: 6px 12px;
  gap: 8px;
  flex-shrink: 0;
}

.cmd-prompt {
  font-family: var(--mono);
  font-size: 12px;
  color: var(--accent);
  font-weight: bold;
  user-select: none;
}

.cmd-input {
  flex: 1;
  background: transparent;
  border: none;
  color: var(--text-bright);
  font-family: var(--mono);
  font-size: 11px;
  outline: none;
  padding: 4px 0;
}

.cmd-input::placeholder {
  color: var(--text-dim);
}

.cmd-input:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}

.send-btn {
  background: var(--bg-panel);
  border: 1px solid var(--border);
  color: var(--text);
  font-family: var(--mono);
  font-size: 10px;
  font-weight: bold;
  padding: 4px 12px;
  border-radius: 3px;
  cursor: pointer;
}

.send-btn:hover:not(:disabled) {
  border-color: var(--accent);
  color: var(--accent);
  background: var(--accent-dim);
}

.send-btn:disabled {
  opacity: 0.3;
  cursor: not-allowed;
}

/* ── Quick Commands Palette ── */
.quick-cmds {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  background: var(--bg-panel);
  border-top: 1px solid var(--border);
  padding: 6px 12px;
  flex-shrink: 0;
}

.quick-cmd {
  background: var(--bg-surface);
  border: 1px solid var(--border);
  color: var(--text-bright);
  font-family: var(--mono);
  font-size: 9px;
  padding: 3px 8px;
  border-radius: 12px;
  cursor: pointer;
}

.quick-cmd:hover:not(:disabled) {
  border-color: var(--accent);
  color: var(--accent);
}

.quick-cmd:disabled {
  opacity: 0.3;
  cursor: not-allowed;
}
</style>

<style scoped>
.gcode-console { background: var(--panel); border-color: var(--border); color: var(--text); }
.console-header, .cmd-input-row, .quick-cmds { background: var(--panel); border-color: var(--border); }
.console-title, .msg-count, .empty-console, .cmd-input, .quick-cmd { font-family: ui-monospace, Consolas, monospace; font-size: 12px; color: var(--text); }
.console-body { background: #17202a; }.messages-list, .gcode-view { padding: 8px 12px; }.msg-line, .gcode-pre, .msg-type-badge { font-size: 12px; }
.console-btn, .send-btn, .quick-cmd { min-height: 26px; font-size: 12px; background: var(--surface); border-color: var(--border); color: var(--text); }
.cmd-input { color: var(--text-strong); }.cmd-input::placeholder { color: var(--muted); }
</style>

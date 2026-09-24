<template>
  <div class="app-shell">
    <header class="topbar">
      <div class="brand"><span>◈</span><strong>Lazentrix</strong></div>
      <nav class="file-actions" aria-label="Projeto e edição">
        <button title="Novo projeto (Ctrl+N)" @click="canvasRef?.newProject()">Novo</button>
        <button title="Abrir projeto Lazentrix" @click="canvasRef?.triggerOpenProject()">Abrir projeto</button>
        <button class="import" title="Adicionar PNG, JPG, SVG ou LAC à mesa atual" @click="canvasRef?.triggerImport()">＋ Importar arte</button>
        <button title="Salvar projeto" :disabled="!store.hasImage" @click="canvasRef?.saveProject()">Salvar</button>
        <span class="separator" />
        <button title="Desfazer (Ctrl+Z)" :disabled="store.history.length <= 1" @click="canvasRef?.undo()">↶ <span>Desfazer</span></button>
        <button title="Refazer (Ctrl+Y)" :disabled="!store.redoHistory.length" @click="canvasRef?.redo()">↷ <span>Refazer</span></button>
        <button title="Enquadrar mesa na janela" @click="canvasRef?.fitToView()">⊡ <span>Enquadrar</span></button>
      </nav>
      <nav class="job-actions" aria-label="Execução">
        <button :disabled="!store.hasImage || store.isStreaming || store.isHoming" @click="validateJob">Validar</button>
        <button :disabled="!store.hasImage || store.isStreaming || store.isHoming" @click="previewJob">Pré-visualizar</button>
        <button :disabled="!store.hasGcode || !store.isConnected || store.isStreaming || store.isHoming || !!executionBlockReason" :title="executionBlockReason ?? 'Executar contorno após homing automático'" @click="frameJob">Frame</button>
        <button class="start" :disabled="!store.hasGcode || !store.isConnected || store.isStreaming || store.isHoming || !!executionBlockReason" :title="executionBlockReason ?? 'Iniciar após homing automático'" @click="startJob">▶ Iniciar</button>
      </nav>
      <div class="connection" :class="{ online: store.isConnected }"><i />{{ store.isConnected ? store.machine.port : 'Desconectado' }}<span v-if="store.isHoming"> · Homing...</span><span v-else-if="store.isStreaming"> · {{ store.streamProgress?.percent ?? 0 }}%</span></div>
    </header>

    <main class="workspace">
      <ObjectsPanel class="objects" @import="canvasRef?.triggerImport()" @duplicate="canvasRef?.duplicateSelection()" @delete="canvasRef?.deleteSelection()" />
      <CanvasEditor ref="canvasRef" class="canvas" />
      <InspectorPanel
        class="inspector-panel" :ports="ports" :firmware-suggestion="firmwareSuggestion"
        @mirror="axis => canvasRef?.mirror(axis)" @align="kind => canvasRef?.align(kind)" @distribute="axis => canvasRef?.distribute(axis)"
        @vectorize="id => vectorizeSourceId = id"
        @cut-outline="id => cutOutlineSourceId = id"
        @connect="connect" @disconnect="serial.disconnect()" @home="homeMachine" @jog="serial.jogTo" @refresh-ports="refreshPorts"
      />
      <div class="notices" aria-live="polite">
        <div v-if="executionBlockReason" class="warning persistent">{{ executionBlockReason }}</div>
        <div v-for="notice in store.importMessages" :key="notice.id" :class="notice.type">{{ notice.text }}</div>
      </div>
    </main>

    <section class="console-drawer" :class="{ expanded: consoleExpanded }">
      <div class="console-toolbar">
        <button class="console-toggle" @click="consoleExpanded = !consoleExpanded"><span>TERMINAL GRBL</span><span>{{ store.consoleMessages[store.consoleMessages.length - 1]?.text ?? 'Pronto' }}</span><b>{{ consoleExpanded ? '⌄' : '⌃' }}</b></button>
        <nav class="console-job-actions" aria-label="Controles rápidos da máquina">
          <button class="console-control" :disabled="!store.isConnected || !store.workCoordinatesReady || store.isStreaming || store.isHoming || abortRequested" title="Ir para X0 Y0 com o laser desligado após referenciar a mesa" aria-label="Ir para X0 Y0" @click="goToWorkOrigin">⌂</button>
          <button class="console-control" :disabled="!store.isConnected || !store.isStreaming || paused || abortRequested" title="Pausar impressão" aria-label="Pausar impressão" @click="pauseCurrentJob">Ⅱ</button>
          <button class="console-control" :disabled="!store.isConnected || !store.isStreaming || !paused || abortRequested" title="Retomar impressão" aria-label="Retomar impressão" @click="resumeCurrentJob">▶</button>
          <button class="console-control console-stop" :disabled="!store.isConnected || !store.isStreaming || abortRequested" title="Cancelar impressão atual" aria-label="Cancelar impressão atual" @click="cancelCurrentJob(false)">■</button>
          <button class="console-control console-emergency" :disabled="!store.isConnected || !store.isStreaming || abortRequested" title="Parada de emergência por software" aria-label="Parada de emergência por software" @click="cancelCurrentJob(true)">🛑</button>
          <button class="console-control" :disabled="!store.isConnected || store.isStreaming || store.isHoming || abortRequested" title="Desbloquear GRBL ($X)" aria-label="Desbloquear GRBL" @click="unlockMachine">🔓</button>
        </nav>
      </div>
      <GCodeConsole v-if="consoleExpanded" />
    </section>

    <Teleport to="body">
      <div v-if="showPreview" class="overlay" @click.self="showPreview = false"><div class="preview"><GCodePreview @close="showPreview = false" /></div></div>
    </Teleport>
    <DialogModal v-if="activeDialog" :dialog="activeDialog" @resolve="settleDialog" @cancel="cancelDialog" />
    <VectorizeDialog v-if="vectorizeSource" :source="vectorizeSource" @close="vectorizeSourceId = null" @applied="vectorizeSourceId = null" />
    <CutOutlineDialog v-if="cutOutlineSource" :source="cutOutlineSource" @close="cutOutlineSourceId = null" @created="cutOutlineSourceId = null" />
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import CanvasEditor from '@/components/CanvasEditor.vue'
import ObjectsPanel from '@/components/ObjectsPanel.vue'
import InspectorPanel from '@/components/InspectorPanel.vue'
import GCodeConsole from '@/components/GCodeConsole.vue'
import GCodePreview from '@/components/GCodePreview.vue'
import DialogModal from '@/components/DialogModal.vue'
import CutOutlineDialog from '@/components/CutOutlineDialog.vue'
import VectorizeDialog from '@/components/VectorizeDialog.vue'
import { cloneData, useAppStore } from '@/stores/appStore'
import { useDialog } from '@/composables/useDialog'
import { useSerial } from '@/composables/useSerial'
import { analyzeGcode, generateFrameGcode, generateMultiLayerGcode } from '@/utils/gcodeGenerator'
import { controllerExecutionBlockReason } from '@/utils/controllerProfile'
import { processRasterObject } from '@/utils/rasterProcessor'
import type { GcodeLayerOption, LeafDesignObject, RasterDesignObject } from '@/types'

const store = useAppStore()
const serial = useSerial()
const { activeDialog, confirm: confirmDialog, settleDialog, cancel: cancelDialog } = useDialog()
const canvasRef = ref<InstanceType<typeof CanvasEditor>>()
const consoleExpanded = ref(false)
const showPreview = ref(false)
const vectorizeSourceId = ref<string | null>(null)
const vectorizeSource = computed(() => {
  const object = vectorizeSourceId.value ? store.getObject(vectorizeSourceId.value) : null
  return object?.kind === 'raster' ? object as RasterDesignObject : null
})
const cutOutlineSourceId = ref<string | null>(null)
const cutOutlineSource = computed(() => {
  const object = cutOutlineSourceId.value ? store.getObject(cutOutlineSourceId.value) : null
  return object?.kind === 'raster' ? object as RasterDesignObject : null
})
const paused = ref(false)
const abortRequested = ref(false)
const ports = ref<string[]>([])
const firmwareSuggestion = computed(() => {
  const profile = store.controllerProfile
  if (!profile) return null
  if (Math.abs(profile.widthMm - store.machine.widthMm) <= 0.001 && Math.abs(profile.heightMm - store.machine.heightMm) <= 0.001 && profile.maxS === store.machine.maxS) return null
  return { maxS: profile.maxS, widthMm: profile.widthMm, heightMm: profile.heightMm }
})
const executionBlockReason = computed(() => store.isConnected ? controllerExecutionBlockReason(store.controllerProfile, store.machine) : null)

async function compileCurrent() {
  if (!store.hasImage) throw new Error('Importe uma arte antes de continuar.')
  const compilation: GcodeLayerOption[] = []
  for (const layer of store.layers) {
    if (!layer.output) continue
    const objects = store.designObjects.filter(object => object.kind !== 'group' && object.visible && (object.kind !== 'raster' || !object.referenceOnly) && object.layerId === layer.id) as LeafDesignObject[]
    if (!objects.length) continue
    const compiled: GcodeLayerOption['objects'] = []
    for (const object of objects) {
      if (object.kind === 'raster') {
        const { imageData } = await processRasterObject(object)
        compiled.push({ kind: 'raster', name: object.name, image: imageData, x: object.x, y: object.y, widthMm: object.widthMm, heightMm: object.heightMm, rotation: object.rotation })
      } else compiled.push({ kind: 'vector', name: object.name, contours: object.contours, x: object.x, y: object.y, widthMm: object.widthMm, heightMm: object.heightMm, sourceWidthMm: object.sourceWidthMm, sourceHeightMm: object.sourceHeightMm, rotation: object.rotation, flipX: object.flipX, flipY: object.flipY })
    }
    compilation.push({ layer: cloneData(layer), objects: compiled })
  }
  if (!compilation.length) throw new Error('Nenhuma camada com saída ativa contém objetos compatíveis.')
  const gcode = generateMultiLayerGcode({ layers: compilation, machine: cloneData(store.machine) })
  store.generatedGcode = gcode
  store.gcodeStats = analyzeGcode(gcode)
  store.gcodeDirty = false
  return gcode
}

async function validateJob() {
  try {
    await compileCurrent()
    const stats = store.gcodeStats!
    store.addImportMessage('success', `G-code validado: ${stats.lineCount.toLocaleString('pt-BR')} linhas e ${stats.moveCount.toLocaleString('pt-BR')} movimentos.`)
  } catch (error) { store.addImportMessage('error', String(error instanceof Error ? error.message : error)) }
}

async function previewJob() {
  try { await compileCurrent(); showPreview.value = true }
  catch (error) { store.addImportMessage('error', String(error instanceof Error ? error.message : error)) }
}

async function startJob() {
  try {
    if (!store.hasGcode || !store.gcodeStats) throw new Error('Valide ou pré-visualize o G-code atual antes de iniciar.')
    if (executionBlockReason.value) throw new Error(executionBlockReason.value)
    const gcode = store.generatedGcode
    const stats = store.gcodeStats
    const activeLayers = store.layers.filter(layer => layer.output && store.designObjects.some(object => object.kind !== 'group' && object.layerId === layer.id)).length
    const confirmed = await confirmDialog({
      title: 'Iniciar impressão',
      message: `Iniciar trabalho com ${activeLayers} camada(s), ${stats.lineCount.toLocaleString('pt-BR')} linhas e tempo estimado de ${stats.estimatedTimeMin.toFixed(1)} min?\n\nA máquina fará homing e referenciará a mesa antes de iniciar. Confirme foco, ventilação e emergência física.`,
      confirmLabel: 'Iniciar impressão',
    })
    if (!confirmed || store.isStreaming) return
    paused.value = false
    await serial.homeAll()
    if (!store.hasGcode || store.generatedGcode !== gcode || executionBlockReason.value) throw new Error('O trabalho mudou durante o homing. Valide o G-code novamente.')
    await serial.streamGcode(gcode)
  } catch (error) { store.addImportMessage('error', `Não foi possível iniciar: ${String(error instanceof Error ? error.message : error)}`) }
}

async function frameJob() {
  try {
    if (!store.isConnected) return
    if (!store.hasGcode) return store.addImportMessage('warning', 'Valide ou pré-visualize o G-code atual antes de executar o frame.')
    if (executionBlockReason.value) throw new Error(executionBlockReason.value)
    const stats = store.gcodeStats ?? analyzeGcode(store.generatedGcode)
    const points = [{ x: stats.minX, y: stats.minY }, { x: stats.maxX, y: stats.minY }, { x: stats.maxX, y: stats.maxY }, { x: stats.minX, y: stats.maxY }]
    const confirmed = await confirmDialog({
      title: 'Executar frame',
      message: 'Executar homing e depois o contorno do trabalho com o laser desligado?',
      confirmLabel: 'Executar frame',
    })
    if (!confirmed || store.isStreaming) return
    paused.value = false
    await serial.homeAll()
    if (!store.hasGcode || executionBlockReason.value) throw new Error('O trabalho mudou durante o homing. Valide o G-code novamente.')
    await serial.streamGcode(generateFrameGcode(points, store.machine.travelSpeed))
  }
  catch (error) { store.addImportMessage('error', `Falha no frame: ${String(error)}`) }
}

async function homeMachine() {
  try { await serial.homeAll() }
  catch (error) { store.addImportMessage('error', `Falha no homing: ${String(error)}`) }
}

async function goToWorkOrigin() {
  try { await serial.goToWorkOrigin() }
  catch {}
}

async function pauseCurrentJob() {
  try { await serial.pauseJob(); paused.value = true }
  catch {}
}

async function resumeCurrentJob() {
  try { await serial.resumeJob(); paused.value = false }
  catch {}
}

async function cancelCurrentJob(emergency: boolean) {
  if (abortRequested.value || !store.isStreaming) return
  abortRequested.value = true
  paused.value = false
  try {
    await serial.emergencyStop()
    store.addImportMessage('warning', emergency
      ? 'Parada de emergência por software enviada. Ela não substitui uma emergência física.'
      : 'Impressão cancelada por software.')
  } catch {
    abortRequested.value = false
  }
}

async function unlockMachine() {
  try {
    await serial.unlockMachine()
    store.addImportMessage('success', 'Comando de desbloqueio enviado ao GRBL.')
  } catch {}
}

watch(() => store.isStreaming, streaming => {
  if (!streaming) {
    paused.value = false
    abortRequested.value = false
  }
})

async function connect() {
  try { await serial.connect(store.machine.port, store.machine.baud) }
  catch {}
}

async function refreshPorts() {
  ports.value = (await serial.listPorts()).map(port => port.port_name)
  if (!ports.value.includes(store.machine.port) && ports.value.length) store.machine.port = ports.value[0]
}

onMounted(refreshPorts)

watch(() => [store.machine.widthMm, store.machine.heightMm, store.machine.originAlignment], () => { store.workCoordinatesReady = false })
</script>

<style>
*, *::before, *::after { box-sizing: border-box; }
:root { --base: #eef1f4; --panel: #f8fafc; --surface: #ffffff; --border: #d5dce3; --border-strong: #aeb8c3; --text: #334155; --text-strong: #111827; --muted: #64748b; --accent: #e96917; --accent-soft: #e9691714; --danger: #c93737; font-family: Inter, "Segoe UI", system-ui, sans-serif; color: var(--text); background: var(--base); }
html, body, #app { width: 100%; height: 100%; margin: 0; overflow: hidden; font-size: 12px; }
button, input, select { font-family: inherit; }
::-webkit-scrollbar { width: 8px; height: 8px; }::-webkit-scrollbar-thumb { background: #b8c1ca; border-radius: 6px; }
</style>

<style scoped>
.app-shell { width: 100vw; height: 100vh; display: grid; grid-template-rows: auto minmax(0, 1fr) auto; background: var(--base); overflow: hidden; }
.topbar { min-height: 54px; padding: 7px 10px; display: flex; align-items: center; gap: 9px; background: var(--panel); border-bottom: 1px solid var(--border); box-shadow: 0 1px 3px #1118270a; z-index: 5; }
.brand { display: flex; align-items: center; gap: 6px; padding-right: 8px; color: var(--text-strong); font-size: 15px; white-space: nowrap; }.brand span { color: var(--accent); font-size: 20px; }
nav { display: flex; align-items: center; gap: 5px; }
.file-actions { flex: 1; min-width: 0; }.job-actions { margin-left: auto; }
button { min-height: 32px; padding: 5px 9px; border: 1px solid var(--border); border-radius: 4px; background: var(--surface); color: var(--text); font-size: 12px; cursor: pointer; white-space: nowrap; }button:hover:not(:disabled) { border-color: var(--accent); color: var(--accent); }button:disabled { opacity: .38; cursor: default; }
.import { border-color: #d67836; color: #b9510c; }.start { background: #2b8a4b; color: white; border-color: #2b8a4b; font-weight: 700; }
.separator { height: 23px; width: 1px; background: var(--border); margin: 0 2px; }
.connection { display: flex; align-items: center; gap: 5px; color: var(--muted); white-space: nowrap; font-size: 12px; }.connection i { width: 8px; height: 8px; border-radius: 50%; background: #b23a3a; }.connection.online i { background: #24914b; box-shadow: 0 0 0 3px #24914b20; }
.workspace { min-height: 0; display: grid; grid-template-columns: 232px minmax(300px, 1fr) 320px; overflow: hidden; }
.canvas, .objects, .inspector-panel { min-width: 0; min-height: 0; }.objects { grid-column: 1; grid-row: 1; }.canvas { grid-column: 2; grid-row: 1; }.inspector-panel { grid-column: 3; grid-row: 1; }
.console-drawer { height: 36px; border-top: 1px solid var(--border); background: var(--panel); overflow: hidden; display: flex; flex-direction: column; }.console-drawer.expanded { height: 210px; }.console-toolbar { height: 35px; min-height: 35px; display: flex; align-items: center; background: var(--panel); }.console-toggle { height: 35px; min-height: 35px; flex: 1; min-width: 0; border: 0; border-radius: 0; display: grid; grid-template-columns: 120px minmax(0, 1fr) 30px; gap: 10px; align-items: center; text-align: left; background: var(--panel); }.console-toggle span:nth-child(2) { color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }.console-job-actions { height: 100%; gap: 4px; padding: 0 7px 0 3px; background: var(--panel); }.console-control { min-width: 27px; min-height: 27px; padding: 2px 5px; font-size: 14px; line-height: 1; }.console-stop { color: var(--danger); border-color: #dc8b8b; }.console-emergency { border-color: #c93737; background: #c93737; color: white; }.console-emergency:hover:not(:disabled) { border-color: #991f1f; background: #991f1f; color: white; }
.console-drawer :deep(.gcode-console) { flex: 1; min-height: 0; height: auto; }
.notices { grid-column: 2; grid-row: 1; align-self: end; justify-self: center; z-index: 30; width: min(520px, calc(100% - 24px)); margin-bottom: 14px; display: grid; gap: 7px; pointer-events: none; }.notices div { padding: 10px 12px; border: 1px solid var(--border); border-left-width: 4px; border-radius: 5px; background: var(--surface); box-shadow: 0 5px 18px #11182724; pointer-events: none; }.notices .success { border-left-color: #24914b; }.notices .warning { border-left-color: #d28b1e; }.notices .error { border-left-color: var(--danger); }.notices .persistent { font-weight: 600; }
.overlay { position: fixed; inset: 0; z-index: 50; display: grid; place-items: center; padding: 28px; background: #111827cc; }.preview { width: min(1100px, 94vw); height: min(760px, 90vh); border-radius: 7px; overflow: hidden; background: var(--panel); }
@media (max-width: 1180px) {
  .topbar { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; grid-template-rows: auto auto; }.brand { grid-column: 1; grid-row: 1; }.connection { grid-column: 3; grid-row: 1; justify-self: end; }.file-actions { grid-column: 1 / 3; grid-row: 2; }.job-actions { grid-column: 3; grid-row: 2; }.file-actions button span { display: none; }
  .workspace { grid-template-columns: 205px minmax(280px, 1fr) 292px; }
}
@media (max-width: 1030px) { .topbar { gap: 5px; padding: 5px 7px; }.brand { width: auto; }.file-actions button, .job-actions button { padding-inline: 7px; }.workspace { grid-template-columns: 192px minmax(260px, 1fr) 280px; } }
</style>

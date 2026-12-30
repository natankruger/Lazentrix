import { computed, reactive, ref, watch } from 'vue'
import type { useAppStore } from '@/stores/appStore'
import type { useSerial } from './useSerial'

type Serial = Pick<ReturnType<typeof useSerial>, 'pauseJob' | 'resumeJob' | 'emergencyStop'>

export function useExecutionControls(store: ReturnType<typeof useAppStore>, serial: Serial) {
  const paused = ref(false)
  const pending = ref(false)
  const stopping = ref(false)
  const error = ref('')
  const canStop = computed(() => store.isConnected && store.isStreaming && !store.isHoming && !stopping.value)
  const canToggle = computed(() => canStop.value && !pending.value)
  const percent = computed(() => store.isStreaming ? Math.min(100, Math.max(0, store.streamProgress?.percent ?? 0)) : 0)
  const status = computed(() => {
    if (!store.isConnected) return 'Sem conexão'
    if (store.isHoming) return 'Referenciando'
    if (stopping.value) return 'Parando…'
    if (!store.isStreaming) return 'Preparando'
    if (pending.value) return paused.value ? 'Retomando…' : 'Pausando…'
    if (paused.value) return 'Em pausa'
    return percent.value === 100 ? 'Finalizando' : 'Executando'
  })

  let session = 0
  watch([() => store.runningJob?.id, () => store.isStreaming], () => {
    session++
    paused.value = pending.value = stopping.value = false
    error.value = ''
  }, { flush: 'sync' })

  async function setPaused(hold: boolean) {
    if (!canToggle.value) return
    const current = session
    pending.value = true
    error.value = ''
    try {
      if (hold) await serial.pauseJob()
      else await serial.resumeJob()
      if (current === session) paused.value = hold
    } catch {
      if (current === session && !stopping.value) error.value = hold ? 'Falha ao pausar' : 'Falha ao retomar'
    } finally {
      if (current === session) pending.value = false
    }
  }

  async function stop(emergency: boolean) {
    if (!canStop.value) return
    const current = session
    stopping.value = true
    error.value = ''
    try {
      await serial.emergencyStop()
      store.addImportMessage('warning', emergency
        ? 'Parada de emergência por software enviada. Ela não substitui uma emergência física.'
        : 'Cancelamento enviado ao GRBL.')
    } catch {
      if (current !== session) return
      stopping.value = false
      error.value = 'Falha ao enviar a parada'
    }
  }

  return reactive({ paused, status, percent, error, canStop, canToggle, setPaused, stop })
}

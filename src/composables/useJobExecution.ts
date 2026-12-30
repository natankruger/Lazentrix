import { cloneData, makeId, type useAppStore } from '@/stores/appStore'
import type { RunningJob } from '@/types'
import { controllerExecutionBlockReason } from '@/utils/controllerProfile'
import { generateFrameGcode } from '@/utils/gcodeGenerator'

type SerialExecution = { homeAll(): Promise<void>; streamGcode(gcode: string): Promise<void> }

export function useJobExecution(store: ReturnType<typeof useAppStore>, serial: SerialExecution) {
  async function execute(kind: 'job' | 'frame', plateId: string, expectedRevision: number) {
    if (store.runningJob || store.isStreaming || store.isHoming) throw new Error('A máquina já está ocupada.')
    if (!store.isConnected) throw new Error('Conecte a máquina antes de iniciar.')
    const reason = controllerExecutionBlockReason(store.controllerProfile, store.machine)
    if (reason) throw new Error(reason)
    const plate = store.plates.find(p => p.id === plateId), runtime = store.plateRuntimes[plateId]
    if (!plate || !runtime || runtime.revision !== expectedRevision || runtime.gcodeDirty || !runtime.generatedGcode || !runtime.gcodeStats) throw new Error('O trabalho mudou. Valide o G-code novamente.')
    const stats = cloneData(runtime.gcodeStats), machine = cloneData(store.machine)
    const points = [{ x: stats.minX, y: stats.minY }, { x: stats.maxX, y: stats.minY }, { x: stats.maxX, y: stats.maxY }, { x: stats.minX, y: stats.maxY }]
    const job: RunningJob = Object.freeze({
      id: makeId('job'), plateId, plateName: plate.name, kind,
      gcode: kind === 'frame' ? generateFrameGcode(points, machine.travelSpeed) : runtime.generatedGcode,
      machine: Object.freeze(machine), stats: Object.freeze(stats),
    })
    store.runningJob = job
    store.streamProgress = null
    try {
      await serial.homeAll()
      if (!store.isConnected) throw new Error('A conexão foi encerrada durante o homing.')
      const started = performance.now()
      await serial.streamGcode(job.gcode)
      return kind === 'job' ? { plateName: job.plateName, elapsedMinutes: (performance.now() - started) / 60_000 } : null
    } finally {
      if (store.runningJob?.id === job.id) store.runningJob = null
    }
  }
  return { execute }
}

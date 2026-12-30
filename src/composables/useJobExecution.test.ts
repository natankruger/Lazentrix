import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useAppStore } from '@/stores/appStore'
import { useExecutionControls } from './useExecutionControls'
import { useJobExecution } from './useJobExecution'

function deferred() {
  let resolve!: () => void, reject!: (error: Error) => void
  const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
function preparedStore() {
  const store = useAppStore()
  store.isConnected = true
  store.controllerProfile = { identity: 'GRBL', settingsText: '', homingEnabled: true, homingDirectionMask: 0, widthMm: 200, heightMm: 200, maxS: 1000 }
  store.generatedGcode = 'G21\nG90\nM5\nG0 X10 Y20'
  store.gcodeStats = { lineCount: 4, moveCount: 1, estimatedTimeMin: 1, minX: 10, minY: 20, maxX: 30, maxY: 40, widthMm: 20, heightMm: 20 }
  store.gcodeDirty = false
  return store
}
beforeEach(() => { setActivePinia(createPinia()); vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() }) })
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('controles da execução', () => {
  function setup() {
    const store = preparedStore()
    vi.spyOn(store, 'addImportMessage').mockImplementation(() => {})
    const serial = { pauseJob: vi.fn(async () => {}), resumeJob: vi.fn(async () => {}), emergencyStop: vi.fn(async () => {}) }
    return { store, serial, controls: useExecutionControls(store, serial) }
  }

  it('bloqueia comandos no homing e mantém a parada após o envio de 100% das linhas', async () => {
    const { store, serial, controls } = setup()
    store.isHoming = true
    expect(controls.status).toBe('Referenciando')
    await controls.setPaused(true)
    await controls.stop(true)
    expect(serial.pauseJob).not.toHaveBeenCalled()
    expect(serial.emergencyStop).not.toHaveBeenCalled()
    store.isHoming = false
    store.isStreaming = true
    store.streamProgress = { current: 4, total: 4, percent: 100, response: 'ok' }
    expect(controls.status).toBe('Finalizando')
    expect(controls.canStop).toBe(true)
    store.isConnected = false
    expect(controls.canStop).toBe(false)
    expect(controls.canToggle).toBe(false)
  })

  it('mantém a pausa e o progresso ao editar outra mesa, inclusive após falha de retomada', async () => {
    const { store, serial, controls } = setup()
    store.isStreaming = true
    store.streamProgress = { current: 1, total: 4, percent: 25, response: 'ok' }
    await controls.setPaused(true)
    store.createPlate()
    expect(controls.paused).toBe(true)
    expect(controls.percent).toBe(25)
    serial.resumeJob.mockRejectedValueOnce(new Error('GRBL'))
    await controls.setPaused(false)
    expect(controls.error).toMatch(/retomar/)
    expect(controls.paused).toBe(true)
    await controls.setPaused(false)
    expect(controls.error).toBe('')
    expect(controls.paused).toBe(false)
  })

  it('permite parar durante a pausa pendente e ignora a resposta do trabalho anterior', async () => {
    const { store, serial, controls } = setup()
    store.isStreaming = true
    const hold = deferred()
    serial.pauseJob.mockReturnValueOnce(hold.promise)
    const pending = controls.setPaused(true)
    await controls.setPaused(true)
    expect(serial.pauseJob).toHaveBeenCalledOnce()
    expect(controls.canStop).toBe(true)
    await controls.stop(true)
    await controls.stop(false)
    expect(serial.emergencyStop).toHaveBeenCalledOnce()
    expect(controls.canStop).toBe(false)
    store.isStreaming = false
    store.isStreaming = true
    hold.resolve()
    await pending
    expect(controls.paused).toBe(false)
    expect(controls.canToggle).toBe(true)
  })

  it('informa falha de cancelamento e permite tentar a parada novamente', async () => {
    const { store, serial, controls } = setup()
    store.isStreaming = true
    await controls.setPaused(true)
    serial.emergencyStop.mockRejectedValueOnce(new Error('GRBL'))
    await controls.stop(false)
    expect(controls.error).toMatch(/parada/)
    expect(store.addImportMessage).not.toHaveBeenCalled()
    expect(controls.paused).toBe(true)
    await controls.stop(true)
    expect(serial.emergencyStop).toHaveBeenCalledTimes(2)
    expect(controls.error).toBe('')
  })
})

describe('execução independente da aba aberta', () => {
  it('reserva durante homing, bloqueia a origem e envia o snapshot após editar outra mesa', async () => {
    const store = preparedStore(), first = store.activePlateId, gcode = store.generatedGcode
    const home = deferred(), stream = deferred()
    const serial = { homeAll: vi.fn(() => home.promise), streamGcode: vi.fn(() => stream.promise) }
    const execution = useJobExecution(store, serial)
    const pending = execution.execute('job', first, store.activeRuntime.revision)
    expect(store.runningJob?.plateId).toBe(first)
    expect(Object.isFrozen(store.runningJob?.machine)).toBe(true)
    expect(() => store.addLayer()).toThrow(/bloqueada/)
    expect(() => store.removePlate(first)).toThrow(/bloqueada/)
    expect(() => store.clearProject()).toThrow(/término/)
    const second = store.createPlate().id
    store.updatePlateMaterial({ ...store.activePlate.material, widthMm: 100 })
    store.generatedGcode = 'outro trabalho'; store.gcodeDirty = false
    expect(() => store.transferObjects(first, true)).toThrow(/bloqueada/)
    await expect(execution.execute('job', second, store.activeRuntime.revision)).rejects.toThrow(/ocupada/)
    home.resolve(); await Promise.resolve(); await Promise.resolve()
    expect(serial.streamGcode).toHaveBeenCalledWith(gcode)
    expect(store.runningJob?.plateId).toBe(first)
    // A pause or cancel request does not release the reservation; the stream must settle.
    expect(store.canEditActivePlate).toBe(true)
    store.switchPlate(first); expect(store.canEditActivePlate).toBe(false)
    stream.resolve(); await pending
    expect(store.runningJob).toBeNull(); expect(store.canEditActivePlate).toBe(true)
  })

  it('mede somente após o homing e aguarda o término físico informado pela serial', async () => {
    const store = preparedStore()
    const { id, name } = store.activePlate
    const home = deferred(), stream = deferred()
    let now = 1_000
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    const serial = { homeAll: () => home.promise, streamGcode: vi.fn(() => stream.promise) }

    const pending = useJobExecution(store, serial).execute('job', id, store.activeRuntime.revision)
    now += 20_000
    expect(serial.streamGcode).not.toHaveBeenCalled()
    home.resolve()
    await Promise.resolve()
    expect(serial.streamGcode).toHaveBeenCalledOnce()

    store.createPlate()
    now += 65 * 60_000
    expect(store.runningJob?.plateId).toBe(id)
    stream.resolve()
    await expect(pending).resolves.toEqual({ plateName: name, elapsedMinutes: 65 })
  })

  it.each(['home', 'stream'])('libera a reserva após falha em %s', async step => {
    const store = preparedStore()
    const serial = { homeAll: vi.fn(async () => { if (step === 'home') throw new Error('falha homing') }), streamGcode: vi.fn(async () => { throw new Error('falha envio') }) }
    await expect(useJobExecution(store, serial).execute('job', store.activePlateId, store.activeRuntime.revision)).rejects.toThrow(/falha/)
    expect(store.runningJob).toBeNull()
    if (step === 'home') expect(serial.streamGcode).not.toHaveBeenCalled()
  })

  it('mantém a reserva até o stream confirmar o cancelamento', async () => {
    const store = preparedStore(), stream = deferred()
    const execution = useJobExecution(store, { homeAll: async () => {}, streamGcode: () => stream.promise })
    const pending = execution.execute('job', store.activePlateId, store.activeRuntime.revision)
    const rejected = expect(pending).rejects.toThrow(/cancelado/)
    await Promise.resolve()
    expect(store.runningJob).not.toBeNull()
    stream.reject(new Error('cancelado')); await rejected
    expect(store.runningJob).toBeNull()
  })

  it('recusa confirmação obsoleta e gera frame com os limites capturados', async () => {
    const store = preparedStore(), serial = { homeAll: vi.fn(async () => {}), streamGcode: vi.fn(async (_gcode: string) => {}) }
    const execution = useJobExecution(store, serial)
    await expect(execution.execute('job', store.activePlateId, store.activeRuntime.revision - 1)).rejects.toThrow(/mudou/)
    await expect(execution.execute('frame', store.activePlateId, store.activeRuntime.revision)).resolves.toBeNull()
    expect(serial.streamGcode.mock.calls[0][0]).toContain('X10.000 Y20.000')
    expect(serial.streamGcode.mock.calls[0][0]).not.toContain('M3')
  })
})

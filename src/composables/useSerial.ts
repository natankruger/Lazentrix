import { invoke } from '@tauri-apps/api/tauri'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { useAppStore } from '@/stores/appStore'
import type { ControllerProfile, StreamProgress, SerialPortInfo } from '@/types'
import { parseControllerProfile, workPositionAtHome } from '@/utils/controllerProfile'

interface ConnectionHandshake {
  message: string
  startupMessages: string[]
  identity: string
  settings: string
  serialOverheadSeconds?: number
}

export function useSerial() {
  const store = useAppStore()

  async function connect(port: string, baud: number): Promise<ControllerProfile> {
    try {
      store.addConsoleMessage('info', `Connecting to ${port} @ ${baud}...`)
      const handshake = await invoke<ConnectionHandshake>('connect_serial', { port, baud })
      const profile = parseControllerProfile(handshake.identity, handshake.settings)
      const overheadSeconds = handshake.serialOverheadSeconds ?? 0
      profile.serialTiming = { baud, overheadSeconds: Number.isFinite(overheadSeconds) ? Math.max(0, overheadSeconds) : 0 }
      store.controllerProfile = profile
      store.isConnected = true
      store.workCoordinatesReady = false
      store.addConsoleMessage('success', handshake.message)
      handshake.startupMessages.forEach(line => store.addConsoleMessage(/^alarm:/i.test(line) ? 'warning' : 'info', `< [STARTUP] ${line}`))
      store.addConsoleMessage('send', '> $I')
      store.addConsoleMessage('receive', `< ${handshake.identity}`)
      store.addConsoleMessage('send', '> $$')
      store.addConsoleMessage('receive', `< ${handshake.settings}`)
      return profile
    } catch (err) {
      try { await invoke('disconnect_serial') } catch {}
      store.isConnected = false
      store.controllerProfile = null
      store.workCoordinatesReady = false
      store.addConsoleMessage('error', `Falha na conexão: ${err}`)
      throw err
    }
  }

  async function disconnect(): Promise<void> {
    try {
      const msg = await invoke<string>('disconnect_serial')
      store.isConnected = false
      store.controllerProfile = null
      store.workCoordinatesReady = false
      store.addConsoleMessage('info', msg)
    } catch (err) {
      store.addConsoleMessage('error', `Disconnect failed: ${err}`)
    }
  }

  async function sendLine(line: string): Promise<void> {
    try {
      store.addConsoleMessage('send', `> ${line}`)
      const response = await invoke<string>('send_gcode_line', { line })
      store.addConsoleMessage('receive', `< ${response}`)
    } catch (err) {
      store.addConsoleMessage('error', `Send failed: ${err}`)
      throw err
    }
  }

  async function sendAndWait(line: string): Promise<string> {
    try {
      store.addConsoleMessage('send', `> ${line}`)
      const resp = await invoke<string>('send_gcode_wait', { line })
      store.addConsoleMessage('receive', `< ${resp}`)
      return resp
    } catch (err) {
      store.addConsoleMessage('error', `Command failed: ${err}`)
      throw err as Error
    }
  }

  async function streamGcode(gcode: string): Promise<void> {
    store.isStreaming = true
    store.streamProgress = { current: 0, total: 0, response: '', percent: 0 }

    let unlistenFn: UnlistenFn | null = null

    try {
      // Listen for progress events from Rust
      unlistenFn = await listen<StreamProgress>('gcode-progress', (event) => {
        store.streamProgress = event.payload
        store.addConsoleMessage(
          'receive',
          `[${event.payload.percent}%] Line ${event.payload.current}/${event.payload.total}: ${event.payload.response}`
        )
      })

      store.addConsoleMessage('info', 'Starting G-code stream...')
      const result = await invoke<string>('stream_gcode', { gcode })
      store.addConsoleMessage('success', result)
    } catch (err) {
      store.workCoordinatesReady = false
      store.addConsoleMessage('error', `Streaming failed: ${err}`)
      throw err
    } finally {
      if (unlistenFn) unlistenFn()
      store.isStreaming = false
    }
  }

  async function emergencyStop(): Promise<void> {
    try {
      store.workCoordinatesReady = false
      store.addConsoleMessage('send', '> ! Ctrl-X')
      const result = await invoke<string>('emergency_stop')
      store.addConsoleMessage('error', `🛑 ${result}`)
    } catch (err) {
      store.addConsoleMessage('error', `Soft stop failed: ${err}`)
      throw err
    }
  }

  async function pauseJob(): Promise<void> {
    try {
      store.addConsoleMessage('send', '> !')
      const result = await invoke<string>('feed_hold')
      store.addConsoleMessage('receive', `< ${result}`)
    } catch (err) {
      store.addConsoleMessage('error', `Pause failed: ${err}`)
      throw err
    }
  }

  async function resumeJob(): Promise<void> {
    try {
      store.addConsoleMessage('send', '> ~')
      const result = await invoke<string>('cycle_start')
      store.addConsoleMessage('receive', `< ${result}`)
    } catch (err) {
      store.addConsoleMessage('error', `Resume failed: ${err}`)
      throw err
    }
  }

  async function unlockMachine(): Promise<void> {
    try {
      store.addConsoleMessage('send', '> $X')
      const result = await invoke<string>('unlock_machine')
      store.addConsoleMessage('receive', `< ${result}`)
    } catch (err) {
      store.addConsoleMessage('error', `Unlock failed: ${err}`)
      throw err
    }
  }

  async function goToWorkOrigin(): Promise<void> {
    try {
      if (!store.workCoordinatesReady) throw new Error('Execute o homing para referenciar a mesa antes de ir para X0 Y0.')
      store.addConsoleMessage('send', '> M5; G90 G21 G0 X0 Y0')
      const result = await invoke<string>('go_to_work_origin')
      store.addConsoleMessage('receive', `< ${result}`)
    } catch (err) {
      store.addConsoleMessage('error', `Move to X0 Y0 failed: ${err}`)
      throw err
    }
  }

  async function jogTo(x: number, y: number, feed = 3000): Promise<void> {
    try {
      const response = await invoke<string>('jog_machine', { x, y, feed })
      store.addConsoleMessage('receive', `< ${response}`)
    } catch (err) {
      store.addConsoleMessage('error', `Jog failed: ${err}`)
    }
  }

  async function homeAll(): Promise<void> {
    if (store.isHoming) throw new Error('O homing já está em andamento.')
    store.isHoming = true
    try {
      const profile = store.controllerProfile
      if (!profile) throw new Error('Conecte e identifique a controladora antes do homing.')
      if (!profile.homingEnabled) throw new Error('O homing está desativado na controladora ($22=0).')
      const alignment = store.machine.originAlignment
      const home = workPositionAtHome(profile, alignment)
      store.workCoordinatesReady = false
      store.addConsoleMessage('info', `Homing e referência absoluta em X${home.x.toFixed(3)} Y${home.y.toFixed(3)}...`)
      const response = await invoke<string>('home_machine', { workX: home.x, workY: home.y })
      if (store.machine.originAlignment !== alignment) throw new Error('A origem foi alterada durante o homing; execute-o novamente.')
      store.workCoordinatesReady = true
      store.addConsoleMessage('receive', `< ${response}`)
    } catch (err) {
      store.workCoordinatesReady = false
      store.addConsoleMessage('error', `Home failed: ${err}`)
      throw err
    } finally {
      store.isHoming = false
    }
  }

  async function listPorts(): Promise<SerialPortInfo[]> {
    try {
      return await invoke<SerialPortInfo[]>('list_serial_ports')
    } catch {
      return []
    }
  }

  return {
    connect,
    disconnect,
    sendLine,
    sendAndWait,
    streamGcode,
    emergencyStop,
    pauseJob,
    resumeJob,
    unlockMachine,
    goToWorkOrigin,
    jogTo,
    homeAll,
    listPorts,
  }
}

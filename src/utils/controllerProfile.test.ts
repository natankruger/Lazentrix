import { describe, expect, it } from 'vitest'
import type { ControllerProfile, MachineSettings } from '@/types'
import { controllerExecutionBlockReason, parseControllerProfile, workPositionAtHome } from './controllerProfile'

const profile: ControllerProfile = {
  identity: '[VER:1.1h]', settingsText: '', homingEnabled: true, homingDirectionMask: 3,
  maxS: 1000, widthMm: 130, heightMm: 130,
}
const machine: MachineSettings = {
  widthMm: 130, heightMm: 130, originAlignment: 'esquerda', port: 'COM3', baud: 115200,
  travelSpeed: 3000, laserMode: 'dynamic', maxS: 1000, bidirectional: true, invertImage: false,
}
const requiredSettings = '$22=1\n$23=7\n$30=1000\n$130=130.000\n$131=130.000'
const movementSettings = '$11=0.010\r\n$32=1\r\n$110=2400.000\r\n$111=1800.000\r\n$120=150.000\r\n$121=70.000'

describe('perfil da controladora', () => {
  it('extrai as configurações necessárias do GRBL', () => {
    const parsed = parseControllerProfile('[OPT:VMZHI,199,511]\nok', `${requiredSettings}\nok`)
    expect(parsed).toMatchObject({ homingEnabled: true, homingDirectionMask: 7, maxS: 1000, widthMm: 130, heightMm: 130 })
  })

  it('lê limites, acelerações, junção e modo laser mesmo com CRLF', () => {
    const parsed = parseControllerProfile('GRBL', `${requiredSettings}\n${movementSettings}\r\nok`)
    expect(parsed.motion).toEqual({ maxRateX: 2400, maxRateY: 1800, accelerationX: 150, accelerationY: 70, junctionDeviationMm: 0.01, laserModeEnabled: true })
    const stationaryJunctions = movementSettings.replace('$11=0.010', '$11=0').replace('$32=1', '$32=0')
    expect(parseControllerProfile('GRBL', `${requiredSettings}\n${stationaryJunctions}`).motion).toMatchObject({ junctionDeviationMm: 0, laserModeEnabled: false })
  })

  it.each(['', movementSettings.replace('$110=2400.000', '$110=0'), movementSettings.replace('$121=70.000', '$121=70x')])('preserva a conexão com dados de movimento incompletos ou inválidos', settings => {
    const parsed = parseControllerProfile('GRBL', `${requiredSettings}\n${settings}`)
    expect(parsed.motion).toBeUndefined()
    expect(controllerExecutionBlockReason(parsed, machine)).toBeNull()
  })

  it('rejeita um handshake incompleto', () => {
    expect(() => parseControllerProfile('GRBL', '$22=1\n$23=7')).toThrow(/\$30/)
  })

  it('bloqueia divergência de mesa e S máximo', () => {
    expect(controllerExecutionBlockReason(profile, { ...machine, widthMm: 200, heightMm: 200 })).toMatch(/incompatível/i)
    expect(controllerExecutionBlockReason(profile, machine)).toBeNull()
  })
})

describe('referência absoluta após homing', () => {
  it('calcula todas as máscaras $23 e alinhamentos de origem', () => {
    const ranges = {
      esquerda: { min: 0, max: 130 },
      centro: { min: -65, max: 65 },
      direita: { min: -130, max: 0 },
    } as const
    for (let mask = 0; mask <= 7; mask++) {
      for (const alignment of ['esquerda', 'centro', 'direita'] as const) {
        expect(workPositionAtHome({ ...profile, homingDirectionMask: mask }, alignment)).toEqual({
          x: mask & 1 ? ranges[alignment].min : ranges[alignment].max,
          y: mask & 2 ? 0 : 130,
        })
      }
    }
  })
})

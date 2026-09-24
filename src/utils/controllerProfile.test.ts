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

describe('perfil da controladora', () => {
  it('extrai as configurações necessárias do GRBL', () => {
    const parsed = parseControllerProfile('[OPT:VMZHI,199,511]\nok', '$22=1\n$23=7\n$30=1000\n$130=130.000\n$131=130.000\nok')
    expect(parsed).toMatchObject({ homingEnabled: true, homingDirectionMask: 7, maxS: 1000, widthMm: 130, heightMm: 130 })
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

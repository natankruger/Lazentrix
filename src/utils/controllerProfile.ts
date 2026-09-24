import type { ControllerProfile, MachineSettings, OriginAlignment } from '@/types'

function setting(text: string, key: number): number {
  const value = Number(text.match(new RegExp(`\\$${key}=([-+]?\\d+(?:\\.\\d+)?)`))?.[1])
  if (!Number.isFinite(value)) throw new Error(`A controladora não informou a configuração $${key}.`)
  return value
}

export function parseControllerProfile(identity: string, settingsText: string): ControllerProfile {
  const homingEnabled = setting(settingsText, 22)
  const homingDirectionMask = setting(settingsText, 23)
  const maxS = setting(settingsText, 30)
  const widthMm = setting(settingsText, 130)
  const heightMm = setting(settingsText, 131)
  if (![0, 1].includes(homingEnabled)) throw new Error('A configuração $22 da controladora é inválida.')
  if (!Number.isInteger(homingDirectionMask) || homingDirectionMask < 0 || homingDirectionMask > 255) throw new Error('A configuração $23 da controladora é inválida.')
  if (!Number.isFinite(maxS) || maxS <= 0 || !Number.isFinite(widthMm) || widthMm <= 0 || !Number.isFinite(heightMm) || heightMm <= 0) {
    throw new Error('A controladora informou limites inválidos.')
  }
  return { identity, settingsText, homingEnabled: homingEnabled === 1, homingDirectionMask, maxS, widthMm, heightMm }
}

export function controllerExecutionBlockReason(profile: ControllerProfile | null, machine: MachineSettings): string | null {
  if (!profile) return 'A identificação da controladora não está disponível. Reconecte antes de executar.'
  if (!profile.homingEnabled) return 'O homing está desativado na controladora ($22=0). Ative-o antes de executar.'
  if (Math.abs(profile.widthMm - machine.widthMm) > 0.001 || Math.abs(profile.heightMm - machine.heightMm) > 0.001 || profile.maxS !== machine.maxS) {
    return `Configuração incompatível: GRBL ${profile.widthMm} × ${profile.heightMm} mm / S${profile.maxS}; projeto ${machine.widthMm} × ${machine.heightMm} mm / S${machine.maxS}. Use os valores do GRBL e valide novamente.`
  }
  return null
}

export function workPositionAtHome(profile: ControllerProfile, alignment: OriginAlignment): { x: number; y: number } {
  const xRange = alignment === 'centro'
    ? { min: -profile.widthMm / 2, max: profile.widthMm / 2 }
    : alignment === 'direita'
      ? { min: -profile.widthMm, max: 0 }
      : { min: 0, max: profile.widthMm }
  const homesTowardNegativeX = (profile.homingDirectionMask & 1) !== 0
  const homesTowardNegativeY = (profile.homingDirectionMask & 2) !== 0
  return {
    x: homesTowardNegativeX ? xRange.min : xRange.max,
    y: homesTowardNegativeY ? 0 : profile.heightMm,
  }
}

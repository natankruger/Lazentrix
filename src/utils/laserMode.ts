import type { LaserMode, LayerMode } from '@/types'

export const LASER_MODES = {
  dynamic: {
    command: 'M4',
    label: 'M4 dinâmico',
    description: 'Ajusta a potência conforme a velocidade real em relação à programada e desliga quando parado. Requer GRBL 1.1 com modo laser ativo ($32=1).',
  },
  constant: {
    command: 'M3',
    label: 'M3 constante',
    description: 'Mantém a potência comandada, sem compensação automática pela velocidade.',
  },
} as const

export const LAYER_OPERATIONS = {
  image: { label: 'Imagem', description: 'Grava pixels da imagem, variando a potência conforme seus tons.' },
  line: { label: 'Linha', description: 'Percorre os contornos dos vetores.' },
  fill: { label: 'Preenchimento', description: 'Grava áreas internas dos vetores com linhas de varredura.' },
} as const

export function isLaserMode(value: unknown): value is LaserMode {
  return value === 'dynamic' || value === 'constant'
}

export function laserModeDescription(mode: LaserMode, operation: LayerMode): string {
  return LASER_MODES[mode].description + (mode === 'constant' && operation === 'image'
    ? ' Em imagens, os valores de potência continuam variando conforme os pixels.' : '')
}

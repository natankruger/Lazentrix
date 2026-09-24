import { describe, expect, it } from 'vitest'
import { snapMachinePointToGrid } from './editorGrid'

describe('grade do editor', () => {
  it('encaixa coordenadas positivas e negativas no múltiplo de 10 mm mais próximo', () => {
    expect(snapMachinePointToGrid({ x: 8.9, y: 21.1 })).toEqual({ x: 10, y: 20 })
    expect(snapMachinePointToGrid({ x: -8.9, y: -21.1 })).toEqual({ x: -10, y: -20 })
  })
})

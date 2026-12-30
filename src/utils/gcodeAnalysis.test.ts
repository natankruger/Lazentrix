import { describe, expect, it } from 'vitest'
import type { GrblMotionSettings } from '@/types'
import { analyzeGcode, formatJobTime } from './gcodeAnalysis'

const motion: GrblMotionSettings = {
  maxRateX: 1200, maxRateY: 600, accelerationX: 100, accelerationY: 50,
  junctionDeviationMm: 0.01, laserModeEnabled: true,
}
const timing = { motion, startPosition: { x: 0, y: 0 } }

function seconds(gcode: string, options = timing) {
  return analyzeGcode(gcode, options).estimatedTimeMin * 60
}

describe('estimativa com o perfil GRBL', () => {
  it('limita G1 e usa os limites dos eixos em G0 mesmo quando há F', () => {
    expect(seconds('G1 F2400 X100')).toBeCloseTo(5.2, 8)
    expect(seconds('G0 F60 X100')).toBeCloseTo(5.2, 8)
    expect(seconds('G0 F600\nG1 X100')).toBeCloseTo(10.1, 8)
  })

  it('projeta a velocidade e a aceleração dos eixos na diagonal', () => {
    expect(seconds('G1 F6000 Y100')).toBeCloseTo(10.2, 8)
    expect(seconds('G1 F6000 X100 Y100')).toBeCloseTo(10.2, 8)
  })

  it('mantém o avanço entre segmentos colineares e desacelera na inversão', () => {
    expect(seconds('M4\nG1 X1 F600 S500\nG1 X2 S300')).toBeCloseTo(0.3, 8)
    expect(seconds('G1 X1 F600\nG1 X0')).toBeCloseTo(0.4, 8)
    expect(seconds('G1 X0.01 F600')).toBeCloseTo(0.02, 8)
  })

  it('usa a tolerância de junção para limitar a passagem pela quina', () => {
    const gcode = 'G1 X1 F600\nG1 Y1'
    const exactStop = seconds(gcode, { ...timing, motion: { ...motion, junctionDeviationMm: 0 } })
    expect(exactStop).toBeCloseTo(0.2 + 2 * Math.sqrt(1 / 50), 8)
    expect(seconds(gcode)).toBeLessThan(exactStop)
    expect(seconds(gcode)).toBeGreaterThan(seconds('G1 X2 F600'))
  })

  it('considera paradas por potência, modo do laser e comandos M', () => {
    const movingPowerChange = 'M4\nG1 X1 F600 S500\nG1 X2 S300'
    expect(seconds(movingPowerChange, { ...timing, motion: { ...motion, laserModeEnabled: false } })).toBeCloseTo(0.4, 8)
    expect(seconds('M4\nG1 X1 F600 S500\nS0\nG1 X2 S300')).toBeCloseTo(0.4, 8)
    expect(seconds('M4\nG1 X1 F600 S500\nS500\nG1 X2 S300')).toBeCloseTo(0.3, 8)
    expect(seconds('M4\nG1 X1 F600 S500\nM5\nG1 X2 S0')).toBeCloseTo(0.4, 8)
    expect(seconds('M3\nG1 X1 F600 S500\nG0\nG1 X2 S500')).toBeCloseTo(0.4, 8)
  })

  it('inclui o deslocamento inicial a partir do homing só na estimativa', () => {
    const gcode = 'G21\nG90\nG0 X0 Y0\nG1 X20 F600\nG0 X0 Y0\nM2'
    const stats = analyzeGcode(gcode, { ...timing, startPosition: { x: 30, y: 0 } })
    expect(stats.estimatedTimeMin * 60).toBeCloseTo(seconds(gcode) + 1.7, 8)
    expect(stats).toMatchObject({ minX: 0, minY: 0, maxX: 20, maxY: 0, moveCount: 3 })
  })

  it('respeita coordenadas modais e deslocamentos relativos', () => {
    const gcode = 'G90 G01 F600 X10\nG91\nX+1 ; avanço modal\nx1 (Y100)'
    expect(seconds(gcode)).toBeCloseTo(seconds('G1 X12 F600'), 8)
    expect(analyzeGcode(gcode)).toMatchObject({ maxX: 12, maxY: 0, moveCount: 3, lineCount: 4 })
  })

  it('considera bytes e latência quando a transmissão limita o raster', () => {
    const serial = { baud: 9600, overheadSeconds: 0.02 }
    const opts = { ...timing, serial }
    const commands = [
      'G21', 'M4', 'G1 F600',
      ...Array.from({ length: 200 }, (_, i) => `G1 X${((i + 1) / 1000).toFixed(3)} S${i % 2 ? 500 : 300}`),
      'S0', 'M2',
    ]
    const gcode = `; descrição\r\n\r\n${commands.join(' ; comentário\r\n')}`
    const serialSeconds = commands.reduce((total, command) => total + (command.length + 5) * 10 / serial.baud + serial.overheadSeconds, 0)
    expect(seconds(gcode, opts)).toBeCloseTo(serialSeconds, 8)
    expect(seconds(gcode, opts)).toBeGreaterThan(seconds(gcode) * 10)
  })

  it('sobrepõe transmissão e movimento até a próxima sincronização', () => {
    const serial = { baud: 9600, overheadSeconds: 0.02 }
    const opts = { ...timing, serial }
    const movement = 'M4\nG1 X100 F600 S500'
    const rest = 'S0\nM2'
    expect(seconds(movement, opts)).toBeCloseTo(seconds(movement), 8)
    expect(seconds(`${movement}\n${rest}`, opts)).toBeCloseTo(seconds(movement) + seconds(rest, opts), 8)
  })

  it('corrige uma varredura de 33 min quando o X só alcança metade do avanço pedido', () => {
    const lines = ['G21', 'G90', 'M4 S0', 'G1 F2400']
    for (let row = 0; row < 792; row++) {
      const start = row % 2 === 0 ? 0 : 100
      lines.push(`G0 X${start} Y${(row * 0.05).toFixed(3)} S0`, `G1 X${100 - start} S500`, 'S0')
    }
    const gcode = [...lines, 'G0 X0 Y0', 'M2'].join('\n')
    expect(Math.round(analyzeGcode(gcode).estimatedTimeMin)).toBe(33)
    expect(analyzeGcode(gcode, timing).estimatedTimeMin).toBeGreaterThan(66)
  })
})

it('formata a virada de minuto e de hora após arredondar', () => {
  expect(formatJobTime(59.6 / 60)).toBe('1 min')
  expect(formatJobTime(3599.6 / 60)).toBe('1 h 0 min')
})

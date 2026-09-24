import { describe, expect, it } from 'vitest'
import { analyzeGcode, generateFrameGcode, generateMultiLayerGcode, generateRasterGcode, validateGcodeInWorkArea } from './gcodeGenerator'
import { DEFAULT_LASER_SETTINGS } from '@/types'
import type { GcodeMultiLayerOptions, GcodeVectorObject, LayerMode, LayerSettings, MachineSettings } from '@/types'

function image(width: number, height: number, rgba: number[]): ImageData {
  return { width, height, data: new Uint8ClampedArray(rgba), colorSpace: 'srgb' } as ImageData
}

const layer: LayerSettings = {
  id: 'layer', color: '#000000', name: 'Teste', mode: 'image', feedRate: 1000,
  laserMode: 'dynamic',
  minPowerPct: 0, maxPowerPct: 100, passes: 1, lineSpacing: 1, linesPerMm: 1,
  dpi: 254, dither: false, conversionTool: 'scanline', ditherAlgorithm: 'floyd-steinberg',
  scanDirection: 'horizontal', output: true, visible: true,
}
const machine: MachineSettings = {
  widthMm: 1, heightMm: 1, originAlignment: 'esquerda', port: '', baud: 115200,
  travelSpeed: 3000, laserMode: 'dynamic', maxS: 1000, bidirectional: true, invertImage: false,
}
function compilation(testImage: ImageData): GcodeMultiLayerOptions {
  return { machine: { ...machine }, layers: [{ layer: { ...layer }, objects: [{ kind: 'raster', image: testImage, x: 0, y: 0, widthMm: 1, heightMm: 1, rotation: 0 }] }] }
}

describe('disparo por camada', () => {
  function operation(mode: LayerMode) {
    const options = compilation(image(1, 1, [0, 0, 0, 255]))
    options.layers[0].layer.mode = mode
    if (mode !== 'image') {
      const vector: GcodeVectorObject = {
        kind: 'vector', x: 0, y: 0, widthMm: 1, heightMm: 1, sourceWidthMm: 1, sourceHeightMm: 1,
        rotation: 0, flipX: false, flipY: false,
        contours: [{ points: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }], closed: true, fill: '#000', stroke: '#000', fillRule: 'nonzero' }],
      }
      options.layers[0].objects = [vector]
    }
    return options
  }

  it.each(['image', 'fill', 'line'] as const)('respeita M3 e M4 de %s mesmo com padrão da máquina diferente', mode => {
    for (const laserMode of ['constant', 'dynamic'] as const) {
      const options = operation(mode)
      options.layers[0].layer.laserMode = laserMode
      options.machine.laserMode = laserMode === 'constant' ? 'dynamic' : 'constant'
      const gcode = generateMultiLayerGcode(options)
      const command = laserMode === 'constant' ? 'M3' : 'M4'
      expect(gcode).toContain(`| ${command} ${laserMode === 'constant' ? 'constante' : 'dinâmico'} |`)
      expect(gcode.match(/^M[34] S0$/gm)).toEqual([`${command} S0`])
      expect(gcode).toMatch(/^G1 X.* S1000$/m)
      expect(gcode).not.toMatch(/^G0 .* S[1-9]\d*/m)
      expect(gcode).not.toContain('G92')
    }
  })

  it('alterna disparos com laser desligado entre camadas e ignora saídas desativadas', () => {
    const layers = (['image', 'fill', 'line'] as const).map((mode, index) => {
      const item = operation(mode).layers[0]
      item.layer.laserMode = index === 1 ? 'dynamic' : 'constant'
      return item
    })
    const disabled = operation('line').layers[0]
    disabled.layer.output = false
    const gcode = generateMultiLayerGcode({ machine, layers: [...layers, disabled] })
    expect(gcode.match(/^M[345] S0$/gm)).toEqual([
      'M5 S0', 'M3 S0', 'M5 S0', 'M4 S0', 'M5 S0', 'M3 S0', 'M5 S0', 'M5 S0',
    ])
  })

  it('mantém a modulação dos pixels em M3', () => {
    const options = compilation(image(2, 1, [0, 0, 0, 255, 128, 128, 128, 255]))
    options.layers[0].layer.laserMode = 'constant'
    const gcode = generateMultiLayerGcode(options)
    expect(gcode).toContain('M3 S0')
    expect(gcode).toContain('G1 X0.500 Y0.500 S1000')
    expect(gcode).toContain('G1 X1.000 Y0.500 S498')
  })

  it('ignora a potência mínima guardada em M3 e a aplica em M4', () => {
    const options = compilation(image(1, 1, [128, 128, 128, 255]))
    Object.assign(options.layers[0].layer, { minPowerPct: 40, maxPowerPct: 80, laserMode: 'constant' })
    expect(generateMultiLayerGcode(options)).toContain('S398')

    options.layers[0].layer.laserMode = 'dynamic'
    expect(generateMultiLayerGcode(options)).toContain('S599')
  })

  it('preserva o disparo recebido pela API raster antiga', () => {
    expect(generateRasterGcode({
      image: image(1, 1, [0, 0, 0, 255]), widthMm: 1, heightMm: 1, offsetX: 0, offsetY: 0,
      settings: { ...DEFAULT_LASER_SETTINGS, laserMode: 'constant' }, bidirectional: true, invertImage: false,
    })).toContain('M3 S0')
  })

  it('rejeita disparo inválido em vez de escolher um comando silenciosamente', () => {
    const options = operation('image')
    Object.assign(options.layers[0].layer, { laserMode: 'invalid' })
    expect(() => generateMultiLayerGcode(options)).toThrow(/disparo do laser inválido/)
  })
})

describe('G-code raster e potência', () => {
  it('grava toda a largura de um pixel preto', () => {
    const gcode = generateMultiLayerGcode(compilation(image(1, 1, [0, 0, 0, 255])))
    expect(gcode).toContain('G0 X0.000 Y0.500 S0')
    expect(gcode).toContain('G1 X1.000 Y0.500 S1000')
  })
  it('converte 80% para o S máximo configurado', () => {
    const options = compilation(image(1, 1, [0, 0, 0, 255]))
    options.layers[0].layer.maxPowerPct = 80
    expect(generateMultiLayerGcode(options)).toContain('S800')
    options.machine.maxS = 255
    expect(generateMultiLayerGcode(options)).toContain('S204')
  })
  it('não grava pixels transparentes', () => {
    expect(generateMultiLayerGcode(compilation(image(1, 1, [0, 0, 0, 0])))).not.toMatch(/G1 X[^\n]+ S[1-9]\d*/)
  })
  it('repete a camada conforme o número de passadas', () => {
    const options = compilation(image(1, 1, [0, 0, 0, 255]))
    options.layers[0].layer.passes = 3
    const gcode = generateMultiLayerGcode(options)
    expect(gcode.match(/; Passe \d\/3/g)).toHaveLength(3)
  })
  it('usa o limite direito na linha da direita para a esquerda', () => {
    const options = compilation(image(1, 2, [255, 255, 255, 0, 0, 0, 0, 255]))
    options.layers[0].objects[0].heightMm = 1
    options.layers[0].layer.linesPerMm = 2
    options.layers[0].layer.lineSpacing = .5
    const gcode = generateMultiLayerGcode(options)
    expect(gcode).toContain('G0 X1.000 Y0.250 S0')
    expect(gcode).toContain('G1 X0.000 Y0.250 S1000')
  })
  it('aceita margem transparente fora da mesa quando o percurso ativo cabe nela', () => {
    const options = compilation(image(2, 1, [255, 255, 255, 0, 0, 0, 0, 255]))
    Object.assign(options.layers[0].objects[0], { x: -1, widthMm: 2 })
    const gcode = generateMultiLayerGcode(options)
    expect(gcode).toContain('G0 X0.000 Y0.500 S0')
    expect(gcode).toContain('G1 X1.000 Y0.500 S1000')
  })
  it('rejeita a trajetória real quando um pixel ativo sai da mesa', () => {
    const options = compilation(image(2, 1, [0, 0, 0, 255, 255, 255, 255, 0]))
    Object.assign(options.layers[0].objects[0], { x: -1, widthMm: 2 })
    expect(() => generateMultiLayerGcode(options)).toThrow(/G-code sai da mesa na linha .*X-1\.000/i)
  })
})

describe('validação do G-code', () => {
  it.each([
    ['esquerda', 'G0 X0 Y0\nG1 X20 Y10 S500'],
    ['centro', 'G0 X-10 Y-5\nG1 X10 Y5 S500'],
    ['direita', 'G0 X-20 Y0\nG1 X0 Y10 S500'],
  ] as const)('aceita as bordas da mesa com origem %s', (originAlignment, moves) => {
    expect(() => validateGcodeInWorkArea(`G90\n${moves}`, { ...machine, widthMm: 20, heightMm: 10, originAlignment })).not.toThrow()
  })

  it('rejeita deslocamento rápido e gravação fora da mesa', () => {
    expect(() => validateGcodeInWorkArea('G90\nG0 X20.001 Y0', { ...machine, widthMm: 20, heightMm: 10 })).toThrow(/linha 2/i)
    expect(() => validateGcodeInWorkArea('G90\nG0 X0 Y0\nG1 X20.001 Y0 S500', { ...machine, widthMm: 20, heightMm: 10 })).toThrow(/linha 3/i)
  })
})

describe('G-code vetorial', () => {
  it.each(['horizontal', 'vertical', 'crosshatch'] as const)('preserva os vazios e as regras de preenchimento na varredura %s', scanDirection => {
    for (const fillRule of ['nonzero', 'evenodd'] as const) {
      for (const reverse of [false, true]) {
        const outer = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }]
        const inner = [{ x: 3, y: 3 }, { x: 7, y: 3 }, { x: 7, y: 7 }, { x: 3, y: 7 }]
        const vector: GcodeVectorObject = {
          kind: 'vector', x: 0, y: 0, widthMm: 10, heightMm: 10, sourceWidthMm: 10, sourceHeightMm: 10,
          rotation: 0, flipX: false, flipY: false,
          contours: [outer, reverse ? inner.reverse() : inner].map(points => ({ points, closed: true, fill: '#000', stroke: null, fillRule })),
        }
        const gcode = generateMultiLayerGcode({ machine: { ...machine, widthMm: 10, heightMm: 10 }, layers: [{
          layer: { ...layer, mode: 'fill', lineSpacing: 1, scanDirection }, objects: [vector],
        }] })
        const hole = fillRule === 'evenodd' || reverse
        let current = { x: 0, y: 0 }, engravedLength = 0, segments = 0
        for (const line of gcode.split('\n')) {
          const match = line.match(/^(G[01]) X([-\d.]+) Y([-\d.]+) S(\d+)/)
          if (!match) continue
          const next = { x: Number(match[2]), y: Number(match[3]) }
          if (match[1] === 'G1' && Number(match[4]) > 0) {
            engravedLength += Math.hypot(next.x - current.x, next.y - current.y)
            segments++
            if (hole) {
              const mid = { x: (next.x + current.x) / 2, y: (next.y + current.y) / 2 }
              expect(mid.x > 3 && mid.x < 7 && mid.y > 3 && mid.y < 7).toBe(false)
            }
          }
          current = next
        }
        const axes = scanDirection === 'crosshatch' ? 2 : 1
        expect(engravedLength).toBe((hole ? 84 : 100) * axes)
        expect(segments).toBe((hole ? 14 : 10) * axes)
      }
    }
  })

  it('percorre contorno e mantém S0 no deslocamento', () => {
    const vectorLayer = { ...layer, mode: 'line' as const, maxPowerPct: 50 }
    const gcode = generateMultiLayerGcode({ machine: { ...machine, widthMm: 20, heightMm: 20 }, layers: [{ layer: vectorLayer, objects: [{ kind: 'vector', x: 2, y: 3, widthMm: 10, heightMm: 10, sourceWidthMm: 10, sourceHeightMm: 10, rotation: 0, flipX: false, flipY: false, contours: [{ points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }], closed: false, fill: null, stroke: '#000', fillRule: 'nonzero' }] }] }] })
    expect(gcode).toContain('G0 X2.000 Y17.000 S0')
    expect(gcode).toContain('G1 X12.000 Y17.000 S500')
    expect(gcode).toContain('\nS0\n')
  })
  it('gera hachura de preenchimento', () => {
    const fillLayer = { ...layer, mode: 'fill' as const, lineSpacing: 1, linesPerMm: 1 }
    const gcode = generateMultiLayerGcode({ machine: { ...machine, widthMm: 20, heightMm: 20 }, layers: [{ layer: fillLayer, objects: [{ kind: 'vector', x: 1, y: 1, widthMm: 4, heightMm: 4, sourceWidthMm: 4, sourceHeightMm: 4, rotation: 0, flipX: false, flipY: false, contours: [{ points: [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 4 }, { x: 0, y: 4 }], closed: true, fill: '#000', stroke: null, fillRule: 'evenodd' }] }] }] })
    expect((gcode.match(/G1 X/g) ?? []).length).toBeGreaterThanOrEqual(4)
  })
})

describe('frame e análise', () => {
  it('usa coordenadas máximas como pontos', () => {
    const gcode = generateFrameGcode([{ x: 10, y: 20 }, { x: 30, y: 20 }, { x: 30, y: 40 }, { x: 10, y: 40 }], 3000)
    expect(gcode).toContain('G1 X30.000 Y40.000 S0')
    expect(gcode).not.toContain('X40.000 Y60.000')
    expect(gcode).not.toContain('G92')
  })
  it('estima tempo com o avanço ativo', () => {
    const stats = analyzeGcode(['G21', 'G90', 'G0 F3000', 'G0 X30 Y0', 'G1 F600', 'G1 X30 Y60 S500'].join('\n'))
    expect(stats.estimatedTimeMin).toBeCloseTo(.11, 5)
    expect(stats.widthMm).toBe(30)
    expect(stats.heightMm).toBe(60)
  })
})

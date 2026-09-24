import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/tauri'
import { prepareRasterForCutOutline } from './rasterProcessor'
import { buildCutOutline } from './cutOutline'
import type { CutOutlineResult, CutOutlineSettings, RasterDesignObject } from '@/types'

vi.mock('@tauri-apps/api/tauri', () => ({ invoke: vi.fn() }))
vi.mock('./rasterProcessor', () => ({ prepareRasterForCutOutline: vi.fn() }))
const source = { widthMm: 20, heightMm: 10 } as RasterDesignObject
const settings: CutOutlineSettings = { kind: 'contour', spacingMm: 1, detectionSensitivity: 50, smoothingMm: 0.1 }
const bitmap = { width: 100, height: 50, data: new Uint8ClampedArray(100 * 50 * 4), colorSpace: 'srgb' } as ImageData
const result: CutOutlineResult = {
  contours: [{ points: [{ x: 0, y: 0 }, { x: 12, y: 0 }, { x: 12, y: 7 }, { x: 0, y: 7 }], closed: true, fill: null, stroke: '#dc2626', fillRule: 'nonzero' }],
  widthMm: 12, heightMm: 7, centerXmm: 9, centerYmm: 4,
}
let workerCalls = 0
class TestWorker {
  onmessage?: (event: unknown) => void
  onerror?: (event: unknown) => void
  postMessage(message: { id: number }) {
    workerCalls++
    queueMicrotask(() => this.onmessage?.({ data: { id: message.id, result } }))
  }
  terminate() {}
}
beforeEach(() => {
  vi.clearAllMocks()
  workerCalls = 0
  vi.stubGlobal('Worker', TestWorker)
  vi.mocked(prepareRasterForCutOutline).mockResolvedValue(bitmap)
  vi.mocked(invoke).mockResolvedValue(result)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('corte destacado: contrato com Rust e fallback explícito', () => {
  it('envia pixels RGBA e unidades físicas para o comando novo, preservando o resultado', async () => {
    expect(await buildCutOutline(source, settings)).toEqual(result)
    expect(invoke).toHaveBeenCalledWith('create_cut_outline_v2', {
      width: 100, height: 50, pixels: Array.from(bitmap.data), widthMm: 20, heightMm: 10,
      detectionSensitivity: 50, spacingMm: 1, smoothingMm: 0.1,
    })
    expect(workerCalls).toBe(0)
  })
  it('usa os mesmos pixels preparados para a sobreposição da prévia', async () => {
    await buildCutOutline(source, settings, bitmap)
    expect(prepareRasterForCutOutline).not.toHaveBeenCalled()
  })
  it.each(['empty_mask', 'invalid_input'])('não esconde erro %s com resultado antigo', async code => {
    vi.mocked(invoke).mockRejectedValue({ code, message: 'Mensagem do Rust' })
    await expect(buildCutOutline(source, settings)).rejects.toThrow('Mensagem do Rust')
    expect(workerCalls).toBe(0)
  })
  it.each(['comando indisponível', { code: 'processing', message: 'Falha da biblioteca' }])('marca o fallback com aviso de precisão: %s', async reason => {
    vi.mocked(invoke).mockRejectedValue(reason)
    const fallback = await buildCutOutline(source, settings)
    expect(fallback.contours).toEqual(result.contours)
    expect(fallback.warning).toContain('margem aproximada')
    expect(workerCalls).toBe(1)
  })
  it.each(['circle', 'square'] as const)('preserva o modo %s sem invocar o Rust', async kind => {
    expect(await buildCutOutline(source, { ...settings, kind })).toEqual(result)
    expect(invoke).not.toHaveBeenCalled()
    expect(workerCalls).toBe(1)
  })
  it.each([{ spacingMm: -1 }, { spacingMm: NaN }, { smoothingMm: -1 }, { smoothingMm: Infinity }])('rejeita parâmetros inválidos antes de processar', async invalid => {
    await expect(buildCutOutline(source, { ...settings, ...invalid })).rejects.toThrow()
    expect(invoke).not.toHaveBeenCalled()
    expect(workerCalls).toBe(0)
  })
})

/// <reference lib="webworker" />
import type { CutOutlineSettings } from '@/types'
import { generateCutOutline } from './cutOutline'

interface CutOutlineRequest {
  id: number
  width: number
  height: number
  pixels: ArrayBuffer
  widthMm: number
  heightMm: number
  settings: CutOutlineSettings
}

self.onmessage = (event: MessageEvent<CutOutlineRequest>) => {
  const request = event.data
  try {
    const result = generateCutOutline({ width: request.width, height: request.height, data: new Uint8ClampedArray(request.pixels) }, request.widthMm, request.heightMm, request.settings)
    self.postMessage({ id: request.id, result })
  } catch (error) {
    self.postMessage({ id: request.id, error: error instanceof Error ? error.message : String(error) })
  }
}

export {}

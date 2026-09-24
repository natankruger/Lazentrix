/**
 * Image processing utilities for laser engraving.
 * Uses browser Canvas API + Jimp for image manipulation.
 */

export interface ProcessedImage {
  imageData: ImageData
  width: number
  height: number
  dataUrl: string
}

export function fitPixelDimensions(
  width: number,
  height: number,
  maxDimension = 4_096,
  maxPixels = 16_000_000
): { width: number; height: number } {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new Error('Invalid source image dimensions')
  }
  const scale = Math.min(1, maxDimension / width, maxDimension / height, Math.sqrt(maxPixels / (width * height)))
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  }
}

export async function loadImageFromFile(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => { URL.revokeObjectURL(url); resolve(img) }
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Failed to load image')) }
    img.src = url
  })
}

export async function loadImageFromDataUrl(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('Failed to load image from data URL'))
    img.src = dataUrl
  })
}

export function imageToPixelData(
  img: HTMLImageElement,
  targetWidth: number,
  targetHeight: number
): ImageData {
  const canvas = document.createElement('canvas')
  canvas.width = targetWidth
  canvas.height = targetHeight
  const ctx = canvas.getContext('2d')!
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(img, 0, 0, targetWidth, targetHeight)
  return ctx.getImageData(0, 0, targetWidth, targetHeight)
}

export function applyGrayscale(
  imageData: ImageData,
  options: {
    brightness?: number  
    contrast?: number    
    gamma?: number       
    invert?: boolean
    dither?: boolean
    ditherAlgorithm?: 'floyd-steinberg' | 'atkinson' | 'stucki' | 'jarvis'
  } = {}
): ImageData {
  const {
    brightness = 0,
    contrast = 0,
    gamma = 1.0,
    invert = false,
    dither = false,
    ditherAlgorithm = 'floyd-steinberg',
  } = options

  const data = new Uint8ClampedArray(imageData.data)
  const w = imageData.width
  const h = imageData.height

  const contrastFactor = (259 * (contrast + 255)) / (255 * (259 - contrast))

  for (let i = 0; i < data.length; i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2]

    let gray = r * 0.299 + g * 0.587 + b * 0.114

    gray += brightness * 2.55

    gray = contrastFactor * (gray - 128) + 128

    gray = Math.max(0, Math.min(255, gray))

    if (gamma !== 1.0 && Number.isFinite(gamma) && gamma > 0) {
      gray = 255 * Math.pow(gray / 255, 1 / gamma)
    }

    gray = Math.max(0, Math.min(255, gray))

    if (invert) gray = 255 - gray

    data[i] = data[i + 1] = data[i + 2] = Math.round(gray)
  }

  if (dither) {
    switch (ditherAlgorithm) {
      case 'atkinson':
        applyAtkinsonDither(data, w, h)
        break
      case 'stucki':
        applyStuckiDither(data, w, h)
        break
      case 'jarvis':
        applyJarvisDither(data, w, h)
        break
      case 'floyd-steinberg':
      default:
        applyFSDither(data, w, h)
        break
    }
  }

  return new ImageData(data, w, h)
}

function applyFSDither(data: Uint8ClampedArray, w: number, h: number): void {
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4
      const old = data[idx]
      const newVal = old < 128 ? 0 : 255
      const err = old - newVal

      data[idx] = data[idx + 1] = data[idx + 2] = newVal

      if (x + 1 < w) setPx(data, w, x + 1, y, err * 7 / 16)
      if (y + 1 < h) {
        if (x - 1 >= 0) setPx(data, w, x - 1, y + 1, err * 3 / 16)
        setPx(data, w, x, y + 1, err * 5 / 16)
        if (x + 1 < w) setPx(data, w, x + 1, y + 1, err * 1 / 16)
      }
    }
  }
}

function applyAtkinsonDither(data: Uint8ClampedArray, w: number, h: number): void {
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4
      const old = data[idx]
      const newVal = old < 128 ? 0 : 255
      const err = Math.round((old - newVal) / 8)

      data[idx] = data[idx + 1] = data[idx + 2] = newVal

      if (x + 1 < w) setPx(data, w, x + 1, y, err)
      if (x + 2 < w) setPx(data, w, x + 2, y, err)
      if (y + 1 < h) {
        if (x - 1 >= 0) setPx(data, w, x - 1, y + 1, err)
        setPx(data, w, x, y + 1, err)
        if (x + 1 < w) setPx(data, w, x + 1, y + 1, err)
      }
      if (y + 2 < h) setPx(data, w, x, y + 2, err)
    }
  }
}

function applyStuckiDither(data: Uint8ClampedArray, w: number, h: number): void {
  const matrix = [
    [0, 0, 0, 8, 4],
    [2, 4, 8, 4, 2],
    [1, 2, 4, 2, 1],
  ]
  applyMatrixDither(data, w, h, matrix, 42)
}

function applyJarvisDither(data: Uint8ClampedArray, w: number, h: number): void {
  const matrix = [
    [0, 0, 0, 7, 5],
    [3, 5, 7, 5, 3],
    [1, 3, 5, 3, 1],
  ]
  applyMatrixDither(data, w, h, matrix, 48)
}

function applyMatrixDither(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  matrix: number[][],
  divisor: number
): void {
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4
      const old = data[idx]
      const newVal = old < 128 ? 0 : 255
      const err = old - newVal

      data[idx] = data[idx + 1] = data[idx + 2] = newVal

      for (let my = 0; my < matrix.length; my++) {
        for (let mx = 0; mx < matrix[my].length; mx++) {
          const weight = matrix[my][mx]
          if (weight === 0) continue
          const targetX = x + mx - 2
          const targetY = y + my
          if (targetX >= 0 && targetX < w && targetY >= 0 && targetY < h) {
            setPx(data, w, targetX, targetY, (err * weight) / divisor)
          }
        }
      }
    }
  }
}

function setPx(data: Uint8ClampedArray, w: number, x: number, y: number, addVal: number): void {
  const idx = (y * w + x) * 4
  const v = clamp(data[idx] + addVal)
  data[idx] = data[idx + 1] = data[idx + 2] = v
}

function clamp(v: number): number {
  return Math.max(0, Math.min(255, Math.round(v)))
}

export function imageDataToDataUrl(imageData: ImageData): string {
  const canvas = document.createElement('canvas')
  canvas.width = imageData.width
  canvas.height = imageData.height
  const ctx = canvas.getContext('2d')!
  ctx.putImageData(imageData, 0, 0)
  return canvas.toDataURL('image/png')
}

export function resizeImageData(
  imageData: ImageData,
  targetWidth: number,
  targetHeight: number
): ImageData {
  if (!Number.isInteger(targetWidth) || !Number.isInteger(targetHeight) || targetWidth < 1 || targetHeight < 1) {
    throw new Error('Target image dimensions must be positive integers')
  }
  const canvas = document.createElement('canvas')
  canvas.width = imageData.width
  canvas.height = imageData.height
  const ctx = canvas.getContext('2d')!
  ctx.putImageData(imageData, 0, 0)

  const canvas2 = document.createElement('canvas')
  canvas2.width = targetWidth
  canvas2.height = targetHeight
  const ctx2 = canvas2.getContext('2d')!
  ctx2.imageSmoothingEnabled = true
  ctx2.imageSmoothingQuality = 'high'
  ctx2.drawImage(canvas, 0, 0, targetWidth, targetHeight)
  return ctx2.getImageData(0, 0, targetWidth, targetHeight)
}

export function mmToPixels(mm: number, dpi: number): number {
  return Math.round((mm / 25.4) * dpi)
}

export function pixelsToMm(pixels: number, dpi: number): number {
  return (pixels / dpi) * 25.4
}

export function getPowerCurve(
  minPower: number,
  maxPower: number,
  steps = 10
): Array<{ brightness: number; power: number }> {
  return Array.from({ length: steps + 1 }, (_, i) => {
    const brightness = i / steps
    const power = Math.round(minPower + (1 - brightness) * (maxPower - minPower))
    return { brightness, power }
  })
}

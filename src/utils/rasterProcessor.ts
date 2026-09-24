import type { RasterDesignObject } from '@/types'
import { applyGrayscale, imageDataToDataUrl, loadImageFromDataUrl } from '@/utils/imageProcessor'

async function renderRaster(object: RasterDesignObject, maxPixels: number, dither: boolean, grayscale = true): Promise<ImageData> {
  const image = await loadImageFromDataUrl(object.originalDataUrl)
  const sourceX = Math.round(image.naturalWidth * object.crop.x)
  const sourceY = Math.round(image.naturalHeight * object.crop.y)
  const sourceWidth = Math.max(1, Math.round(image.naturalWidth * object.crop.width))
  const sourceHeight = Math.max(1, Math.round(image.naturalHeight * object.crop.height))
  const scale = Math.min(1, Math.sqrt(maxPixels / (sourceWidth * sourceHeight)))
  const width = Math.max(1, Math.round(sourceWidth * scale))
  const height = Math.max(1, Math.round(sourceHeight * scale))
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d', { willReadFrequently: true })!
  context.save()
  context.translate(object.flipX ? width : 0, object.flipY ? height : 0)
  context.scale(object.flipX ? -1 : 1, object.flipY ? -1 : 1)
  context.drawImage(image, sourceX, sourceY, sourceWidth, sourceHeight, 0, 0, width, height)
  context.restore()
  const raw = context.getImageData(0, 0, width, height)
  if (!grayscale) return raw
  const processed = applyGrayscale(raw, {
    brightness: object.brightness,
    contrast: object.contrast,
    gamma: object.gamma,
    dither,
    ditherAlgorithm: object.ditherAlgorithm,
  })
  return processed
}

export async function processRasterObject(object: RasterDesignObject): Promise<{ dataUrl: string; imageData: ImageData }> {
  if (object.processedDataUrl && object.imagePixelData) return { dataUrl: object.processedDataUrl, imageData: object.imagePixelData }
  const processed = await renderRaster(object, 4_000_000, object.dither)
  const dataUrl = imageDataToDataUrl(processed)
  object.processedDataUrl = dataUrl
  object.imagePixelData = processed
  return { dataUrl, imageData: processed }
}

export function prepareRasterForVectorization(object: RasterDesignObject, maxPixels: number): Promise<ImageData> {
  return renderRaster(object, maxPixels, false)
}

export function prepareRasterForCutOutline(object: RasterDesignObject, maxPixels: number): Promise<ImageData> {
  return renderRaster(object, maxPixels, false, false)
}

export function invalidateRaster(object: RasterDesignObject) {
  object.processedDataUrl = null
  object.imagePixelData = null
}

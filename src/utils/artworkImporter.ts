import type {
  DesignObject,
  GroupDesignObject,
  ImportResult,
  LayerMode,
  RasterDesignObject,
  SuggestedLayer,
  VectorDesignObject,
} from '@/types'
import { cloneData, makeId, type useAppStore } from '@/stores/appStore'
import { normalizeContours, parseSvgDocument } from '@/utils/vectorGeometry'
import { parseLacFile } from '@/utils/lacImporter'
import { fitObjectsToWorkArea } from '@/utils/designGeometry'

const MAX_ARTWORK_BYTES = 100 * 1024 * 1024

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('Não foi possível decodificar a imagem.'))
    image.src = url
  })
}

function readRasterDpi(buffer: ArrayBuffer, mime: string): number | null {
  const bytes = new Uint8Array(buffer)
  const view = new DataView(buffer)
  if (mime === 'image/png' && bytes.length > 32) {
    for (let index = 8; index + 13 < bytes.length;) {
      const length = view.getUint32(index)
      const type = String.fromCharCode(...bytes.slice(index + 4, index + 8))
      if (type === 'pHYs' && length >= 9 && bytes[index + 16] === 1) {
        const pixelsPerMeter = view.getUint32(index + 8)
        const dpi = pixelsPerMeter * 0.0254
        return dpi >= 20 && dpi <= 2400 ? dpi : null
      }
      index += 12 + length
    }
  }
  if ((mime === 'image/jpeg' || mime === 'image/jpg') && bytes.length > 18 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let index = 2
    while (index + 12 < bytes.length) {
      if (bytes[index] !== 0xff) break
      const marker = bytes[index + 1]
      const length = view.getUint16(index + 2)
      if (marker === 0xe0 && String.fromCharCode(...bytes.slice(index + 4, index + 9)) === 'JFIF\0') {
        const units = bytes[index + 11]
        const density = view.getUint16(index + 12)
        if (units === 1) return density
        if (units === 2) return density * 2.54
      }
      if (length < 2) break
      index += 2 + length
    }
  }
  return null
}

async function rasterToSafePng(file: File) {
  const sourceUrl = await readAsDataUrl(file)
  const image = await loadImage(sourceUrl)
  const maxPixels = 16_000_000
  const scale = Math.min(1, Math.sqrt(maxPixels / Math.max(1, image.naturalWidth * image.naturalHeight)))
  const width = Math.max(1, Math.round(image.naturalWidth * scale))
  const height = Math.max(1, Math.round(image.naturalHeight * scale))
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d', { willReadFrequently: true })!
  context.drawImage(image, 0, 0, width, height)
  return { dataUrl: canvas.toDataURL('image/png'), width, height, sourceWidth: image.naturalWidth, sourceHeight: image.naturalHeight }
}

async function importRaster(file: File, workArea: { widthMm: number; heightMm: number }, offset = 0): Promise<ImportResult> {
  const [safe, buffer] = await Promise.all([rasterToSafePng(file), file.arrayBuffer()])
  const dpi = readRasterDpi(buffer, file.type) ?? 96
  const sizeEstimated = readRasterDpi(buffer, file.type) === null
  let widthMm = safe.sourceWidth / dpi * 25.4
  let heightMm = safe.sourceHeight / dpi * 25.4
  const fitScale = Math.min(1, workArea.widthMm * 0.8 / widthMm, workArea.heightMm * 0.8 / heightMm)
  widthMm *= fitScale
  heightMm *= fitScale
  const layerKey = 'image:#111827'
  const object: RasterDesignObject = {
    id: makeId('raster'), kind: 'raster', name: file.name.replace(/\.[^.]+$/, ''), layerId: layerKey, parentId: null,
    x: Math.max(0, (workArea.widthMm - widthMm) / 2 + offset), y: Math.max(0, (workArea.heightMm - heightMm) / 2 + offset),
    widthMm, heightMm, sourceWidthMm: widthMm, sourceHeightMm: heightMm, rotation: 0, flipX: false, flipY: false,
    visible: true, locked: false, sourceColor: '#111827', originalDataUrl: safe.dataUrl, processedDataUrl: null,
    imagePixelData: null, pixelWidth: safe.width, pixelHeight: safe.height, crop: { x: 0, y: 0, width: 1, height: 1 },
    brightness: 0, contrast: 0, gamma: 1, dither: false, ditherAlgorithm: 'floyd-steinberg', conversionTool: 'scanline',
    scanDirection: 'horizontal', linesPerMm: 10, sizeEstimated,
  }
  return {
    objects: [object],
    suggestedLayers: [{ key: layerKey, color: '#111827', name: 'Gravação', mode: 'image' }],
    warnings: sizeEstimated ? [`${file.name}: sem DPI informado; tamanho calculado a 96 DPI.`] : [],
  }
}

function layerSuggestion(color: string, mode: LayerMode): SuggestedLayer {
  const normalized = /^#[0-9a-f]{6}$/i.test(color) ? color : '#111827'
  return { key: `${mode}:${normalized.toLowerCase()}`, color: normalized, name: mode === 'fill' ? 'Preenchimento' : 'Corte', mode }
}

async function importSvg(file: File, workArea: { widthMm: number; heightMm: number }, offset = 0): Promise<ImportResult> {
  const parsed = parseSvgDocument(await file.text())
  const fitScale = Math.min(1, workArea.widthMm * 0.8 / parsed.widthMm, workArea.heightMm * 0.8 / parsed.heightMm)
  const artworkWidth = parsed.widthMm * fitScale
  const artworkHeight = parsed.heightMm * fitScale
  const baseX = Math.max(0, (workArea.widthMm - artworkWidth) / 2 + offset)
  const baseY = Math.max(0, (workArea.heightMm - artworkHeight) / 2 + offset)
  const objects: DesignObject[] = []
  const suggestions = new Map<string, SuggestedLayer>()
  const rootGroup: GroupDesignObject = { id: makeId('group'), kind: 'group', name: file.name.replace(/\.svg$/i, ''), parentId: null, childIds: [], visible: true, locked: false }
  const groups = new Map<string, GroupDesignObject>()
  groups.set('', rootGroup)
  objects.push(rootGroup)

  const ensureGroup = (path: string[]) => {
    let parent = rootGroup
    path.forEach((name, index) => {
      const key = path.slice(0, index + 1).join('\u001f')
      let group = groups.get(key)
      if (!group) {
        group = { id: makeId('group'), kind: 'group', name, parentId: parent.id, childIds: [], visible: true, locked: false }
        groups.set(key, group)
        parent.childIds.push(group.id)
        objects.push(group)
      }
      parent = group
    })
    return parent
  }

  for (const element of parsed.elements) {
    const normalized = normalizeContours(element.contours)
    const mode: LayerMode = element.contours.some(contour => contour.fill) && !element.contours.some(contour => contour.stroke) ? 'fill' : 'line'
    const suggestion = layerSuggestion(element.color, mode)
    suggestions.set(suggestion.key, suggestion)
    const parent = ensureGroup(element.groupPath)
    const vector: VectorDesignObject = {
      id: makeId('vector'), kind: 'vector', name: element.name, layerId: suggestion.key, parentId: parent.id,
      x: baseX + normalized.bounds.minX * fitScale, y: baseY + normalized.bounds.minY * fitScale,
      widthMm: normalized.bounds.width * fitScale, heightMm: normalized.bounds.height * fitScale,
      sourceWidthMm: normalized.bounds.width, sourceHeightMm: normalized.bounds.height,
      rotation: 0, flipX: false, flipY: false, visible: true, locked: false, sourceColor: suggestion.color,
      contours: normalized.contours,
    }
    parent.childIds.push(vector.id)
    objects.push(vector)
  }
  if (rootGroup.childIds.length === 1) {
    const only = objects.find(object => object.id === rootGroup.childIds[0])
    if (only) only.parentId = null
    objects.splice(objects.indexOf(rootGroup), 1)
  }
  return {
    objects,
    suggestedLayers: [...suggestions.values()],
    warnings: [...parsed.warnings, ...(parsed.sizeEstimated ? [`${file.name}: tamanho físico estimado a 96 DPI.`] : [])],
  }
}

export async function importArtworkFiles(files: File[], workArea: { widthMm: number; heightMm: number; x?: number; y?: number }, machineArea = workArea): Promise<ImportResult> {
  const merged: ImportResult = { objects: [], suggestedLayers: [], warnings: [] }
  const suggestions = new Map<string, SuggestedLayer>()
  const objectsToFit: DesignObject[] = []
  for (let index = 0; index < files.length; index++) {
    const file = files[index]
    if (file.size > MAX_ARTWORK_BYTES) throw new Error(`${file.name}: arquivo excede 100 MB.`)
    const name = file.name.toLowerCase()
    let result: ImportResult
    if (name.endsWith('.lac')) result = await parseLacFile(file, { widthMm: machineArea.widthMm, heightMm: machineArea.heightMm })
    else if (name.endsWith('.svg') || file.type === 'image/svg+xml') result = await importSvg(file, workArea, index * 4)
    else if (file.type.startsWith('image/')) result = await importRaster(file, workArea, index * 4)
    else throw new Error(`${file.name}: formato não suportado.`)
    if (!name.endsWith('.lac')) objectsToFit.push(...result.objects)
    if (result.plates?.length) (merged.plates ??= []).push(...result.plates)
    merged.objects.push(...result.objects)
    result.suggestedLayers.forEach(layer => suggestions.set(layer.key, layer))
    merged.warnings.push(...result.warnings)
  }
  merged.suggestedLayers = [...suggestions.values()]
  fitObjectsToWorkArea(objectsToFit, workArea)
  for (const object of objectsToFit) if (object.kind !== 'group') { object.x += workArea.x ?? 0; object.y += workArea.y ?? 0 }
  return merged
}

export async function importArtworkToStore(store: ReturnType<typeof useAppStore>, files: File[], importer = importArtworkFiles) {
  const id = store.activePlateId, runtime = store.activeRuntime, revision = runtime.revision
  store.assertEditable(id)
  const result = await importer(files, cloneData(store.activePlate.material), { widthMm: store.machine.widthMm, heightMm: store.machine.heightMm })
  if (store.plateRuntimes[id] !== runtime || runtime.revision !== revision) throw new Error('A mesa mudou durante a importação. Importe novamente.')
  store.addImportResult(result, id)
}

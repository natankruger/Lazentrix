import JSZip from 'jszip'
import type { DesignObject, GroupDesignObject, ImportResult, LayerMode, RasterDesignObject, SuggestedLayer, VectorDesignObject } from '@/types'
import { makeId } from '@/stores/appStore'
import { applyMatrix, contourBounds, flattenPathData, multiplyMatrix, normalizeContours, type Matrix2D } from '@/utils/vectorGeometry'
import { validateObjectInWorkArea } from '@/utils/designGeometry'

const MAX_LAC_BYTES = 100 * 1024 * 1024
const MAX_ENTRY_BYTES = 50 * 1024 * 1024
const MAX_TOTAL_UNCOMPRESSED_BYTES = 200 * 1024 * 1024
const MAX_ARCHIVE_ENTRIES = 5_000
const LAC_GROUP_TYPES = new Set(['AttachedGroup', 'ModelGroup'])

function entrySize(entry: JSZip.JSZipObject): number {
  return Number((entry as JSZip.JSZipObject & { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ?? 0)
}

function lacPathToSvg(pathData: unknown): string {
  if (typeof pathData !== 'string' || pathData.length > 2_000_000) throw new Error('caminho inválido')
  const tokens: string[] = []
  const pattern = /[a-zA-Z]|[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g
  let end = 0
  for (const match of pathData.matchAll(pattern)) {
    if (!/^[\s,]*$/.test(pathData.slice(end, match.index))) throw new Error('caminho inválido')
    tokens.push(match[0])
    end = match.index! + match[0].length
  }
  if (!/^[\s,]*$/.test(pathData.slice(end)) || tokens[0] !== 'M') throw new Error('caminho inválido')
  const result: string[] = []
  let command = ''
  for (let i = 0; i < tokens.length;) {
    if (/^[a-zA-Z]$/.test(tokens[i])) command = tokens[i++]
    if (!['M', 'L', 'C', 'Z', 'z'].includes(command)) throw new Error(`comando de caminho “${command}” não suportado`)
    if (command.toUpperCase() === 'Z') {
      result.push('Z')
      command = ''
      continue
    }
    const count = command === 'C' ? 6 : 2
    const values = tokens.slice(i, i + count).map(Number)
    if (values.length !== count || !values.every(Number.isFinite)) throw new Error('caminho inválido: coordenadas incompletas')
    // Bambu Suite serializes cubics as endpoint, control 1, control 2.
    const svgValues = command === 'C' ? [...values.slice(2), ...values.slice(0, 2)] : values
    result.push(`${command} ${svgValues.join(' ')}`)
    i += count
    if (command === 'M') command = 'L'
  }
  return result.join(' ')
}

function parseColor(rawColor: unknown): string {
  if (typeof rawColor === 'number') return `#${Math.max(0, Math.min(0xffffff, rawColor)).toString(16).padStart(6, '0')}`
  if (typeof rawColor === 'string') {
    if (/^#[0-9a-f]{6}$/i.test(rawColor)) return rawColor
    const values = rawColor.trim().split(/\s+/).map(Number)
    if (values.length >= 3 && values.slice(0, 3).every(Number.isFinite)) {
      return `#${values.slice(0, 3).map(value => Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, '0')).join('')}`
    }
  }
  return '#111827'
}

function parseLacMatrix(raw: unknown): Matrix2D {
  if (raw == null) return [1, 0, 0, 1, 0, 0]
  if (typeof raw !== 'string') throw new Error('transformação inválida')
  const values = raw.trim().split(/\s+/).map(Number)
  if (values.length !== 6 || !values.every(Number.isFinite)) throw new Error('transformação inválida')
  return values as Matrix2D
}

function layerHint(color: string, mode: LayerMode): SuggestedLayer {
  const key = `${mode}:${color.toLowerCase()}`
  return { key, color, name: mode === 'image' ? 'Gravação' : mode === 'fill' ? 'Preenchimento' : 'Corte', mode }
}

export async function parseLacFile(file: File, workArea = { widthMm: 200, heightMm: 200 }): Promise<ImportResult> {
  if (file.size > MAX_LAC_BYTES) throw new Error('Arquivo .lac excede o limite de 100 MB.')
  const zip = await JSZip.loadAsync(await file.arrayBuffer())
  const entries = Object.values(zip.files)
  if (entries.length > MAX_ARCHIVE_ENTRIES) throw new Error('Arquivo .lac contém entradas demais.')
  const totalSize = entries.reduce((total, entry) => total + entrySize(entry), 0)
  if (totalSize > MAX_TOTAL_UNCOMPRESSED_BYTES || entries.some(entry => entrySize(entry) > MAX_ENTRY_BYTES)) {
    throw new Error('Conteúdo descompactado do .lac excede os limites de segurança.')
  }

  const modelFile = zip.file('2D/2dmodel.json')
  if (!modelFile) throw new Error('O .lac não contém 2D/2dmodel.json.')
  const model = JSON.parse(await modelFile.async('text'))
  const canvas = model?.canvas_list?.[0]
  if (!canvas || !Array.isArray(canvas.obj_list)) throw new Error('Estrutura 2D do .lac inválida.')
  if (canvas.obj_list.length > 10_000) throw new Error('O .lac contém objetos demais.')

  const warnings: string[] = []
  if (model.canvas_list.length > 1) warnings.push('O .lac contém vários canvases; apenas o primeiro foi importado.')
  const objectMap = new Map<number, any>(canvas.obj_list.map((object: any) => [Number(object.obj_id), object]))
  const referenced = new Set<number>([
    ...(canvas.components ?? []),
    ...canvas.obj_list.flatMap((object: any) => object.components ?? []),
  ].map((component: any) => Number(component.obj_id)))
  const processModes = new Map<number, LayerMode>()
  const settingsFile = zip.file('Metadata2D/project_settings.json')
  if (settingsFile) {
    try {
      const settings = JSON.parse(await settingsFile.async('text'))
      const canvasSettings = settings?.canvas_settings?.find((item: any) => item.index === canvas.index)
      for (const value of canvasSettings?.object_settings ?? []) {
        const type = String(value.process_type ?? '')
        if (!['LaserImageEngrave', 'LaserFillEngrave', 'LaserLineEngrave', 'LaserLineCut'].includes(type)) {
          warnings.push(`Objeto ${value.obj_id}: operação “${type}” não suportada; modo de linha usado como padrão.`)
        }
        processModes.set(Number(value.obj_id), type === 'LaserImageEngrave' ? 'image' : type === 'LaserFillEngrave' ? 'fill' : 'line')
      }
    } catch { warnings.push('Configurações de operação inválidas; vetores importados em modo de linha.') }
  } else {
    warnings.push('O .lac não contém configurações de operação; vetores importados em modo de linha.')
  }

  const objects: DesignObject[] = []
  const suggestions = new Map<string, SuggestedLayer>()
  const visited = new Set<number>()
  let instanceCount = 0

  const visit = async (component: any, parentMatrix: Matrix2D, parentId: string | null, ancestors = new Set<number>()): Promise<string | null> => {
    if (++instanceCount > 10_000) throw new Error('O .lac contém instâncias demais.')
    const sourceId = Number(component?.obj_id)
    const source = objectMap.get(sourceId)
    if (!source) {
      warnings.push(`Referência ao objeto ${sourceId} não encontrada.`)
      return null
    }
    visited.add(sourceId)
    const label = source.name || `Objeto ${sourceId}`
    if (ancestors.has(sourceId) || ancestors.size >= 128) {
      warnings.push(`${label}: hierarquia circular ou profunda demais ignorada.`)
      return null
    }
    let matrix: Matrix2D
    try { matrix = multiplyMatrix(parentMatrix, parseLacMatrix(component?.transform)) }
    catch (error) { warnings.push(`${label}: ${(error as Error).message}; objeto ignorado.`); return null }
    if (LAC_GROUP_TYPES.has(source.type)) {
      const group: GroupDesignObject = { id: makeId('group'), kind: 'group', name: source.name || `Grupo ${sourceId}`, parentId, childIds: [], visible: true, locked: false }
      objects.push(group)
      const nextAncestors = new Set([...ancestors, sourceId])
      for (const child of source.components ?? []) {
        const childId = await visit(child, matrix, group.id, nextAncestors)
        if (childId) group.childIds.push(childId)
      }
      if (group.childIds.length) return group.id
      objects.splice(objects.indexOf(group), 1)
      return null
    }

    const color = parseColor(source.color)
    const requestedMode = processModes.get(sourceId)
    if (source.type === 'PathObject') {
      let pathData: string
      try { pathData = lacPathToSvg(source.path_data) }
      catch (error) {
        warnings.push(`${label}: ${(error as Error).message}; objeto ignorado.`)
        return null
      }
      const mode: LayerMode = requestedMode === 'fill' ? 'fill' : 'line'
      const hint = layerHint(color, mode)
      const flattened = flattenPathData(pathData, matrix, 0.05, { fill: mode === 'fill' ? color : null, stroke: mode === 'fill' ? null : color, fillRule: 'nonzero' })
      if (!flattened.length || flattened.some(contour => contour.points.some(point => !Number.isFinite(point.x) || !Number.isFinite(point.y)))) {
        warnings.push(`${label}: caminho vazio ou inválido ignorado.`)
        return null
      }
      for (const contour of flattened) {
        const first = contour.points[0], last = contour.points[contour.points.length - 1]
        contour.closed ||= source.is_closed === true || Math.hypot(first.x - last.x, first.y - last.y) <= 1e-6
      }
      suggestions.set(hint.key, hint)
      const normalized = normalizeContours(flattened)
      const vector: VectorDesignObject = {
        id: makeId('vector'), kind: 'vector', name: source.name || `Caminho ${sourceId}`, layerId: hint.key, parentId,
        x: normalized.bounds.minX, y: normalized.bounds.minY, widthMm: normalized.bounds.width, heightMm: normalized.bounds.height,
        sourceWidthMm: normalized.bounds.width, sourceHeightMm: normalized.bounds.height, rotation: 0, flipX: false, flipY: false,
        visible: true, locked: false, sourceColor: color, contours: normalized.contours,
      }
      objects.push(vector)
      return vector.id
    }

    if (source.type === 'RasterImage' && source.file_name) {
      const matchedKey = Object.keys(zip.files).find(name => name.endsWith(String(source.file_name)))
      const imageFile = matchedKey ? zip.file(matchedKey) : null
      if (!imageFile) {
        warnings.push(`${source.name || source.file_name}: imagem interna não encontrada.`)
        return null
      }
      const widthPx = Math.max(1, Number(source.width) || 1)
      const heightPx = Math.max(1, Number(source.height) || 1)
      const sx = Math.hypot(matrix[0], matrix[1])
      const sy = Math.hypot(matrix[2], matrix[3])
      const center = applyMatrix({ x: widthPx / 2, y: heightPx / 2 }, matrix)
      const widthMm = Math.max(0.001, widthPx * sx)
      const heightMm = Math.max(0.001, heightPx * sy)
      const colorHint = layerHint(color, 'image')
      suggestions.set(colorHint.key, colorHint)
      const raster: RasterDesignObject = {
        id: makeId('raster'), kind: 'raster', name: source.name || String(source.file_name), layerId: colorHint.key, parentId,
        x: center.x - widthMm / 2, y: center.y - heightMm / 2, widthMm, heightMm, sourceWidthMm: widthMm, sourceHeightMm: heightMm,
        rotation: Math.atan2(matrix[1], matrix[0]) * 180 / Math.PI, flipX: matrix[0] < 0, flipY: matrix[3] < 0,
        visible: true, locked: false, sourceColor: color, originalDataUrl: `data:image/png;base64,${await imageFile.async('base64')}`,
        processedDataUrl: null, imagePixelData: null, pixelWidth: widthPx, pixelHeight: heightPx,
        crop: { x: 0, y: 0, width: 1, height: 1 }, brightness: 0, contrast: 0, gamma: 1, dither: false,
        ditherAlgorithm: 'floyd-steinberg', conversionTool: 'scanline', scanDirection: 'horizontal', linesPerMm: 10, sizeEstimated: false,
      }
      if (Math.abs(matrix[0] * matrix[2] + matrix[1] * matrix[3]) > 0.001) warnings.push(`${raster.name}: inclinação da matriz foi aproximada por escala e rotação.`)
      objects.push(raster)
      return raster.id
    }
    warnings.push(`${label}: tipo “${source.type}” não suportado; objeto ignorado.`)
    return null
  }

  for (const component of canvas.components ?? []) await visit(component, [1, 0, 0, 1, 0, 0], null)
  for (const source of canvas.obj_list) {
    if (visited.has(Number(source.obj_id)) || referenced.has(Number(source.obj_id)) || LAC_GROUP_TYPES.has(source.type)) continue
    warnings.push(`${source.name || `Objeto ${source.obj_id}`}: sem componente de posicionamento; coordenadas locais preservadas.`)
    await visit({ obj_id: source.obj_id, transform: '1 0 0 1 0 0' }, [1, 0, 0, 1, 0, 0], null)
  }

  if (!objects.some(object => object.kind !== 'group')) throw new Error(`Nenhuma arte compatível foi encontrada no .lac. ${warnings.slice(0, 5).join(' ')}`.trim())
  if (objects.some(object => object.kind !== 'group' && !validateObjectInWorkArea(object, workArea).inside)) {
    warnings.push('A arte .lac ultrapassa a mesa; tamanho e posição originais foram preservados. Ajuste a arte ou a mesa antes de gerar o G-code.')
  }
  warnings.push('Configurações e comandos da máquina de origem foram ignorados por segurança.')
  return { objects, suggestedLayers: [...suggestions.values()], warnings }
}

export { contourBounds }

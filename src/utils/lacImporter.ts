import JSZip from 'jszip'
import type { DesignObject, GroupDesignObject, ImportResult, ImportedPlate, LayerMode, RasterDesignObject, SuggestedLayer, VectorDesignObject } from '@/types'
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
  const canvases = model?.canvas_list
  if (!Array.isArray(canvases) || !canvases.length || canvases.some(c => !Array.isArray(c.obj_list))) throw new Error('Estrutura 2D do .lac inválida.')
  if (canvases.reduce((count, c) => count + c.obj_list.length, 0) > 10_000) throw new Error('O .lac contém objetos demais.')
  const warnings: string[] = []
  async function metadata(path: string): Promise<any> {
    const entry = zip.file(path)
    if (!entry) return null
    try { return JSON.parse(await entry.async('text')) }
    catch { warnings.push(`${path}: metadados inválidos; confira as mesas importadas.`); return null }
  }
  const settings = await metadata('Metadata2D/project_settings.json')
  const making = await metadata('Metadata2D/making_result.json')
  const budget = { instances: 0 }
  const imported: ImportedPlate[] = []
  let explicitPlates = canvases.length > 1
  function matchMetadata(items: any[], source: any, position: number, count: number): any {
    if (!Array.isArray(items)) return undefined
    if (source.index != null) {
      const matches = items.filter(item => item.index === source.index)
      return matches.length === 1 ? matches[0] : undefined
    }
    return items.length === count ? items[position] : undefined
  }
  for (const canvas of canvases) {
    const canvasSettings = settings?.canvas_settings?.find((c: any) => c.index === canvas.index)
    const batches: any[] = canvasSettings?.making_batch_list ?? []
    const fabrication = batches.some(b => Array.isArray(b.making_plate_list) && b.making_plate_list.length)
    if (!fabrication) {
      const content = await parseCanvas(zip, canvas, canvasSettings, workArea, budget)
      imported.push({ name: canvas.name || `Mesa ${imported.length + 1}`, material: { name: 'Material', x: 0, y: 0, ...workArea }, content })
      continue
    }
    explicitPlates = true
    const covered = new Set<number>()
    const objectMap = new Map<number, any>(canvas.obj_list.map((o: any) => [Number(o.obj_id), o]))
    const cover = (id: number) => {
      const pending = [id]
      while (pending.length) {
        const current = pending.pop()!
        if (covered.has(current)) continue
        covered.add(current)
        for (const child of objectMap.get(current)?.components ?? []) pending.push(Number(child.obj_id))
      }
    }
    const resultCanvas = making?.canvas_list?.find((c: any) => c.index === canvas.index)
    for (const [batchIndex, batch] of batches.entries()) {
      const sourcePlates: any[] = batch.making_plate_list ?? []
      const resultBatch = matchMetadata(resultCanvas?.making_batch_list, batch, batchIndex, batches.length)
      for (const [plateIndex, plate] of sourcePlates.entries()) {
        if (plate.plate_mirror) throw new Error('Espelhamento de mesa de fabricação não suportado. A importação foi cancelada sem alterar o projeto.')
        if (!Array.isArray(plate.components)) throw new Error('Mesa de fabricação sem componentes válidos.')
        plate.components.forEach((c: any) => cover(Number(c.obj_id)))
        const name = plate.name || `Mesa ${imported.length + 1}`
        const resultPlate = matchMetadata(resultBatch?.making_plate_list, plate, plateIndex, sourcePlates.length)
        const points = resultPlate?.polygon_points
        let dimensions = { ...workArea }
        if (Array.isArray(points) && points.length >= 3 && points.every(p => Number.isFinite(p.x) && Number.isFinite(p.y))) {
          const widthMm = Math.max(...points.map(p => p.x)) - Math.min(...points.map(p => p.x))
          const heightMm = Math.max(...points.map(p => p.y)) - Math.min(...points.map(p => p.y))
          if (widthMm > 0 && heightMm > 0) dimensions = { widthMm, heightMm }
          else warnings.push(`${name}: tamanho do material inválido; usadas as dimensões da máquina.`)
        } else warnings.push(`${name}: tamanho do material não identificado; usadas as dimensões da máquina.`)
        const content = await parseCanvas(zip, { ...canvas, components: plate.components }, canvasSettings, workArea, budget, undefined, false)
        imported.push({ name, material: { name: batch.material_name || 'Material', x: 0, y: 0, ...dimensions }, content })
      }
    }
    const leftovers = await parseCanvas(zip, canvas, canvasSettings, workArea, budget, covered)
    if (leftovers.objects.some(o => o.kind !== 'group')) {
      warnings.push('Artes fora das mesas de fabricação foram preservadas em “Não distribuídos”.')
      imported.push({ name: 'Não distribuídos', material: { name: 'Material', x: 0, y: 0, ...workArea }, content: leftovers })
    }
  }
  if (!imported.some(p => p.content.objects.some(o => o.kind !== 'group'))) throw new Error(`Nenhuma arte compatível foi encontrada no .lac. ${[...warnings, ...imported.flatMap(p => p.content.warnings)].slice(0, 5).join(' ')}`)
  warnings.push('Configurações e comandos da máquina de origem foram ignorados por segurança.')
  if (!explicitPlates) return { ...imported[0].content, warnings: [...warnings, ...imported[0].content.warnings] }
  return { objects: [], suggestedLayers: [], plates: imported, warnings }
}

async function parseCanvas(zip: JSZip, canvas: any, canvasSettings: any, workArea: { widthMm: number; heightMm: number }, budget: { instances: number }, excluded = new Set<number>(), includeOrphans = true): Promise<ImportResult> {
  const warnings: string[] = []
  const objectMap = new Map<number, any>(canvas.obj_list.map((object: any) => [Number(object.obj_id), object]))
  const referenced = new Set<number>([...(canvas.components ?? []), ...canvas.obj_list.flatMap((object: any) => object.components ?? [])].map((component: any) => Number(component.obj_id)))
  const processModes = new Map<number, LayerMode>()
  const unsupportedOperations = new Map<number, string>()
  for (const value of canvasSettings?.object_settings ?? []) {
    const type = String(value.process_type ?? '')
    if (!['LaserImageEngrave', 'LaserFillEngrave', 'LaserLineEngrave', 'LaserLineCut'].includes(type)) unsupportedOperations.set(Number(value.obj_id), type)
    processModes.set(Number(value.obj_id), type === 'LaserImageEngrave' ? 'image' : type === 'LaserFillEngrave' ? 'fill' : 'line')
  }
  if (!canvasSettings) warnings.push('O .lac não contém configurações de operação; vetores importados em modo de linha.')

  const objects: DesignObject[] = []
  const suggestions = new Map<string, SuggestedLayer>()
  const visited = new Set<number>()

  const visit = async (component: any, parentMatrix: Matrix2D, parentId: string | null, ancestors = new Set<number>()): Promise<string | null> => {
    const sourceId = Number(component?.obj_id)
    if (excluded.has(sourceId)) return null
    if (++budget.instances > 10_000) throw new Error('O .lac contém instâncias demais.')
    const source = objectMap.get(sourceId)
    if (!source) {
      warnings.push(`Referência ao objeto ${sourceId} não encontrada.`)
      return null
    }
    if (!visited.has(sourceId) && unsupportedOperations.has(sourceId)) warnings.push(`Objeto ${sourceId}: operação “${unsupportedOperations.get(sourceId)}” não suportada; modo de linha usado como padrão.`)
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
  for (const source of includeOrphans ? canvas.obj_list : []) {
    if (visited.has(Number(source.obj_id)) || referenced.has(Number(source.obj_id)) || LAC_GROUP_TYPES.has(source.type)) continue
    warnings.push(`${source.name || `Objeto ${source.obj_id}`}: sem componente de posicionamento; coordenadas locais preservadas.`)
    await visit({ obj_id: source.obj_id, transform: '1 0 0 1 0 0' }, [1, 0, 0, 1, 0, 0], null)
  }

  if (objects.some(object => object.kind !== 'group' && !validateObjectInWorkArea(object, workArea).inside)) {
    warnings.push('A arte .lac ultrapassa a mesa; tamanho e posição originais foram preservados. Ajuste a arte ou a mesa antes de gerar o G-code.')
  }
  return { objects, suggestedLayers: [...suggestions.values()], warnings }
}

export { contourBounds }

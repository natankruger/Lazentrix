import type { DesignObject, MachineSettings, ProjectFileV2, ProjectFileV3, Plate, RasterDesignObject } from '@/types'
import { cloneData, createLayer, defaultMaterial, makeId, migrateLayer } from '@/stores/appStore'
import { initializeImportedSize } from '@/utils/objectScale'

export const PROJECT_EXTENSIONS = ['.lazentrix', '.lasercnc', '.json']

export function dropKind(files: Pick<File, 'name'>[]) {
  const hasProject = files.some(file => PROJECT_EXTENSIONS.some(extension => file.name.toLowerCase().endsWith(extension)))
  if (!hasProject) return 'artwork'
  return files.length === 1 ? 'project' : 'invalid'
}

function parseLegacyProject(project: any, defaults: MachineSettings): Omit<ProjectFileV2, 'objects'> & { objects: DesignObject[] } {
  if (project?.version === 2 && Array.isArray(project.objects) && Array.isArray(project.layers)) {
    const machine = { ...defaults, ...project.machine }
    return {
      version: 2,
      machine,
      layers: project.layers.map((layer: any, index: number) => migrateLayer(layer, index, machine.laserMode)),
      objects: project.objects.map((object: any) => object.kind === 'raster'
        ? { ...object, processedDataUrl: null, imagePixelData: null } : object),
    }
  }
  if (project?.version !== 1) throw new Error('Formato de projeto não reconhecido.')

  const machine: MachineSettings = {
    ...defaults,
    widthMm: Number(project.workArea?.widthMm ?? defaults.widthMm),
    heightMm: Number(project.workArea?.heightMm ?? defaults.heightMm),
    originAlignment: project.originAlignment ?? defaults.originAlignment,
    travelSpeed: Number(project.laserSettings?.travelSpeed ?? defaults.travelSpeed),
    laserMode: project.laserSettings?.laserMode ?? defaults.laserMode,
    maxS: 1000,
  }
  const oldLayers: any[] = Array.isArray(project.layers) ? project.layers : []
  const layers = oldLayers.map((item: any, index: number) => migrateLayer({
    ...item,
    id: makeId('layer'),
    minPowerPct: Math.max(0, Math.min(100, Number(item.minPower ?? 0) / 10)),
    maxPowerPct: Math.max(0, Math.min(100, Number(item.maxPower ?? 800) / 10)),
  }, index, machine.laserMode))
  if (!layers.length) layers.push(createLayer('image', '#111827', 0, machine.laserMode))
  const objects = (project.objects ?? []).map((item: any, index: number): RasterDesignObject => {
    const layer = layers.find(value => value.color?.toLowerCase() === String(item.layerColor ?? '').toLowerCase()) ?? layers[0]
    return {
      id: item.id ?? makeId('raster'), kind: 'raster', name: item.name ?? `Imagem ${index + 1}`, layerId: layer.id, parentId: null,
      x: Number(item.x ?? 0), y: Number(item.y ?? 0), widthMm: Number(item.widthMm ?? 10), heightMm: Number(item.heightMm ?? 10),
      sourceWidthMm: Number(item.widthMm ?? 10), sourceHeightMm: Number(item.heightMm ?? 10), rotation: Number(item.rotation ?? 0),
      flipX: false, flipY: false, visible: true, locked: false,
      originalDataUrl: item.originalDataUrl, processedDataUrl: null, imagePixelData: null,
      pixelWidth: Number(item.pixelWidth ?? 1), pixelHeight: Number(item.pixelHeight ?? 1), crop: { x: 0, y: 0, width: 1, height: 1 },
      brightness: Number(item.brightness ?? 0), contrast: Number(item.contrast ?? 0), gamma: Number(item.gamma ?? 1),
      dither: !!item.dither, ditherAlgorithm: item.ditherAlgorithm ?? 'floyd-steinberg', conversionTool: item.conversionTool ?? 'scanline',
      scanDirection: item.scanDirection ?? 'horizontal', linesPerMm: Number(item.linesPerMm ?? 10), sizeEstimated: false,
    }
  })
  return { version: 2, layers, objects, machine }
}

export function serializeProject(machine: MachineSettings, plates: Plate[], activePlateId: string): ProjectFileV3 {
  return {
    version: 3, machine: cloneData(machine), activePlateId,
    plates: plates.map(plate => ({
      id: plate.id, name: plate.name, material: cloneData(plate.material), layers: cloneData(plate.layers),
      objects: plate.objects.map(object => object.kind === 'raster'
        ? (({ imagePixelData, processedDataUrl, ...saved }) => cloneData(saved))(object)
        : cloneData(object)),
    })),
  }
}

export function parseProject(project: any, defaults: MachineSettings): { version: 3; machine: MachineSettings; plates: Plate[]; activePlateId: string } {
  let machine: MachineSettings
  let plates: Plate[]
  let activePlateId: string
  if (project?.version === 3) {
    machine = { ...defaults, ...project.machine }
    if (!Array.isArray(project.plates) || !project.plates.length) throw new Error('O projeto precisa conter mesas.')
    plates = cloneData(project.plates)
    activePlateId = project.activePlateId
  } else {
    const legacy = parseLegacyProject(project, defaults)
    machine = legacy.machine
    const id = makeId('plate')
    plates = [{ id, name: 'Mesa 1', material: defaultMaterial(machine), layers: legacy.layers.length ? legacy.layers : [createLayer()], objects: legacy.objects }]
    activePlateId = id
  }
  const fail = (message: string): never => { throw new Error(`Projeto inválido: ${message}.`) }
  const positive = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && n > 0
  if (![machine.widthMm, machine.heightMm, machine.maxS, machine.travelSpeed].every(positive)) fail('dimensões ou parâmetros da máquina')
  if (!['esquerda', 'centro', 'direita'].includes(machine.originAlignment) || !['constant', 'dynamic'].includes(machine.laserMode)) fail('origem ou disparo da máquina')
  if (plates.length > 1000) fail('mesas demais')
  const ids = new Set<string>()
  const unique = (id: string) => { if (typeof id !== 'string' || !id || ids.has(id)) fail('identificadores ausentes ou repetidos'); ids.add(id) }
  for (const plate of plates) {
    unique(plate.id)
    if (typeof plate.name !== 'string' || !plate.name.trim()) fail('nome da mesa')
    const material = plate.material
    if (!material || typeof material.name !== 'string' || ![material.widthMm, material.heightMm].every(positive) || ![material.x, material.y].every(Number.isFinite)) fail('material da mesa')
    if (!Array.isArray(plate.layers) || !plate.layers.length || !Array.isArray(plate.objects)) fail('camadas ou objetos')
    const layerIds = new Set<string>()
    for (const layer of plate.layers) {
      unique(layer.id); layerIds.add(layer.id)
      if (!['image', 'line', 'fill'].includes(layer.mode) || !['dynamic', 'constant'].includes(layer.laserMode)) fail('operação da camada')
      if (![layer.feedRate, layer.passes, layer.lineSpacing, layer.linesPerMm, layer.dpi].every(positive) || !Number.isInteger(layer.passes)) fail('parâmetros da camada')
      if (![layer.minPowerPct, layer.maxPowerPct].every(n => Number.isFinite(n) && n >= 0 && n <= 100)) fail('potência da camada')
    }
    const objects = new Map(plate.objects.map(o => [o.id, o]))
    for (const object of plate.objects) {
      unique(object.id)
      if (!['raster', 'vector', 'group'].includes(object.kind)) fail('tipo de objeto')
      if (object.parentId != null) {
        const parent = objects.get(object.parentId)
        if (!parent || parent.kind !== 'group' || !parent.childIds.includes(object.id)) fail('grupo pai ausente ou inconsistente')
      }
      if (object.kind === 'group') {
        if (!Array.isArray(object.childIds) || new Set(object.childIds).size !== object.childIds.length) fail('filhos do grupo')
        for (const id of object.childIds) if (!objects.has(id) || objects.get(id)!.parentId !== object.id) fail('referência de grupo')
      } else {
        if (!layerIds.has(object.layerId)) fail('camada do objeto ausente')
        if (![object.x, object.y, object.rotation].every(Number.isFinite) || ![object.widthMm, object.heightMm, object.sourceWidthMm, object.sourceHeightMm].every(positive)) fail('geometria do objeto')
        for (const value of [object.importedWidthMm, object.importedHeightMm]) {
          if (value !== undefined && !positive(value)) fail('dimensões de importação do objeto')
        }
        initializeImportedSize(object)
        if (object.kind === 'vector') {
          if (!Array.isArray(object.contours) || object.contours.some(c => !Array.isArray(c.points) || c.points.some(p => !Number.isFinite(p.x) || !Number.isFinite(p.y)))) fail('contornos')
          if (object.sourceRasterId && objects.get(object.sourceRasterId)?.kind !== 'raster') fail('imagem de referência ausente')
        } else {
          if (typeof object.originalDataUrl !== 'string' || !object.originalDataUrl.startsWith('data:image/')) fail('imagem')
          object.imagePixelData = null; object.processedDataUrl = null
        }
      }
      const ancestors = new Set([object.id])
      let parent = object.parentId
      while (parent) {
        if (ancestors.has(parent) || ancestors.size > 128) fail('hierarquia circular ou profunda demais')
        ancestors.add(parent); parent = objects.get(parent)?.parentId ?? null
      }
    }
  }
  if (!plates.some(p => p.id === activePlateId)) fail('mesa ativa ausente')
  return { version: 3, machine, plates, activePlateId }
}

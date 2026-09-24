import type { DesignObject, MachineSettings, ProjectFileV2, RasterDesignObject } from '@/types'
import { createLayer, makeId, migrateLayer } from '@/stores/appStore'

export function parseProject(project: any, defaults: MachineSettings): Omit<ProjectFileV2, 'objects'> & { objects: DesignObject[] } {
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

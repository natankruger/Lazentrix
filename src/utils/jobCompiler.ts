import type { GcodeLayerOption, MachineSettings, Plate, RasterDesignObject } from '@/types'
import { cloneData, type useAppStore } from '@/stores/appStore'
import { validateObjectInWorkArea } from './designGeometry'
import { analyzeGcode, generateMultiLayerGcode } from './gcodeGenerator'
import { processRasterObject } from './rasterProcessor'

export async function compilePlate(plate: Plate, machine: MachineSettings, processRaster = processRasterObject) {
  const source = cloneData(plate)
  const machineCopy = cloneData(machine)
  const compilation: GcodeLayerOption[] = []
  for (const layer of source.layers) {
    if (!layer.output) continue
    const objects: GcodeLayerOption['objects'] = []
    for (const object of source.objects) {
      if (object.kind === 'group' || !object.visible || object.layerId !== layer.id || (object.kind === 'raster' && object.referenceOnly)) continue
      if (!validateObjectInWorkArea(object, machineCopy).inside) throw new Error(`${source.name}: ${object.name} ultrapassa a máquina.`)
      const local = { ...object, x: object.x - source.material.x, y: object.y - source.material.y }
      if (!validateObjectInWorkArea(local, source.material).inside) throw new Error(`${source.name}: ${object.name} ultrapassa o material.`)
      if (object.kind === 'raster') {
        object.imagePixelData = null; object.processedDataUrl = null
        const { imageData } = await processRaster(object as RasterDesignObject)
        objects.push({ kind: 'raster', name: object.name, image: imageData, x: object.x, y: object.y, widthMm: object.widthMm, heightMm: object.heightMm, rotation: object.rotation })
      } else objects.push({ ...object })
    }
    if (objects.length) compilation.push({ layer, objects })
  }
  if (!compilation.length) throw new Error('Nenhuma camada com saída ativa contém objetos compatíveis.')
  const gcode = generateMultiLayerGcode({ layers: compilation, machine: machineCopy })
  return { gcode, stats: analyzeGcode(gcode) }
}

export async function compilePlateForStore(store: ReturnType<typeof useAppStore>, id = store.activePlateId, compiler = compilePlate) {
  const plate = store.plates.find(p => p.id === id)
  const runtime = store.plateRuntimes[id]
  if (!plate || !runtime) throw new Error('Mesa não encontrada.')
  const revision = runtime.revision
  const result = await compiler(plate, store.machine)
  if (store.plateRuntimes[id] !== runtime || runtime.revision !== revision) throw new Error('A mesa mudou durante a compilação. Valide novamente.')
  runtime.generatedGcode = result.gcode
  runtime.gcodeStats = result.stats
  runtime.gcodeDirty = false
  return { ...result, plateId: id, plateName: plate.name }
}

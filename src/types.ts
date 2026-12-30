export type LayerMode = 'image' | 'line' | 'fill'
export type LaserMode = 'dynamic' | 'constant'
export type ConversionTool = 'scanline' | 'dither' | 'vector' | 'crosshatch'
export type DitherAlgorithm = 'floyd-steinberg' | 'atkinson' | 'stucki' | 'jarvis'
export type ScanDirection = 'horizontal' | 'vertical' | 'diagonal' | 'crosshatch'
export type OriginAlignment = 'esquerda' | 'centro' | 'direita'
export type VectorizationSmoothing = 'none' | 'low' | 'medium' | 'high'
export type VectorizationDetail = 'fast' | 'normal' | 'high'
export type CutOutlineKind = 'contour' | 'circle' | 'square'

export interface LaserSettings {
  feedRate: number
  travelSpeed: number
  minPower: number
  maxPower: number
  laserMode: LaserMode
  passCount: number
  lineSpacing: number
  dpi: number
  bidirectional: boolean
  invertImage: boolean
}

export const DEFAULT_LASER_SETTINGS: LaserSettings = {
  feedRate: 1500,
  travelSpeed: 3000,
  minPower: 0,
  maxPower: 800,
  laserMode: 'dynamic',
  passCount: 1,
  lineSpacing: 0.1,
  dpi: 254,
  bidirectional: true,
  invertImage: false,
}

export interface LayerSettings {
  id: string
  materialPresetId?: string | null
  color: string
  name: string
  mode: LayerMode
  laserMode: LaserMode
  feedRate: number
  minPowerPct: number
  maxPowerPct: number
  passes: number
  lineSpacing: number
  linesPerMm: number
  dpi: number
  dither: boolean
  conversionTool: ConversionTool
  ditherAlgorithm: DitherAlgorithm
  scanDirection: ScanDirection
  output: boolean
  visible: boolean
}

export interface WorkArea {
  widthMm: number
  heightMm: number
}

export const DEFAULT_WORK_AREA: WorkArea = { widthMm: 200, heightMm: 200 }

export interface CropRect {
  x: number
  y: number
  width: number
  height: number
}

export interface DesignObjectBase {
  id: string
  kind: 'raster' | 'vector'
  name: string
  layerId: string
  parentId: string | null
  x: number
  y: number
  widthMm: number
  heightMm: number
  sourceWidthMm: number
  sourceHeightMm: number
  importedWidthMm?: number
  importedHeightMm?: number
  rotation: number
  flipX: boolean
  flipY: boolean
  visible: boolean
  locked: boolean
  sourceColor?: string
}

export interface RasterDesignObject extends DesignObjectBase {
  kind: 'raster'
  referenceOnly?: boolean
  originalDataUrl: string
  processedDataUrl: string | null
  imagePixelData: ImageData | null
  pixelWidth: number
  pixelHeight: number
  crop: CropRect
  brightness: number
  contrast: number
  gamma: number
  dither: boolean
  ditherAlgorithm: DitherAlgorithm
  conversionTool: ConversionTool
  scanDirection: ScanDirection
  linesPerMm: number
  sizeEstimated: boolean
}

export interface VectorPoint {
  x: number
  y: number
}

export interface VectorContour {
  points: VectorPoint[]
  closed: boolean
  fill: string | null
  stroke: string | null
  fillRule: 'nonzero' | 'evenodd'
}

export interface VectorDesignObject extends DesignObjectBase {
  kind: 'vector'
  contours: VectorContour[]
  sourceRasterId?: string
}

export interface VectorizationSettings {
  threshold: number
  invert: boolean
  speckAreaMm2: number
  smoothing: VectorizationSmoothing
  simplifyToleranceMm: number
  detail: VectorizationDetail
}

export interface VectorizationResult {
  contours: VectorContour[]
  sourceWidthMm: number
  sourceHeightMm: number
  stats: { contourCount: number; pointCount: number }
  warnings: string[]
}

export interface CutOutlineSettings {
  kind: CutOutlineKind
  spacingMm: number
  detectionSensitivity: number
  smoothingMm?: number
}

export interface CutOutlineResult {
  warning?: string
  contours: VectorContour[]
  widthMm: number
  heightMm: number
  centerXmm: number
  centerYmm: number
}

export interface GroupDesignObject {
  id: string
  kind: 'group'
  name: string
  parentId: string | null
  childIds: string[]
  visible: boolean
  locked: boolean
}

export type LeafDesignObject = RasterDesignObject | VectorDesignObject
export type DesignObject = LeafDesignObject | GroupDesignObject
export type CanvasImageObject = RasterDesignObject

export interface MachineSettings {
  widthMm: number
  heightMm: number
  originAlignment: OriginAlignment
  port: string
  baud: number
  travelSpeed: number
  laserMode: LaserMode
  maxS: number
  bidirectional: boolean
  invertImage: boolean
}

export interface ControllerProfile {
  identity: string
  settingsText: string
  homingEnabled: boolean
  homingDirectionMask: number
  maxS: number
  widthMm: number
  heightMm: number
  motion?: GrblMotionSettings
  serialTiming?: { baud: number; overheadSeconds: number }
}

export interface GrblMotionSettings {
  maxRateX: number
  maxRateY: number
  accelerationX: number
  accelerationY: number
  junctionDeviationMm: number
  laserModeEnabled: boolean
}

export const DEFAULT_MACHINE_SETTINGS: MachineSettings = {
  widthMm: 200,
  heightMm: 200,
  originAlignment: 'esquerda',
  port: 'COM3',
  baud: 115200,
  travelSpeed: 3000,
  laserMode: 'dynamic',
  maxS: 1000,
  bidirectional: true,
  invertImage: false,
}

export interface MaterialPreset {
  id: string
  material: string
  favorite?: boolean
  thicknessMm: number | null
  operation: LayerMode
  description: string
  settings: Pick<LayerSettings,
    'feedRate' | 'minPowerPct' | 'maxPowerPct' | 'passes' | 'lineSpacing' |
    'linesPerMm' | 'dpi' | 'dither' | 'conversionTool' | 'ditherAlgorithm' | 'scanDirection'> & { laserMode?: LaserMode }
  updatedAt: string
}

export interface MaterialLibrary {
  schemaVersion: 1
  revision: number
  presets: MaterialPreset[]
  migratedSources: string[]
  [key: string]: unknown
}

export type MaterialLibraryStatus = 'loading' | 'ready' | 'saving' | 'error'

export interface MaterialMigrationSource {
  source: string
  presets: MaterialPreset[]
}

export interface SuggestedLayer {
  key: string
  color: string
  name: string
  mode: LayerMode
}

export interface ImportResult {
  objects: DesignObject[]
  suggestedLayers: SuggestedLayer[]
  warnings: string[]
  plates?: ImportedPlate[]
}

export interface PlateMaterial extends WorkArea {
  name: string
  x: number
  y: number
}

export interface ImportedPlate {
  name: string
  material: PlateMaterial
  content: ImportResult
}

export interface Plate {
  id: string
  name: string
  material: PlateMaterial
  layers: LayerSettings[]
  objects: DesignObject[]
}

export interface PlateSnapshot {
  objects: DesignObject[]
  layers: LayerSettings[]
  material: PlateMaterial
}

export interface GcodeStats {
  lineCount: number
  estimatedTimeMin: number
  moveCount: number
  minX: number
  minY: number
  maxX: number
  maxY: number
  widthMm: number
  heightMm: number
}

export interface PlateRuntime {
  selectedIds: string[]
  activeLayerId: string
  history: PlateSnapshot[]
  redoHistory: PlateSnapshot[]
  viewport: [number, number, number, number, number, number] | null
  revision: number
  generatedGcode: string
  gcodeStats: GcodeStats | null
  gcodeDirty: boolean
}

export interface RunningJob {
  id: string
  plateId: string
  plateName: string
  kind: 'job' | 'frame'
  gcode: string
  machine: MachineSettings
  stats: GcodeStats
}

export interface ProjectFileV3 {
  version: 3
  machine: MachineSettings
  activePlateId: string
  plates: Array<Omit<Plate, 'objects'> & { objects: ProjectFileV2['objects'] }>
}

export interface ProjectFileV2 {
  version: 2
  machine: MachineSettings
  layers: LayerSettings[]
  objects: Array<Omit<RasterDesignObject, 'imagePixelData' | 'processedDataUrl'> | VectorDesignObject | GroupDesignObject>
}

export interface GcodeRasterObject {
  kind: 'raster'
  name?: string
  image: ImageData
  widthMm: number
  heightMm: number
  x: number
  y: number
  rotation: number
}

export interface GcodeVectorObject {
  kind: 'vector'
  name?: string
  contours: VectorContour[]
  widthMm: number
  heightMm: number
  sourceWidthMm: number
  sourceHeightMm: number
  x: number
  y: number
  rotation: number
  flipX: boolean
  flipY: boolean
}

export type GcodeDesignObject = GcodeRasterObject | GcodeVectorObject

export interface GcodeLayerOption {
  layer: LayerSettings
  objects: GcodeDesignObject[]
}

export interface GcodeMultiLayerOptions {
  layers: GcodeLayerOption[]
  machine: MachineSettings
}

export interface GcodeOptions {
  image: ImageData
  widthMm: number
  heightMm: number
  offsetX: number
  offsetY: number
  settings: LaserSettings
  bidirectional: boolean
  invertImage: boolean
}

export interface SerialConfig {
  port: string
  baud: number
}

export const DEFAULT_SERIAL: SerialConfig = { port: 'COM3', baud: 115200 }

export type ConsoleMessageType = 'info' | 'send' | 'receive' | 'error' | 'success' | 'warning'

export interface ConsoleMessage {
  id: number
  type: ConsoleMessageType
  text: string
  timestamp: Date
}

export interface StreamProgress {
  current: number
  total: number
  response: string
  percent: number
}

export interface SerialPortInfo {
  port_name: string
  port_type: string
}

import type { LayerMode, LayerSettings, MaterialPreset } from '@/types'
import { LASER_MODES, LAYER_OPERATIONS } from './laserMode'

const byName = new Intl.Collator('pt-BR', { sensitivity: 'base', numeric: true })
const number = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 6 })
const searchable = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/(\d)\.(?=\d)/g, '$1,')

export function materialLabel(preset: MaterialPreset) {
  return preset.thicknessMm == null ? preset.material : `${preset.material} · ${number.format(preset.thicknessMm)} mm`
}

export function filterMaterialProfiles(presets: MaterialPreset[], query = '', operation: LayerMode | '' = '', favoritesOnly = false) {
  const terms = searchable(query.trim()).split(/\s+/)
  return presets.filter(preset => {
    if (operation && preset.operation !== operation) return false
    if (favoritesOnly && preset.favorite !== true) return false
    if (!terms[0]) return true
    const text = searchable(`${materialLabel(preset)} ${preset.description} ${LAYER_OPERATIONS[preset.operation].label}`)
    return terms.every(term => text.includes(term))
  }).sort((a, b) => Number(b.favorite === true) - Number(a.favorite === true) || byName.compare(materialLabel(a), materialLabel(b)))
}

export function compareMaterialProfile(preset: MaterialPreset, other?: MaterialPreset | LayerSettings) {
  const current = preset.settings
  const layer = other && 'mode' in other ? other : undefined
  const reference = other && 'settings' in other ? other.settings : layer
  const operation = other && 'operation' in other ? other.operation : layer?.mode
  const laserLabel = (mode: typeof current.laserMode) => mode ? LASER_MODES[mode].label : 'Manter da camada'
  const value = (amount: number | null | undefined, unit: string) => amount == null ? '—' : number.format(amount) + unit
  const effectiveMode = current.laserMode ?? layer?.laserMode
  const row = (label: string, selected: string, compared: string, changed = selected !== compared) =>
    ({ label, selected, compared, different: !!other && changed })
  const rows = [
    row('Operação', LAYER_OPERATIONS[preset.operation].label, operation ? LAYER_OPERATIONS[operation].label : ''),
    row('Disparo', laserLabel(current.laserMode), laserLabel(reference?.laserMode), effectiveMode !== reference?.laserMode),
    row('Velocidade', value(current.feedRate, ' mm/min'), value(reference?.feedRate, ' mm/min')),
    row('Potência mínima', value(effectiveMode === 'constant' ? undefined : current.minPowerPct, '%'),
      value(reference?.laserMode === 'constant' ? undefined : reference?.minPowerPct, '%')),
    row('Potência máxima', value(current.maxPowerPct, '%'), value(reference?.maxPowerPct, '%')),
    row('Passadas', String(current.passes), String(reference?.passes ?? '')),
  ]
  if (!layer) {
    const thickness = other && 'settings' in other ? other.thicknessMm : null
    rows.splice(1, 0, row('Espessura', value(preset.thicknessMm, ' mm'), value(thickness, ' mm')))
  }
  return rows
}

export function profileMatchesLayer(preset: MaterialPreset, layer: LayerSettings) {
  const settings = preset.settings
  return preset.operation === layer.mode && (settings.laserMode ?? layer.laserMode) === layer.laserMode
    && settings.feedRate === layer.feedRate && settings.maxPowerPct === layer.maxPowerPct && settings.passes === layer.passes
    && (layer.laserMode === 'constant' || settings.minPowerPct === layer.minPowerPct)
}

import { describe, expect, it } from 'vitest'
import { createLayer } from '@/stores/appStore'
import { normalizeMaterialPreset } from './materialLibrary'
import { compareMaterialProfile, filterMaterialProfiles, materialLabel, profileMatchesLayer } from './materialProfiles'

const thin = normalizeMaterialPreset({ id: 'a', material: 'Acrílico', thicknessMm: 2.5, operation: 'line',
  description: 'Peças pequenas', settings: { laserMode: 'dynamic', feedRate: 500 } })
const thick = normalizeMaterialPreset({ id: 'b', material: 'Acrílico', thicknessMm: 8, operation: 'image',
  favorite: true, settings: { laserMode: 'constant', feedRate: 720 } })

describe('busca e comparação de materiais', () => {
  it('busca termos sem acentos, descrição e espessura com ponto ou vírgula', () => {
    expect(materialLabel(thin)).toBe('Acrílico · 2,5 mm')
    expect(filterMaterialProfiles([thin, thick], 'pecas ACRILICO 2.5')).toEqual([thin])
    expect(filterMaterialProfiles([thin, thick], '2,5 mm')).toEqual([thin])
  })

  it('ordena favoritos sem misturar homônimos nem reordenar o cadastro', () => {
    const original = [thin, thick]
    expect(filterMaterialProfiles(original)).toEqual([thick, thin])
    expect(filterMaterialProfiles(original, '', 'line')).toEqual([thin])
    expect(filterMaterialProfiles(original, '', 'line', true)).toEqual([])
    expect(filterMaterialProfiles(original, 'acrilico', '', true)).toEqual([thick])
    expect(original).toEqual([thin, thick])
  })

  it('indica as diferenças lado a lado sem tratar um disparo ausente como M3 ou M4', () => {
    const differences = compareMaterialProfile(thin, thick).filter(row => row.different)
    expect(differences.map(row => row.label)).toEqual(expect.arrayContaining(['Disparo', 'Espessura', 'Operação', 'Velocidade']))
    const old = normalizeMaterialPreset({ id: 'old', material: 'Legado', operation: 'line', settings: {} })
    const layer = createLayer('line')
    expect(profileMatchesLayer(old, layer)).toBe(true)
    expect(compareMaterialProfile(old, layer).some(row => row.different)).toBe(false)
    layer.laserMode = 'constant'
    expect(compareMaterialProfile(old, layer).some(row => row.different)).toBe(false)
    layer.feedRate++
    expect(profileMatchesLayer(old, layer)).toBe(false)
    expect(compareMaterialProfile(old, layer).filter(row => row.different).map(row => row.label)).toEqual(['Velocidade'])
  })
})

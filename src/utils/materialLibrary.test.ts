import { describe, expect, it, vi } from 'vitest'
import { createMaterialLibraryClient, emptyMaterialLibrary, MATERIAL_LIBRARY_KEY, normalizeMaterialPreset, parseMaterialLibrary } from './materialLibrary'
import type { MaterialLibrary, MaterialPreset } from '@/types'

function memoryStorage() {
  const values = new Map<string, string>()
  return { values, getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value) } } as Storage & { values: Map<string, string> }
}
function oldPreset(id = 'mdf', extra = {}): MaterialPreset {
  return { id, material: 'MDF', operation: 'line', settings: { feedRate: 650, minPowerPct: 10, maxPowerPct: 92, passes: 3 }, ...extra } as MaterialPreset
}
function setup() {
  const storage = memoryStorage()
  return { storage, client: createMaterialLibraryClient({ storage, origin: 'http://localhost:5173', native: false }) }
}

describe('biblioteca versionada de materiais', () => {
  it('preenche campos antigos e conserva IDs, dados desconhecidos e disparo ausente', () => {
    const material = oldPreset('old', { vendor: { custom: 1 }, settings: { feedRate: 650, customSetting: 2 } })
    const parsed = normalizeMaterialPreset(material)
    expect(parsed).toMatchObject({ id: 'old', vendor: { custom: 1 }, description: '', thicknessMm: null, settings: { feedRate: 650, passes: 1, customSetting: 2 } })
    expect(parsed.settings).not.toHaveProperty('laserMode')
    expect(material).not.toHaveProperty('description')
  })

  it('migra as duas chaves mesmo quando a atual contém lista vazia, sem apagar as fontes', async () => {
    const { storage, client } = setup()
    storage.setItem('lazentrix.preferences.v2', JSON.stringify({ presets: [] }))
    storage.setItem('lasercnc.preferences.v2', JSON.stringify({ presets: [oldPreset()] }))
    const original = storage.getItem('lasercnc.preferences.v2')
    const result = await client.migrate((await client.load()).library)
    expect(result.library.presets[0]).toMatchObject({ id: 'mdf', settings: { feedRate: 650, maxPowerPct: 92 } })
    expect(result.library.migratedSources).toHaveLength(2)
    expect(storage.getItem('lasercnc.preferences.v2')).toBe(original)
  })

  it('mantém a biblioteca como autoridade e não agrupa materiais somente pelo nome', async () => {
    const { storage, client } = setup()
    let result = await client.upsert(oldPreset('same', { material: 'Editado' }), 0)
    storage.setItem('lasercnc.preferences.v2', JSON.stringify({ presets: [oldPreset('same'), oldPreset('different')] }))
    result = await client.migrate(result.library)
    expect(result.library.presets.map(preset => [preset.id, preset.material])).toEqual([['same', 'Editado'], ['different', 'MDF']])
  })

  it('não repete migrações nem ressuscita materiais excluídos', async () => {
    const { storage, client } = setup()
    storage.setItem('lasercnc.preferences.v2', JSON.stringify({ presets: [oldPreset()] }))
    const imported = await client.migrate(emptyMaterialLibrary())
    const removed = await client.remove('mdf', imported.library.revision)
    const reloaded = await client.migrate((await client.load()).library)
    expect(reloaded.library).toEqual(removed.library)
    expect(reloaded.library.presets).toEqual([])
    expect(storage.getItem('lasercnc.preferences.v2')).toContain('mdf')
  })

  it('persiste antes de resolver, sem depender de timers ou do fechamento da página', async () => {
    const { storage, client } = setup()
    const saved = await client.upsert(oldPreset(), 0)
    const reopened = createMaterialLibraryClient({ storage, native: false })
    expect((await reopened.load()).library).toEqual(saved.library)
    await client.upsert({ ...saved.library.presets[0], material: 'MDF atualizado' }, saved.library.revision)
    expect((await reopened.load()).library.presets[0].material).toBe('MDF atualizado')
  })

  it('preserva campos desconhecidos ao editar e o backup da última biblioteca válida', async () => {
    const { storage, client } = setup()
    const first = await client.upsert(oldPreset('mdf', { custom: true, settings: { feedRate: 650, future: 1 } }), 0)
    await client.upsert(oldPreset('mdf', { material: 'Novo nome' }), first.library.revision)
    expect((await client.load()).library.presets[0]).toMatchObject({ custom: true, settings: { future: 1 }, material: 'Novo nome' })
    expect(parseMaterialLibrary(JSON.parse(storage.getItem(`${MATERIAL_LIBRARY_KEY}.bak`)!))).toEqual(first.library)
  })

  it('recupera o backup e preserva uma cópia do arquivo corrompido', async () => {
    const { storage, client } = setup()
    const first = await client.upsert(oldPreset(), 0)
    await client.upsert(oldPreset('other'), first.library.revision)
    storage.setItem(MATERIAL_LIBRARY_KEY, '{broken')
    const recovered = await client.load()
    expect(recovered.library).toEqual(first.library)
    expect(recovered.warning).toMatch(/backup/)
    expect([...storage.values.values()]).toContain('{broken')
  })

  it.each(['{broken', JSON.stringify({ schemaVersion: 2, unknown: 'keep' })])('recusa dados ilegíveis ou futuros sem sobrescrever: %s', async raw => {
    const { storage, client } = setup()
    storage.setItem(MATERIAL_LIBRARY_KEY, raw)
    await expect(client.load()).rejects.toThrow()
    await expect(client.upsert(oldPreset(), 0)).rejects.toThrow()
    expect(storage.getItem(MATERIAL_LIBRARY_KEY)).toBe(raw)
  })

  it('não usa um backup antigo para sobrescrever uma versão futura', async () => {
    const { storage, client } = setup()
    const raw = JSON.stringify({ schemaVersion: 2, presets: ['future'] })
    storage.setItem(MATERIAL_LIBRARY_KEY, raw)
    storage.setItem(`${MATERIAL_LIBRARY_KEY}.bak`, JSON.stringify(emptyMaterialLibrary()))
    await expect(client.load()).rejects.toMatchObject({ code: 'unsupported' })
    expect(storage.getItem(MATERIAL_LIBRARY_KEY)).toBe(raw)
  })

  it('mantém os dados e informa falha ao tentar gravar', async () => {
    const { storage, client } = setup()
    const first = await client.upsert(oldPreset(), 0)
    const previous = storage.getItem(MATERIAL_LIBRARY_KEY)
    vi.spyOn(storage, 'setItem').mockImplementation(() => { throw new Error('Sem espaço') })
    await expect(client.upsert(oldPreset('new'), first.library.revision)).rejects.toThrow('Sem espaço')
    expect(storage.getItem(MATERIAL_LIBRARY_KEY)).toBe(previous)
  })

  it('rejeita edição concorrente sem perder materiais da outra instância', async () => {
    const { client } = setup()
    const stale = await client.load()
    await client.upsert(oldPreset('first'), stale.library.revision)
    await expect(client.upsert(oldPreset('second'), stale.library.revision)).rejects.toMatchObject({ code: 'conflict' })
    expect((await client.load()).library.presets.map(preset => preset.id)).toEqual(['first'])
  })

  it('rejeita IDs duplicados e registros inválidos sem migração parcial', async () => {
    const { storage, client } = setup()
    storage.setItem('lazentrix.preferences.v2', JSON.stringify({ presets: [oldPreset('valid')] }))
    storage.setItem('lasercnc.preferences.v2', JSON.stringify({ presets: [oldPreset('same'), oldPreset('same')] }))
    await expect(client.migrate(emptyMaterialLibrary())).rejects.toThrow()
    expect(storage.getItem(MATERIAL_LIBRARY_KEY)).toBeNull()
  })

  it('mantém o cliente nativo separado do armazenamento do navegador', async () => {
    const storage = memoryStorage(), call = vi.fn().mockResolvedValue({ library: { ...emptyMaterialLibrary(), presets: [normalizeMaterialPreset(oldPreset())] } })
    const native = createMaterialLibraryClient({ storage, native: true, call })
    expect((await native.load()).library.presets[0].id).toBe('mdf')
    expect(call).toHaveBeenCalledWith('load_material_library', undefined)
    expect(storage.values.size).toBe(0)
  })

  it.each([null, { schemaVersion: 1, revision: -1, presets: [], migratedSources: [] },
    { ...emptyMaterialLibrary(), presets: [oldPreset(), oldPreset()] },
    { ...emptyMaterialLibrary(), presets: [oldPreset('bad', { settings: { laserMode: 'other' } })] }])('valida o contrato publicado', value => {
    expect(() => parseMaterialLibrary(value as MaterialLibrary)).toThrow()
  })
})

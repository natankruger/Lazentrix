import { afterEach, describe, expect, it, vi } from 'vitest'
import JSZip from 'jszip'
import { getEnv } from 'fabric/node'
import { createPinia, setActivePinia } from 'pinia'
import { useAppStore } from '@/stores/appStore'
import { importArtworkFiles, importArtworkToStore } from './artworkImporter'

afterEach(() => vi.unstubAllGlobals())
const svg = { name: 'square.svg', type: 'image/svg+xml', size: 100, text: async () => '<svg xmlns="http://www.w3.org/2000/svg" width="10mm" height="10mm" viewBox="0 0 10 10"><path d="M0 0L10 0L10 10Z"/></svg>' } as File

describe('destinos de importação', () => {
  it('ajusta SVG ao material deslocado da mesa ativa', async () => {
    vi.stubGlobal('DOMParser', getEnv().window.DOMParser)
    const result = await importArtworkFiles([svg], { widthMm: 100, heightMm: 100, x: 20, y: 30 })
    expect(result.plates).toBeUndefined()
    expect(result.objects.find(o => o.kind === 'vector')).toMatchObject({ x: 65, y: 75, widthMm: 10, heightMm: 10 })
  })

  it('mantém LAC em novas mesas e SVG na mesa atual na mesma importação', async () => {
    vi.stubGlobal('DOMParser', getEnv().window.DOMParser)
    const zip = new JSZip()
    zip.file('2D/2dmodel.json', JSON.stringify({ canvas_list: [1, 2].map(index => ({ index, components: [{ obj_id: 1, transform: '1 0 0 1 0 0' }], obj_list: [{ obj_id: 1, type: 'PathObject', path_data: 'M0 0L20 0L20 10Z' }] })) }))
    const bytes = await zip.generateAsync({ type: 'uint8array' })
    const lac = { name: 'mesas.lac', size: bytes.byteLength, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) } as File
    const result = await importArtworkFiles([lac, svg], { widthMm: 100, heightMm: 100, x: 20, y: 30 })
    expect(result.plates).toHaveLength(2)
    expect(result.objects.filter(o => o.kind === 'vector')).toHaveLength(1)
    expect(result.plates![0].content.objects[0]).toMatchObject({ x: 0, y: 0, widthMm: 20, heightMm: 10 })
  })

  it('rejeita lote com arquivo inválido antes de devolver qualquer resultado', async () => {
    vi.stubGlobal('DOMParser', getEnv().window.DOMParser)
    await expect(importArtworkFiles([svg, { name: 'invalid.txt', size: 1, type: 'text/plain' } as File], { widthMm: 200, heightMm: 200 })).rejects.toThrow(/não suportado/)
  })
})

describe('importação assíncrona por mesa', () => {
  function setup() {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() })
    vi.stubGlobal('window', { setTimeout: vi.fn() })
    setActivePinia(createPinia())
    return useAppStore()
  }
  function delayed() {
    let complete!: (result: Awaited<ReturnType<typeof importArtworkFiles>>) => void
    const importer = () => new Promise<Awaited<ReturnType<typeof importArtworkFiles>>>(resolve => { complete = resolve })
    return { importer, finish: () => complete({ objects: [], suggestedLayers: [{ key: 'line', mode: 'line', color: '#ff0000', name: 'Importada' }], warnings: [] }) }
  }
  it('aplica na mesa de origem mesmo quando outra aba foi aberta', async () => {
    const store = setup(), original = store.activePlateId, delayedImport = delayed()
    const pending = importArtworkToStore(store, [], delayedImport.importer)
    store.createPlate(); delayedImport.finish(); await pending
    expect(store.activePlate.layers.some(l => l.name === 'Importada')).toBe(false)
    expect(store.plates.find(p => p.id === original)!.layers.some(l => l.name === 'Importada')).toBe(true)
  })
  it.each(['edit', 'delete', 'replace'])('descarta resultado após %s da mesa de origem', async reason => {
    const store = setup(), delayedImport = delayed(), id = store.activePlateId
    const pending = importArtworkToStore(store, [], delayedImport.importer)
    if (reason === 'edit') store.updatePlateMaterial({ ...store.activePlate.material, widthMm: 50 })
    if (reason === 'delete') { store.createPlate(); store.removePlate(id) }
    if (reason === 'replace') store.clearProject()
    delayedImport.finish()
    await expect(pending).rejects.toThrow(/mudou/)
    expect(store.plates.flatMap(p => p.layers).some(l => l.name === 'Importada')).toBe(false)
  })
})

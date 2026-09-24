import { describe, expect, it } from 'vitest'
import { useDialog } from './useDialog'

describe('diálogos da aplicação', () => {
  it('resolve confirmações e cancelamentos', async () => {
    const dialog = useDialog()
    const confirmed = dialog.confirm({ title: 'Confirmar' })
    expect(dialog.activeDialog.value).toMatchObject({ kind: 'confirm', title: 'Confirmar' })
    dialog.settleDialog(true)
    await expect(confirmed).resolves.toBe(true)

    const cancelled = dialog.confirm({ title: 'Cancelar' })
    dialog.cancel()
    await expect(cancelled).resolves.toBe(false)
  })

  it('retorna o texto informado ou nulo ao cancelar', async () => {
    const dialog = useDialog()
    const renamed = dialog.prompt({ title: 'Renomear', label: 'Nome', value: 'Original' })
    expect(dialog.activeDialog.value).toMatchObject({ kind: 'prompt', value: 'Original' })
    dialog.settleDialog('Novo nome')
    await expect(renamed).resolves.toBe('Novo nome')

    const cancelled = dialog.prompt({ title: 'Renomear', label: 'Nome', value: 'Original' })
    dialog.cancel()
    await expect(cancelled).resolves.toBeNull()
  })
})

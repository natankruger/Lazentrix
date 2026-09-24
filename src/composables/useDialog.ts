import { readonly, ref } from 'vue'

type DialogBase = {
  title: string
  message?: string
  confirmLabel?: string
  cancelLabel?: string
}

export type ConfirmDialogOptions = DialogBase

export type PromptDialogOptions = DialogBase & {
  label: string
  value: string
  placeholder?: string
  maxLength?: number
}

export type ActiveDialog =
  | (DialogBase & { kind: 'confirm' })
  | (DialogBase & { kind: 'prompt'; label: string; value: string; placeholder?: string; maxLength?: number })

const activeDialog = ref<ActiveDialog | null>(null)
let resolveActiveDialog: ((value: boolean | string | null) => void) | null = null

function openDialog<T extends boolean | string | null>(dialog: ActiveDialog, fallback: T): Promise<T> {
  if (activeDialog.value) return Promise.resolve(fallback)

  return new Promise<T>(resolve => {
    activeDialog.value = dialog
    resolveActiveDialog = value => resolve(value as T)
  })
}

function settleDialog(value: boolean | string | null) {
  if (!activeDialog.value) return
  const resolve = resolveActiveDialog
  activeDialog.value = null
  resolveActiveDialog = null
  resolve?.(value)
}

function confirm(options: ConfirmDialogOptions): Promise<boolean> {
  return openDialog({ kind: 'confirm', ...options }, false)
}

function prompt(options: PromptDialogOptions): Promise<string | null> {
  return openDialog({ kind: 'prompt', ...options }, null)
}

function cancel() {
  settleDialog(activeDialog.value?.kind === 'prompt' ? null : false)
}

export function useDialog() {
  return {
    activeDialog: readonly(activeDialog),
    confirm,
    prompt,
    settleDialog,
    cancel,
  }
}

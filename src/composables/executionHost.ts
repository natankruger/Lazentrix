import { computed, shallowReactive, type ObjectDirective } from 'vue'

// A barra precisa estar dentro do diálogo ativo para participar do foco e do showModal().
const dialogs = shallowReactive<HTMLElement[]>([])
export const executionHost = computed(() => dialogs[dialogs.length - 1] ?? 'body')
export const vExecutionHost: ObjectDirective<HTMLElement> = {
  mounted(element) { dialogs.push(element) },
  beforeUnmount(element) {
    const index = dialogs.indexOf(element)
    if (index !== -1) dialogs.splice(index, 1)
  },
}

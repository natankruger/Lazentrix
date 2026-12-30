import { createApp } from 'vue'
import { createPinia } from 'pinia'
import App from './App.vue'

// Keep drops outside the editor from navigating the WebView away from the project.
window.addEventListener('drop', event => {
  if (event.dataTransfer?.types.includes('Files')) event.preventDefault()
}, true)

const app = createApp(App)
app.use(createPinia())
app.mount('#app')

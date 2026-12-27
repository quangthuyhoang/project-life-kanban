// App entry: mounts Vue with Pinia and the router.
import { createApp } from 'vue'
import App from './App.vue'
import { router } from './router'
import { createAppPinia } from './stores/appPinia'
import './styles.css'

createApp(App).use(createAppPinia()).use(router).mount('#app')

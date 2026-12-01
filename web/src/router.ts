// Vue Router setup; a single placeholder route until the auth/app-shell issues replace it.
import { createRouter, createWebHistory, type Router } from 'vue-router'
import HomeView from './views/HomeView.vue'

export const router: Router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  routes: [{ path: '/', name: 'home', component: HomeView }],
})

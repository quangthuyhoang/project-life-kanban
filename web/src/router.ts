// Vue Router setup: public auth routes, protected app routes and the auth guard.
import { createRouter, createWebHistory, type Router, type RouterHistory } from 'vue-router'
import SignInView from '@/views/SignInView.vue'
import { useAuthStore } from '@/stores/auth'

declare module 'vue-router' {
  interface RouteMeta {
    requiresAuth?: boolean
    /** The screen fills the viewport and scrolls its own areas (on tall enough viewports). */
    isFullHeight?: boolean
    /** The tab to mark for a screen that sits below it. */
    parentTab?: '/projects'
  }
}

/** Builds the router; history is injectable so tests can use an in-memory one. */
export function createAppRouter(history: RouterHistory): Router {
  const router = createRouter({
    history,
    // Screens scroll the window, which keeps its offset across routes. A query or hash change stays
    // on the same screen, so it must not move.
    scrollBehavior: (to, from, saved) => (to.path === from.path ? false : (saved ?? { top: 0 })),
    routes: [
      { path: '/sign-in', name: 'sign-in', component: SignInView },
      {
        path: '/auth/callback',
        name: 'auth-callback',
        component: () => import('@/views/AuthCallbackView.vue'),
      },
      { path: '/', redirect: '/today' },
      {
        path: '/today',
        name: 'today',
        component: () => import('@/views/TodayView.vue'),
        meta: { requiresAuth: true },
      },
      {
        path: '/projects',
        name: 'projects',
        component: () => import('@/views/ProjectsView.vue'),
        meta: { requiresAuth: true },
      },
      {
        path: '/projects/:projectId',
        name: 'board',
        component: () => import('@/views/BoardView.vue'),
        props: true,
        meta: { requiresAuth: true, isFullHeight: true, parentTab: '/projects' },
      },
      {
        path: '/settings',
        name: 'settings',
        component: () => import('@/views/SettingsView.vue'),
        meta: { requiresAuth: true },
      },
    ],
  })

  router.beforeEach(async (to) => {
    const auth = useAuthStore()
    await auth.init()
    if (to.meta.requiresAuth && !auth.isSignedIn) {
      return { name: 'sign-in', query: { redirect: to.fullPath } }
    }
    if (to.name === 'sign-in' && auth.isSignedIn) return { name: 'today' }
    return true
  })

  return router
}

export const router: Router = createAppRouter(createWebHistory(import.meta.env.BASE_URL))

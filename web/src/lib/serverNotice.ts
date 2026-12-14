// One place for the wording shown when the server can't be fully used, shared by banner and screens.
import type { ServerState } from '@/stores/serverStatus'

export interface ServerNotice {
  /** Full sentence for the banner. */
  readonly banner: string
  /** Short reason, completing "Changes paused: ...". */
  readonly reason: string
}

/** Returns null when everything is fine (or not yet known). */
export function serverNotice(status: ServerState, isSessionRejected: boolean): ServerNotice | null {
  // Offline wins: a rejected session is moot while the server can't be reached.
  if (isSessionRejected && status !== 'offline') {
    return {
      banner: "The server couldn't verify your sign-in: you can view, but changes are paused.",
      reason: "the server couldn't verify your sign-in",
    }
  }
  if (status === 'offline') {
    return {
      banner: 'Home server unreachable: you can view, but changes are paused.',
      reason: 'the server is unreachable',
    }
  }
  if (status === 'degraded') {
    return {
      banner: 'The server is having trouble: you can view, but changes are paused.',
      reason: 'the server is having trouble',
    }
  }
  return null
}

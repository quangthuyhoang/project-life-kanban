// What the project forms hold, and how that turns into request bodies.
import type { ProjectUpdate } from '@/api/types'

/** Mirrors NAME_MAX_LENGTH and ICON_MAX_LENGTH in api/app/schemas/projects.py. */
export const PROJECT_NAME_MAX_LENGTH = 80
export const ICON_MAX_LENGTH = 32

export const ICON_SUGGESTIONS = [
  { icon: '🏠', name: 'house' },
  { icon: '💼', name: 'briefcase' },
  { icon: '🛒', name: 'shopping' },
  { icon: '🌱', name: 'seedling' },
  { icon: '🚗', name: 'car' },
  { icon: '🎉', name: 'celebration' },
] as const

export interface ProjectDraft {
  readonly name: string
  readonly color: string
  /** Empty means no icon. */
  readonly icon: string
}

export function toProjectDraft(project: {
  readonly name: string
  readonly color: string
  readonly icon: string | null
}): ProjectDraft {
  return { name: project.name, color: project.color, icon: project.icon ?? '' }
}

/** Only what the user changed from `base`; an emptied icon is sent as null. */
export function projectChanges(draft: ProjectDraft, base: ProjectDraft): ProjectUpdate {
  const name = draft.name.trim()
  const icon = draft.icon.trim()
  return {
    ...(name !== '' && name !== base.name && { name }),
    ...(draft.color !== base.color && { color: draft.color }),
    ...(icon !== base.icon && { icon: icon === '' ? null : icon }),
  }
}

/** A newer copy of the project under the form: fields the user hasn't touched follow it. */
export function rebaseProjectDraft(
  draft: ProjectDraft,
  base: ProjectDraft,
  next: ProjectDraft,
): ProjectDraft {
  return {
    name: draft.name === base.name ? next.name : draft.name,
    color: draft.color === base.color ? next.color : draft.color,
    icon: draft.icon === base.icon ? next.icon : draft.icon,
  }
}

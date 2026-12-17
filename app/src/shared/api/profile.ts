import { fetchWork } from '@/shared/api/client'

export interface UserProfileSnapshot {
  ok?: boolean
  name: string
  hasAvatar: boolean
  avatarDataUrl: string | null
  updatedAt: string | null
}

export async function fetchUserProfile(signal?: AbortSignal): Promise<UserProfileSnapshot> {
  return fetchWork<UserProfileSnapshot>('/gateway/profile', { signal })
}

export async function saveUserProfile(input: {
  name?: string
  avatarDataUrl?: string | null
  clearAvatar?: boolean
}): Promise<UserProfileSnapshot> {
  return fetchWork<UserProfileSnapshot>('/gateway/profile', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  })
}

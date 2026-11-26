const RETIRED_CLIENT_STORAGE_KEYS = [
  'playground:api-key',
  'playground:last-model',
  'playground:sessions:v1',
  'playground:active-session',
] as const

type StorageRemover = Pick<Storage, 'removeItem'>

function getClientStorage(): StorageRemover | undefined {
  if (typeof window === 'undefined') return undefined

  try {
    return window.localStorage
  } catch {
    return undefined
  }
}

export function cleanupRetiredClientStorage(storage: StorageRemover | undefined = getClientStorage()): void {
  if (!storage) return

  for (const key of RETIRED_CLIENT_STORAGE_KEYS) {
    try {
      storage.removeItem(key)
    } catch {
      // Storage cleanup is best-effort and must not prevent the app from mounting.
    }
  }
}

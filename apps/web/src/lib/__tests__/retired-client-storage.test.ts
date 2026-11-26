import { describe, expect, it, vi } from 'vitest'
import { cleanupRetiredClientStorage } from '../retired-client-storage'

describe('cleanupRetiredClientStorage', () => {
  it('removes retired playground credentials and local state', () => {
    const removeItem = vi.fn()

    cleanupRetiredClientStorage({ removeItem })

    expect(removeItem.mock.calls.map(([key]) => key)).toEqual([
      'playground:api-key',
      'playground:last-model',
      'playground:sessions:v1',
      'playground:active-session',
    ])
  })

  it('does not block app startup when client storage is unavailable', () => {
    const removeItem = vi.fn(() => {
      throw new DOMException('Storage is disabled', 'SecurityError')
    })

    expect(() => cleanupRetiredClientStorage({ removeItem })).not.toThrow()
  })
})

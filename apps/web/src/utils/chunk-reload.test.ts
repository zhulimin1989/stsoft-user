import { describe, expect, it } from 'vitest'

import { isChunkLoadError } from './chunk-reload'

describe('isChunkLoadError', () => {
  it('matches dynamic import failures from modern browsers', () => {
    expect(isChunkLoadError(
      new TypeError('Failed to fetch dynamically imported module: https://example.com/assets/activity.js'),
    )).toBe(true)
    expect(isChunkLoadError(new Error('Importing a module script failed.'))).toBe(true)
  })

  it('matches bundler chunk load failures', () => {
    expect(isChunkLoadError(new Error('Loading chunk 42 failed'))).toBe(true)
    expect(isChunkLoadError(new Error('ChunkLoadError: Loading chunk activity failed'))).toBe(true)
  })

  it('ignores unrelated errors', () => {
    expect(isChunkLoadError(new Error('Request failed with status code 500'))).toBe(false)
    expect(isChunkLoadError(null)).toBe(false)
  })
})

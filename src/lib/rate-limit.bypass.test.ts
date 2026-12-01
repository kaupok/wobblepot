// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

// The bypass guard runs at module init, so each test sets the env and then
// imports `./rate-limit` fresh. The limiter itself is a spy: these tests only
// ask whether it was reached.
const mockLimit = vi.fn()

vi.mock('@upstash/ratelimit', () => {
  class Ratelimit {
    limit(identifier: string) {
      return mockLimit(identifier)
    }
    static slidingWindow(limit: number, window: string) {
      return { limit, window }
    }
  }
  return { Ratelimit }
})

// Keep `@/lib/env` out of the import graph: its module-level validation would
// throw before the guard under test could, on the "unset" and "unknown env" cases.
vi.mock('@/lib/upstash', () => ({ getRedis: () => ({}) }))
vi.mock('@/lib/errors', () => ({ captureApiError: vi.fn() }))

describe('E2E_DISABLE_RATE_LIMIT bypass', () => {
  const originalFlag = process.env.E2E_DISABLE_RATE_LIMIT
  const originalEnv = process.env.NEXT_PUBLIC_APP_ENV

  beforeEach(() => {
    // Each test must load the module fresh so the module-init guard re-runs
    // against the env it just set.
    mockLimit.mockReset()
    vi.resetModules()
    // Conditional delete avoids Node coercing `undefined` to the literal
    // string "undefined" in process.env when the captured value was unset.
    if (originalFlag === undefined) delete process.env.E2E_DISABLE_RATE_LIMIT
    else process.env.E2E_DISABLE_RATE_LIMIT = originalFlag

    if (originalEnv === undefined) delete process.env.NEXT_PUBLIC_APP_ENV
    else process.env.NEXT_PUBLIC_APP_ENV = originalEnv
  })

  it('short-circuits to allowed=true when enabled in ci', async () => {
    process.env.E2E_DISABLE_RATE_LIMIT = '1'
    process.env.NEXT_PUBLIC_APP_ENV = 'ci'

    const { checkRateLimit: fresh } = await import('./rate-limit')

    const result = await fresh('1.2.3.4', 'sign-up')

    expect(result.allowed).toBe(true)
    expect(mockLimit).not.toHaveBeenCalled()
  })

  it('throws at module init when enabled in production', async () => {
    process.env.E2E_DISABLE_RATE_LIMIT = '1'
    process.env.NEXT_PUBLIC_APP_ENV = 'production'

    await expect(import('./rate-limit')).rejects.toThrow(
      /E2E_DISABLE_RATE_LIMIT must not be set when NEXT_PUBLIC_APP_ENV=production/,
    )
  })

  it('throws at module init when enabled in staging', async () => {
    process.env.E2E_DISABLE_RATE_LIMIT = '1'
    process.env.NEXT_PUBLIC_APP_ENV = 'staging'

    await expect(import('./rate-limit')).rejects.toThrow(
      /E2E_DISABLE_RATE_LIMIT must not be set when NEXT_PUBLIC_APP_ENV=staging/,
    )
  })

  it('throws at module init when enabled in preview', async () => {
    process.env.E2E_DISABLE_RATE_LIMIT = '1'
    process.env.NEXT_PUBLIC_APP_ENV = 'preview'

    await expect(import('./rate-limit')).rejects.toThrow(
      /E2E_DISABLE_RATE_LIMIT must not be set when NEXT_PUBLIC_APP_ENV=preview/,
    )
  })

  it('throws at module init when enabled with NEXT_PUBLIC_APP_ENV unset', async () => {
    process.env.E2E_DISABLE_RATE_LIMIT = '1'
    delete process.env.NEXT_PUBLIC_APP_ENV

    await expect(import('./rate-limit')).rejects.toThrow(
      /E2E_DISABLE_RATE_LIMIT must not be set when NEXT_PUBLIC_APP_ENV=unset/,
    )
  })

  it('throws at module init when enabled with an unrecognised env value', async () => {
    process.env.E2E_DISABLE_RATE_LIMIT = '1'
    process.env.NEXT_PUBLIC_APP_ENV = 'typo-env'

    await expect(import('./rate-limit')).rejects.toThrow(
      /E2E_DISABLE_RATE_LIMIT must not be set when NEXT_PUBLIC_APP_ENV=typo-env/,
    )
  })

  it('does not bypass when flag is unset', async () => {
    delete process.env.E2E_DISABLE_RATE_LIMIT
    process.env.NEXT_PUBLIC_APP_ENV = 'ci'

    const { checkRateLimit: fresh } = await import('./rate-limit')
    mockLimit.mockResolvedValue({
      success: true,
      limit: 5,
      remaining: 4,
      reset: Date.now() + 60_000,
    })

    await fresh('1.2.3.4', 'sign-up')

    expect(mockLimit).toHaveBeenCalled()
  })

  it('does not bypass when flag is "0" or "false"', async () => {
    process.env.E2E_DISABLE_RATE_LIMIT = '0'
    process.env.NEXT_PUBLIC_APP_ENV = 'ci'

    const { checkRateLimit: fresh } = await import('./rate-limit')
    mockLimit.mockResolvedValue({
      success: true,
      limit: 5,
      remaining: 4,
      reset: Date.now() + 60_000,
    })

    await fresh('1.2.3.4', 'sign-up')

    expect(mockLimit).toHaveBeenCalled()
  })
})

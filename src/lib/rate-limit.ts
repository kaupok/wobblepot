/**
 * Rate limiting for AI and abuse-sensitive endpoints.
 *
 * Backed by Upstash Redis via `@upstash/ratelimit`. The sliding-window
 * algorithm atomically checks and records each request in a single round-trip,
 * so concurrent calls from the same identifier cannot bypass the cap.
 *
 * Identifier is caller-supplied (household id, IP address, etc.). The
 * dimension is encoded in the Redis key prefix per feature so that
 * `household:X` and `ip:X` can never collide.
 *
 * Features may optionally declare a `daily` limit in addition to the primary
 * (typically hourly) limit. When both are declared, `checkRateLimit` consults
 * the primary first; if it allows, the daily limiter is consulted too. The
 * caller sees a single result that reflects whichever limiter blocked (or the
 * primary's result when both allow). The daily limiter uses a distinct Redis
 * key prefix so its counter never collides with the primary.
 */

import { type Duration, Ratelimit } from '@upstash/ratelimit'

import { captureApiError } from '@/lib/errors'
import { getRedis } from '@/lib/upstash'

// E2E bypass: allows CI to skip the IP-dimensioned rate limiter that would
// otherwise trip on the shared GitHub-runner IP after ~5 sign-ups. Refuses
// to activate unless NEXT_PUBLIC_APP_ENV is explicitly one of SAFE_ENVS
// (ci / test / dev), so misconfigured deploys — production, staging,
// preview, unset, or typo — fail loudly at module init instead of silently
// weakening auth-endpoint protection.
//
// Exported so `src/lib/auth.ts` can also disable Better Auth's built-in
// IP rate limiter (3 sign-ups/sign-ins per 10 s, on by default in
// production) when our bypass is active — otherwise CI tests still trip
// it from the shared runner IP. See HON-520.
//
// Enable with `E2E_DISABLE_RATE_LIMIT=1` (or `true`) in CI only.
const SAFE_ENVS: ReadonlySet<string> = new Set(['ci', 'test', 'dev'])

function resolveBypass(): boolean {
  const raw = process.env.E2E_DISABLE_RATE_LIMIT
  const enabled = raw === '1' || raw === 'true'
  if (!enabled) return false

  const env = process.env.NEXT_PUBLIC_APP_ENV
  if (!env || !SAFE_ENVS.has(env)) {
    throw new Error(
      `E2E_DISABLE_RATE_LIMIT must not be set when NEXT_PUBLIC_APP_ENV=${env ?? 'unset'}. ` +
        `This flag weakens abuse protection and is only permitted in: ${[...SAFE_ENVS].join(', ')}.`,
    )
  }

  // eslint-disable-next-line no-console
  console.warn(
    `[rate-limit] E2E_DISABLE_RATE_LIMIT is active (NEXT_PUBLIC_APP_ENV=${env}). ` +
      `Rate limiting is DISABLED — do not deploy this config to any user-facing environment.`,
  )
  return true
}

export const RATE_LIMIT_BYPASS_ACTIVE = resolveBypass()

export type RateLimitFeature =
  | 'plan-generation'
  | 'meal-imagination'
  | 'meal-quantity-review'
  | 'recipe-parse'
  | 'meal-prep-tips'
  | 'cook-question'
  | 'adjust-recipe'
  | 'meal-suggestions'
  | 'meal-image'
  | 'mcp'
  | 'api-key'
  | 'api-key-ip'
  | 'sign-up'
  | 'sign-in'
  | 'forgot-password'
  | 'verify-email'
  | 'waitlist'
  | 'data-export'
  | 'reminder-confirm'
  | 'household-leave'
  | 'ingredient-create'

type Dimension = 'household' | 'ip' | 'user'

interface WindowConfig {
  limit: number
  window: Duration
}

interface FeatureConfig extends WindowConfig {
  dimension: Dimension
  daily?: WindowConfig
}

export const RATE_LIMIT_CONFIG: Record<RateLimitFeature, FeatureConfig> = {
  'plan-generation': { limit: 5, window: '1 h', dimension: 'household' },
  'meal-imagination': { limit: 50, window: '1 h', dimension: 'household' },
  // One review per card click in the imagine flow — a re-click after cancelling
  // the save dialog re-reviews, and restored suggestions need no new imagination
  // call — so this is headroom above 3 × the 50/h imagination bucket, not a bound
  // derived from it. A 429 here degrades silently, like the review's timeout
  // (HON-722), so do not tighten it without checking real review rates first.
  'meal-quantity-review': { limit: 150, window: '1 h', dimension: 'household' },
  'recipe-parse': { limit: 20, window: '1 h', dimension: 'household' },
  'meal-prep-tips': { limit: 30, window: '1 h', dimension: 'household' },
  // One question per send in the cook view (HON-969). Twice the tips bucket:
  // a cook may ask about several steps of one meal.
  'cook-question': { limit: 60, window: '1 h', dimension: 'household' },
  // One per "Adjust recipe" send in the cook view (HON-1244). The tips bucket:
  // each applied adjustment regenerates the steps once.
  'adjust-recipe': { limit: 30, window: '1 h', dimension: 'household' },
  'meal-suggestions': { limit: 60, window: '1 h', dimension: 'household' },
  // Only generations count: a ready image, a poll on a fresh claim and a
  // global meal all return before the limiter (HON-735).
  'meal-image': { limit: 30, window: '1 h', dimension: 'household' },
  // One per MCP `tools/call` (HON-1151); `tools/list` is not counted. The tools
  // only read the database, so this is abuse protection, not a cost cap: two
  // calls a minute is far above what an assistant answering a household needs.
  mcp: { limit: 120, window: '1 h', dimension: 'household' },
  // One per `GET /api/v1/*` request with a read-only API key (HON-1220), its
  // own counter so a kitchen screen cannot use up an assistant's `mcp` bucket.
  // Not 60: that is exactly one Home Assistant poll a minute, and a sliding
  // window at the limit trips. docs/API.md asks for one poll a minute at most.
  'api-key': { limit: 120, window: '1 h', dimension: 'household' },
  // The same requests per client IP, checked before the key is looked up, so
  // a caller with no valid key cannot send unlimited database lookups. Five
  // households' worth, for screens behind one shared address (HON-1220).
  'api-key-ip': { limit: 600, window: '1 h', dimension: 'ip' },
  'sign-up': {
    limit: 5,
    window: '1 h',
    dimension: 'ip',
    daily: { limit: 20, window: '1 d' },
  },
  'sign-in': {
    limit: 20,
    window: '1 h',
    dimension: 'ip',
    daily: { limit: 100, window: '1 d' },
  },
  'forgot-password': {
    limit: 3,
    window: '1 h',
    dimension: 'ip',
    daily: { limit: 5, window: '1 d' },
  },
  // Resend of the account verification email on `/account` (HON-1155). Same
  // limits as forgot-password, but its own counter: a user whose mail went to
  // spam must not lock password reset out for everyone on the same network.
  'verify-email': {
    limit: 3,
    window: '1 h',
    dimension: 'ip',
    daily: { limit: 5, window: '1 d' },
  },
  // The public invite-request form (HON-846). Each allowed request can send an
  // email to any address, so it sits at the forgot-password bucket.
  waitlist: {
    limit: 3,
    window: '1 h',
    dimension: 'ip',
    daily: { limit: 10, window: '1 d' },
  },
  'data-export': { limit: 3, window: '1 d', dimension: 'user' },
  // The weekly reminder's confirm email (HON-1113). Switching the reminder off
  // and on again resends it, and the address is not proved yet, so this bounds
  // how often one account can mail an inbox that may not be its own.
  'reminder-confirm': {
    limit: 3,
    window: '1 h',
    dimension: 'user',
    daily: { limit: 5, window: '1 d' },
  },
  // Leaving a household, alone or as "Leave and join" (HON-1133). The AI spend
  // cap and the AI rate limits belong to the household, and a sole owner's
  // leave deletes the household with its `ai_usage` rows, so leaving and
  // onboarding again would reset them. This bounds how often one account can
  // do that. Three, not two, so one failed leave-and-join (an invite used in
  // between) does not lock a real move out for a month.
  'household-leave': { limit: 3, window: '30 d', dimension: 'user' },
  // One per "Add as new ingredient" save (HON-1263). No AI call, so this is
  // abuse protection: a household adding 30 ingredients in an hour is past
  // any recipe it is fixing.
  'ingredient-create': { limit: 30, window: '1 h', dimension: 'household' },
}

export interface RateLimitResult {
  allowed: boolean
  limit: number
  remaining: number
  resetAt: Date
  /**
   * Set when Redis was unreachable and the request was allowed through
   * *without* being counted (see {@link checkRateLimit}). Callers that care —
   * e.g. a surface that wants to refuse rather than run uncounted — can branch
   * on it; the auth route deliberately does not.
   */
  degraded?: boolean
}

type WindowSlot = 'primary' | 'daily'
type LimiterKey = `${RateLimitFeature}:${WindowSlot}`

const limiterCache = new Map<LimiterKey, Ratelimit>()

function buildLimiter(
  feature: RateLimitFeature,
  slot: WindowSlot,
  windowConfig: WindowConfig,
): Ratelimit {
  const cfg = RATE_LIMIT_CONFIG[feature]
  // Primary key shape preserved from HON-451 so existing counters don't reset.
  // Daily limiter gets a ':daily' suffix so the two counters never collide.
  const prefix =
    slot === 'primary'
      ? `ratelimit:${cfg.dimension}:${feature}`
      : `ratelimit:${cfg.dimension}:${feature}:daily`

  return new Ratelimit({
    redis: getRedis(),
    limiter: Ratelimit.slidingWindow(windowConfig.limit, windowConfig.window),
    prefix,
    analytics: false,
  })
}

function getLimiter(feature: RateLimitFeature, slot: WindowSlot): Ratelimit | null {
  const cacheKey: LimiterKey = `${feature}:${slot}`
  const cached = limiterCache.get(cacheKey)
  if (cached) return cached

  const cfg = RATE_LIMIT_CONFIG[feature]
  const windowConfig: WindowConfig | undefined =
    slot === 'primary' ? { limit: cfg.limit, window: cfg.window } : cfg.daily
  if (!windowConfig) return null

  const limiter = buildLimiter(feature, slot, windowConfig)
  limiterCache.set(cacheKey, limiter)
  return limiter
}

interface LimiterResponse {
  success: boolean
  limit: number
  remaining: number
  reset: number
}

function toResult(response: LimiterResponse): RateLimitResult {
  return {
    allowed: response.success,
    limit: response.limit,
    remaining: response.remaining,
    resetAt: new Date(response.reset),
  }
}

/**
 * Fail-open result used when Redis itself is unavailable. Deliberately NOT the
 * same as a bypass: `degraded` marks the request as uncounted so the caller and
 * `/status` can tell "allowed because under the limit" from "allowed because we
 * couldn't check".
 */
function degradedResult(feature: RateLimitFeature): RateLimitResult {
  const cfg = RATE_LIMIT_CONFIG[feature]
  return {
    allowed: true,
    limit: cfg.limit,
    remaining: cfg.limit,
    resetAt: new Date(Date.now() + 60_000),
    degraded: true,
  }
}

/** Last report timestamp per feature, for {@link reportLimiterFailure}. */
const lastReportedAt = new Map<RateLimitFeature, number>()
const REPORT_THROTTLE_MS = 60_000

/**
 * Report an Upstash failure to PostHog, at most once per minute per feature.
 *
 * A Redis outage on a hot endpoint would otherwise emit one exception per
 * request. `captureApiError` never throws, but keep the whole thing in a
 * try/catch anyway — reporting must not be able to convert a degraded
 * rate-limiter into a failed request.
 */
function reportLimiterFailure(feature: RateLimitFeature, error: unknown): void {
  try {
    const now = Date.now()
    const last = lastReportedAt.get(feature)
    if (last !== undefined && now - last < REPORT_THROTTLE_MS) return
    lastReportedAt.set(feature, now)

    // eslint-disable-next-line no-console
    console.error(
      `[rate-limit] Upstash unavailable for feature=${feature}; failing open (requests are NOT being counted)`,
      error,
    )
    captureApiError(error, { route: 'rate-limit', feature, degraded: true })
  } catch {
    // Swallow — see above.
  }
}

/** Test-only: clear the report throttle so cases don't leak into each other. */
export function __resetRateLimitReportThrottle(): void {
  lastReportedAt.clear()
}

/**
 * Run one limiter window, converting an *infrastructure* failure into a
 * fail-open result. Only thrown errors fail open — a limiter that returns
 * `success: false` is a real denial and must still deny.
 */
async function limitOrFailOpen(
  limiter: Ratelimit,
  identifier: string,
  feature: RateLimitFeature,
): Promise<LimiterResponse | 'degraded'> {
  try {
    return (await limiter.limit(identifier)) as LimiterResponse
  } catch (error) {
    reportLimiterFailure(feature, error)
    return 'degraded'
  }
}

/**
 * Atomically check whether an identifier is allowed to make a request for
 * a given feature. This both checks *and* records — do NOT call a second
 * method to "commit" the request; that shape existed only for the old
 * in-memory implementation.
 *
 * When a feature declares a `daily` window in addition to the primary, both
 * are consulted. The primary is checked first; if it denies, the daily
 * limiter is skipped (so a denied request is only charged against one window,
 * preserving the sliding-window atomicity guarantee per call). If the primary
 * allows but the daily denies, the returned result reflects the daily limit.
 *
 * When Redis is unreachable (archived/deleted store, rotated credentials,
 * network error) the check **fails open**: the request is allowed with
 * `degraded: true` and the failure is reported to PostHog. Rate limiting is
 * abuse protection, not a dependency of the features it guards — previously an
 * Upstash outage threw out of every caller as a bare 500, taking down sign-in,
 * sign-up, password reset, all the AI routes, and data export, on production
 * and staging alike, for ~2.5 months.
 *
 * The trade-off this accepts: while Redis is down there is **no app-level abuse
 * protection** on those endpoints. The only backstop is Better Auth's built-in
 * in-memory IP limiter (3 sign-ups/sign-ins per 10 s), which is per-instance
 * and so weak under serverless fan-out. That is the right call for this product
 * — a locked-out household is a worse outcome than a window of un-throttled
 * sign-up attempts — but it is a real trade, not a free win. `probeRateLimit`
 * in `src/lib/status/probes.ts` is what makes the window visible.
 *
 * @param identifier - Caller-supplied opaque string (e.g. `household.id`, IP).
 *                     Paired with the feature's dimension to form the Redis key.
 */
export async function checkRateLimit(
  identifier: string,
  feature: RateLimitFeature,
): Promise<RateLimitResult> {
  if (RATE_LIMIT_BYPASS_ACTIVE) {
    // eslint-disable-next-line no-console
    console.warn(`[rate-limit] bypassed: feature=${feature} identifier=${identifier}`)
    const cfg = RATE_LIMIT_CONFIG[feature]
    return {
      allowed: true,
      limit: cfg.limit,
      remaining: cfg.limit,
      resetAt: new Date(Date.now() + 60_000),
    }
  }

  // Limiter construction reaches for `serverEnv.UPSTASH_REDIS_REST_*`, so it can
  // throw on a misconfigured deploy before any network call happens. Keep it
  // inside the fail-open boundary.
  let primary: Ratelimit | null
  let daily: Ratelimit | null
  try {
    primary = getLimiter(feature, 'primary')
    daily = getLimiter(feature, 'daily')
  } catch (error) {
    reportLimiterFailure(feature, error)
    return degradedResult(feature)
  }

  // An `ip` identifier is raw `x-forwarded-for` text (`getClientIp`), so it can
  // hold `/` or `%` (an IPv6 zone id: `fe80::1%eth0`). Percent-encode just those
  // two, `%` first, so the key stays unambiguous and every id without them keeps
  // its existing Redis key (`encodeURIComponent` would also rewrite IPv6 `:`).
  const key = identifier.replaceAll('%', '%25').replaceAll('/', '%2F')

  // Primary always exists — this non-null assertion is safe because every
  // feature has a primary window by construction of RATE_LIMIT_CONFIG.
  const primaryResponse = await limitOrFailOpen(primary!, key, feature)
  if (primaryResponse === 'degraded') {
    return degradedResult(feature)
  }
  if (!primaryResponse.success) {
    return toResult(primaryResponse)
  }

  if (daily) {
    const dailyResponse = await limitOrFailOpen(daily, key, feature)
    if (dailyResponse === 'degraded') {
      return degradedResult(feature)
    }
    if (!dailyResponse.success) {
      return toResult(dailyResponse)
    }
  }

  return toResult(primaryResponse)
}

/**
 * Seconds until the rate-limit window resets, suitable for the HTTP
 * `Retry-After` response header. Always at least 1.
 */
export function retryAfterSeconds(result: RateLimitResult): number {
  const seconds = Math.ceil((result.resetAt.getTime() - Date.now()) / 1000)
  return Math.max(1, seconds)
}

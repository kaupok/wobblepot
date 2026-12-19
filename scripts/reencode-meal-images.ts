/**
 * Meal image re-encode — operator script (HON-1661)
 *
 * `putMealImage` now stores every new image as a JPEG of about 86 KB
 * (`src/lib/meal-images/encode.ts`). Images stored before that are PNGs of
 * about 1.5 MB, and they filled the Vercel Blob stores to 880 MB of the Hobby
 * plan's 1 GB. This script re-encodes them. Nothing is regenerated, and no
 * pixel moves: the JPEG is the same 1536 × 1024 frame.
 *
 *   - Dry run (default) — fetches every stored image that is not a JPEG yet,
 *     encodes it in memory, and prints each one's size before and after and
 *     the total it frees. Writes nothing to the database or to Blob.
 *   - `--confirm` — uploads each JPEG through `putMealImage`, moves `imageUrl`
 *     for every meal on the old URL with `updatedAt` pinned, as in the image
 *     route, and deletes the old blob once every meal on it has moved.
 *     `imageHue` and the vessel estimate do not change: they describe the
 *     drawing, and the drawing is the same.
 *
 * Usage: pnpm meal-images:reencode --help
 *
 * Procedure: docs/DEPLOYMENT.md § "Meal image re-encode".
 */

import 'dotenv/config'

import { createInterface } from 'node:readline/promises'
import { pathToFileURL } from 'node:url'

import {
  checkBlobCredentials,
  confirmHost,
  databaseHost,
  type Db,
  type Env,
} from './generate-global-meal-images'

export const USAGE = `Meal image re-encode — operator script (HON-1661)

Usage:
  pnpm meal-images:reencode                       Dry run: sizes before and after, no writes
  pnpm meal-images:reencode --confirm [--yes=<db host>]

  --confirm          Upload each JPEG and move imageUrl to it, then delete the old
                     blob. Needs Blob credentials for the same environment as
                     DATABASE_URL.
  --yes=<db host>    Confirm the target database host without the prompt.

Reads meals with imageStatus = ready and an imageUrl that is not a .jpg, and
fetches each distinct stored image once.

Procedure: docs/DEPLOYMENT.md § "Meal image re-encode".`

export interface ParsedArgs {
  help: boolean
  confirm: boolean
  yes?: string
}

const KNOWN_FLAGS = ['--help', '--confirm', '--yes']

export function parseArgs(argv: string[]): ParsedArgs {
  const flagOf = (a: string) => a.split('=')[0] ?? a
  const unknown = argv.filter((a) => !KNOWN_FLAGS.includes(flagOf(a)))
  if (unknown.length > 0) throw new Error(`Unknown argument: ${unknown.join(' ')}`)
  if (argv.includes('--yes')) throw new Error('--yes needs a value: --yes=<db host>')

  const args: ParsedArgs = {
    help: argv.includes('--help'),
    confirm: argv.includes('--confirm'),
    yes:
      argv
        .find((a) => a.startsWith('--yes='))
        ?.slice('--yes='.length)
        .trim() || undefined,
  }
  if (args.yes && !args.confirm) throw new Error('--yes only applies to --confirm')
  return args
}

/** Already stored in the current format, so there is nothing to gain. */
export const isEncoded = (url: string) => /\.jpe?g$/i.test(url.split('?')[0] ?? url)

interface StoredMeal {
  id: string
  name: string
  imageUrl: string | null
  updatedAt: Date
}

/** One stored image and every meal that points at it. */
export interface StoredImage {
  url: string
  meals: StoredMeal[]
}

export async function selectImages(db: Db): Promise<StoredImage[]> {
  const meals: StoredMeal[] = await db.meal.findMany({
    where: { imageStatus: 'ready', imageUrl: { not: null } },
    select: { id: true, name: true, imageUrl: true, updatedAt: true },
    orderBy: { name: 'asc' },
  })
  const byUrl = new Map<string, StoredMeal[]>()
  for (const meal of meals) {
    if (!meal.imageUrl || isEncoded(meal.imageUrl)) continue
    byUrl.set(meal.imageUrl, [...(byUrl.get(meal.imageUrl) ?? []), meal])
  }
  return [...byUrl].map(([url, group]) => ({ url, meals: group }))
}

export interface RunDeps {
  db: Db
  fetchImage: (url: string) => Promise<Uint8Array>
  /** `encodeMealImage`, for the sizes the dry run reports. */
  encode: (bytes: Uint8Array) => Promise<Uint8Array>
  /** `putMealImage`: encode, upload under a meal id, back the new public URL. */
  put: (mealId: string, bytes: Uint8Array) => Promise<string>
  /** `deleteMealImage`. */
  remove: (url: string) => Promise<void>
  ask: (question: string) => Promise<string>
  env: Env
  now: () => Date
  log: (line: string) => void
}

export interface RunResult {
  /** Meals whose `imageUrl` now points at a JPEG. */
  moved: number
  /** Meals that changed between the read and the write, left on the old image. */
  stale: number
  /** Images that could not be fetched, encoded, uploaded or moved; a rerun picks them up. */
  failed: number
  /** Bytes of the old images deleted from Blob, less the JPEGs that replaced them. */
  freedBytes: number
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))
const mb = (bytes: number) => `${(bytes / 1_000_000).toFixed(1)} MB`
const kb = (bytes: number) => `${Math.round(bytes / 1000)} KB`

export async function run(args: ParsedArgs, deps: RunDeps): Promise<RunResult | undefined> {
  const { log } = deps
  if (args.help) {
    log(USAGE)
    return
  }

  const host = databaseHost(deps.env.DATABASE_URL)
  const images = await selectImages(deps.db)
  log(`${images.length} stored image(s) to re-encode on ${host}`)
  if (images.length === 0) return { moved: 0, stale: 0, failed: 0, freedBytes: 0 }

  if (args.confirm) {
    log(`Blob: ${checkBlobCredentials(deps.env, deps.now())}`)
    if (!(await confirmHost(host, { yes: args.yes, ask: deps.ask }))) {
      throw new Error('Host not confirmed — nothing was written.')
    }
  }

  const discard = async (url: string, why: string) => {
    try {
      await deps.remove(url)
      return true
    } catch (error) {
      log(`  could not delete ${url} (${why}): ${messageOf(error)}`)
      return false
    }
  }

  const result: RunResult = { moved: 0, stale: 0, failed: 0, freedBytes: 0 }
  let before = 0
  let after = 0
  for (const image of images) {
    const names = image.meals.map((m) => m.name).join(', ')
    let bytes: Uint8Array
    let encoded: Uint8Array
    try {
      bytes = await deps.fetchImage(image.url)
      encoded = await deps.encode(bytes)
    } catch (error) {
      result.failed++
      log(`${names}  could not be read: ${messageOf(error)}`)
      continue
    }
    before += bytes.length
    after += encoded.length
    log(`${names}  ${kb(bytes.length)} → ${kb(encoded.length)}`)
    if (!args.confirm) continue

    // One upload per stored image, under the first meal's id; every meal on
    // the old URL moves to it. A failed upload or write ends this image only:
    // across ~290 uploads one network error is likely, and a rerun picks the
    // image up again because its meals still point at the PNG.
    let newUrl: string | null = null
    let movedHere = 0
    try {
      newUrl = await deps.put(image.meals[0]!.id, bytes)
      for (const meal of image.meals) {
        // Pinned to the image, the status and the content that were read: a
        // meal redrawn, claimed or edited since is left alone. `updatedAt` is
        // written back unchanged so Prisma's `@updatedAt` does not move it (the
        // prep-tips cache guards on it, HON-683).
        const { count } = await deps.db.meal.updateMany({
          where: {
            id: meal.id,
            imageUrl: image.url,
            imageStatus: 'ready',
            updatedAt: meal.updatedAt,
          },
          data: { imageUrl: newUrl, updatedAt: meal.updatedAt },
        })
        if (count === 1) movedHere++
        else {
          result.stale++
          log(`  ${meal.name}: changed since it was read, skipped — rerun to pick it up`)
        }
      }
    } catch (error) {
      result.failed++
      result.moved += movedHere
      log(`  ${names}: could not be written: ${messageOf(error)} — rerun to pick it up`)
      // Both blobs stay while a meal points at each; an upload nothing uses goes.
      if (newUrl && movedHere === 0) await discard(newUrl, 'unused JPEG, harmless orphan')
      continue
    }
    result.moved += movedHere
    if (movedHere === 0) {
      await discard(newUrl, 'unused JPEG, harmless orphan')
      continue
    }
    // The old blob is only unreferenced once every meal on it has moved.
    if (movedHere < image.meals.length) {
      log(`  old image kept, ${image.meals.length - movedHere} meal(s) still point at it`)
    } else if (await discard(image.url, 'old image, harmless orphan')) {
      result.freedBytes += bytes.length - encoded.length
    }
  }

  log(
    `\n${images.length} image(s): ${mb(before)} → ${mb(after)} for those read, ` +
      `${mb(before - after)} to free. ${result.failed} could not be read or written.`,
  )
  if (!args.confirm) {
    log('Dry run — nothing was written. Pass --confirm to re-encode.')
  } else {
    log(
      `Moved ${result.moved} meal(s) to a JPEG and freed ${mb(result.freedBytes)}; ` +
        `skipped ${result.stale} that changed during the run.`,
    )
  }
  return result
}

async function fetchImage(url: string): Promise<Uint8Array> {
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000) })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return new Uint8Array(await res.arrayBuffer())
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  // Lazy: the unit test imports this module and must construct no client.
  const { prisma } = await import('../src/lib/prisma')
  const { encodeMealImage } = await import('../src/lib/meal-images/encode')
  const { deleteMealImage, putMealImage } = await import('../src/lib/meal-images/storage')
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  try {
    await run(args, {
      db: prisma,
      fetchImage,
      encode: encodeMealImage,
      put: putMealImage,
      remove: deleteMealImage,
      ask: (question) => rl.question(question),
      env: process.env,
      now: () => new Date(),
      // eslint-disable-next-line no-console
      log: (line) => console.log(line),
    })
  } finally {
    rl.close()
    await prisma.$disconnect()
  }
}

// Guarded so the unit test can import the helpers without touching anything.
const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href

if (invokedDirectly) {
  main().catch((error: unknown) => {
    // eslint-disable-next-line no-console
    console.error(`\nreencode-meal-images failed: ${messageOf(error)}`)
    process.exitCode = 1
  })
}

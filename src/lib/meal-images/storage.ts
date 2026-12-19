import 'server-only'

import { del, put } from '@vercel/blob'

import { captureApiError } from '@/lib/errors'
import {
  encodeMealImage,
  MEAL_IMAGE_EXTENSION,
  MEAL_IMAGE_MEDIA_TYPE,
} from '@/lib/meal-images/encode'

/**
 * Vercel Blob storage for generated meal illustrations (HON-734).
 *
 * Credentials are never passed in: since `@vercel/blob` 2.x the SDK reads
 * `VERCEL_OIDC_TOKEN` + `BLOB_STORE_ID` (or a static `BLOB_READ_WRITE_TOKEN`)
 * from the environment itself. See docs/ENVIRONMENT_SETUP.md § "Vercel Blob".
 */

/**
 * Re-encode a meal image as JPEG (`encodeMealImage`, HON-1661), upload it and
 * return its public URL. Every write goes through here — the image route, a
 * recipe save, and the operator batch and refit scripts — so none stores the
 * 1.5 MB PNG the model draws. The SDK appends a random suffix, so the stored
 * pathname is `meals/{mealId}-{suffix}.jpg` — a regenerated image never
 * reuses the URL a CDN may still be caching.
 */
export async function putMealImage(mealId: string, bytes: Uint8Array): Promise<string> {
  const jpeg = await encodeMealImage(bytes)

  const blob = await put(`meals/${mealId}.${MEAL_IMAGE_EXTENSION}`, jpeg, {
    access: 'public',
    addRandomSuffix: true,
    contentType: MEAL_IMAGE_MEDIA_TYPE,
  })

  return blob.url
}

/** Delete a meal image by its public URL. Throws on failure. */
export async function deleteMealImage(url: string): Promise<void> {
  await del(url)
}

/**
 * Best-effort delete for the invalidation paths, run after the transaction
 * that cleared the columns has committed. An orphaned file is harmless, so a
 * failure is reported and swallowed — it must never fail the meal edit or
 * delete that triggered it.
 */
export async function discardMealImage(url: string | null, route: string): Promise<void> {
  if (!url) return

  try {
    await deleteMealImage(url)
  } catch (error) {
    captureApiError(error, { route, operation: 'meal-image-delete' })
  }
}

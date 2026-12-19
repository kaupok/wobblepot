import sharp from 'sharp'

/**
 * The format every meal image is stored in (HON-1661). The model draws a PNG
 * of 1.5 MB on average; this JPEG of the same 1536 × 1024 frame is about
 * 86 KB, with no visible difference at full size. The 1536 width stays: the
 * cook-view hero asks for about 1670 px on a 1440 px desktop at DPR 2
 * (`MealImage.tsx`), and `next/image` re-encodes for delivery anyway.
 *
 * JPEG and not WebP: the Pinterest pin (`meal-plans/[slug]/pin.png`) draws the
 * stored files through `next/og`, and satori renders a WebP as blank.
 */
export const MEAL_IMAGE_MEDIA_TYPE = 'image/jpeg'
export const MEAL_IMAGE_EXTENSION = 'jpg'
const JPEG_QUALITY = 85

/**
 * Re-encode a meal image for storage. Any transparency is flattened on white,
 * the surface every image is drawn and fitted on, so the card's multiply
 * blend still drops it. Throws when the bytes are not an image sharp reads.
 */
export async function encodeMealImage(bytes: Uint8Array): Promise<Buffer> {
  return sharp(bytes)
    .flatten({ background: '#ffffff' })
    .jpeg({ quality: JPEG_QUALITY, mozjpeg: true })
    .toBuffer()
}

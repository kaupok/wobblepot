import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@vercel/blob', () => ({
  put: vi.fn(),
  del: vi.fn(),
}))

vi.mock('@/lib/errors', () => ({
  captureApiError: vi.fn(),
}))

import { del, put } from '@vercel/blob'
import sharp from 'sharp'

import { captureApiError } from '@/lib/errors'

import { deleteMealImage, discardMealImage, putMealImage } from './storage'

const mockPut = vi.mocked(put)
const mockDel = vi.mocked(del)

const blobUrl = 'https://store123.public.blob.vercel-storage.com/meals/meal-1-AbC123.png'

describe('putMealImage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockPut.mockResolvedValue({ url: blobUrl } as never)
  })

  /** A model-sized PNG with an alpha channel, as the image model returns. */
  const drawnPng = () =>
    sharp({
      create: {
        width: 1536,
        height: 1024,
        channels: 4,
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      },
    })
      .composite([
        {
          input: { create: { width: 400, height: 300, channels: 4, background: '#c0392b' } },
          left: 568,
          top: 362,
        },
      ])
      .png()
      .toBuffer()

  const uploaded = () => mockPut.mock.calls[0]![1] as Buffer

  it('uploads publicly as meals/{mealId}.jpg with a random suffix and returns the URL', async () => {
    const url = await putMealImage('meal-1', await drawnPng())

    expect(url).toBe(blobUrl)
    expect(mockPut).toHaveBeenCalledWith('meals/meal-1.jpg', expect.any(Buffer), {
      access: 'public',
      addRandomSuffix: true,
      contentType: 'image/jpeg',
    })
  })

  it('stores a JPEG at the drawn size, a small part of the PNG', async () => {
    const png = await drawnPng()

    await putMealImage('meal-1', png)

    const meta = await sharp(uploaded()).metadata()
    expect(meta.format).toBe('jpeg')
    expect([meta.width, meta.height]).toEqual([1536, 1024])
    expect(uploaded().length).toBeLessThan(png.length)
  })

  it('flattens transparency on white, the surface the card multiplies away', async () => {
    await putMealImage('meal-1', await drawnPng())

    const { data } = await sharp(uploaded())
      .extract({ left: 0, top: 0, width: 1, height: 1 })
      .raw()
      .toBuffer({ resolveWithObject: true })
    expect([...data]).toEqual([255, 255, 255])
  })

  it('rejects bytes that are not an image, without uploading', async () => {
    await expect(putMealImage('meal-1', Buffer.from('not an image'))).rejects.toThrow()
    expect(mockPut).not.toHaveBeenCalled()
  })

  it('does not pass credentials in — the SDK reads them from the environment', async () => {
    await putMealImage('meal-1', await drawnPng())

    const options = mockPut.mock.calls[0]?.[2]
    expect(options).not.toHaveProperty('token')
    expect(options).not.toHaveProperty('storeId')
  })
})

describe('deleteMealImage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('deletes the blob by URL', async () => {
    mockDel.mockResolvedValue(undefined)

    await deleteMealImage(blobUrl)

    expect(mockDel).toHaveBeenCalledWith(blobUrl)
  })

  it('propagates a failed delete', async () => {
    mockDel.mockRejectedValue(new Error('blob down'))

    await expect(deleteMealImage(blobUrl)).rejects.toThrow('blob down')
  })
})

describe('discardMealImage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('deletes the blob when there is one', async () => {
    mockDel.mockResolvedValue(undefined)

    await discardMealImage(blobUrl, '/api/test')

    expect(mockDel).toHaveBeenCalledWith(blobUrl)
  })

  it('does nothing when the meal had no image', async () => {
    await discardMealImage(null, '/api/test')

    expect(mockDel).not.toHaveBeenCalled()
  })

  it('reports and swallows a failed delete', async () => {
    const error = new Error('blob down')
    mockDel.mockRejectedValue(error)

    await expect(discardMealImage(blobUrl, '/api/test')).resolves.toBeUndefined()
    expect(vi.mocked(captureApiError)).toHaveBeenCalledWith(error, {
      route: '/api/test',
      operation: 'meal-image-delete',
    })
  })
})

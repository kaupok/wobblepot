import { describe, expect, it, vi } from 'vitest'

import type { Db } from './generate-global-meal-images'
import { isEncoded, parseArgs, run, type RunDeps, selectImages } from './reencode-meal-images'

const UPDATED = new Date('2026-09-01T00:00:00Z')

const meal = (id: string, imageUrl: string | null = `https://blob/${id}.png`) => ({
  id,
  name: `Meal ${id}`,
  imageUrl,
  updatedAt: UPDATED,
})

/** Each stored PNG is 1,000 bytes and encodes to 60. */
function deps(meals: ReturnType<typeof meal>[], overrides: Partial<RunDeps> = {}) {
  const updateMany = vi.fn(async () => ({ count: 1 }))
  const db = { meal: { findMany: vi.fn(async () => meals), updateMany } } as unknown as Db
  const lines: string[] = []
  const put = vi.fn(async (mealId: string) => `https://blob/${mealId}-new.jpg`)
  const remove = vi.fn(async () => {})
  const d: RunDeps = {
    db,
    fetchImage: vi.fn(async (url: string) => {
      if (url.includes('missing')) throw new Error('HTTP 404')
      return new Uint8Array(1_000)
    }),
    encode: vi.fn(async () => new Uint8Array(60)),
    put,
    remove,
    ask: vi.fn(async () => 'db.example'),
    env: { DATABASE_URL: 'postgresql://u:p@db.example/neondb', BLOB_READ_WRITE_TOKEN: 'rw' },
    now: () => new Date('2026-12-19T09:00:00Z'),
    log: (line) => lines.push(line),
    ...overrides,
  }
  return { d, updateMany, put, remove, lines }
}

describe('parseArgs', () => {
  it('defaults to a dry run and rejects --yes without --confirm', () => {
    expect(parseArgs([])).toEqual({ help: false, confirm: false, yes: undefined })
    expect(() => parseArgs(['--yes=db.example'])).toThrow('--yes only applies to --confirm')
    expect(() => parseArgs(['--all'])).toThrow('Unknown argument: --all')
  })
})

describe('isEncoded', () => {
  it('treats a .jpg or .jpeg URL as done and anything else as to do', () => {
    expect(isEncoded('https://blob/meals/a-x1.jpg')).toBe(true)
    expect(isEncoded('https://blob/meals/a-x1.JPEG?download=1')).toBe(true)
    expect(isEncoded('https://blob/meals/a-x1.png')).toBe(false)
    expect(isEncoded('https://blob/meals/a-x1.webp')).toBe(false)
  })
})

describe('selectImages', () => {
  it('groups meals by stored URL and leaves out those already JPEG', async () => {
    const shared = 'https://blob/shared.png'
    const { d } = deps([meal('a', shared), meal('b', shared), meal('c', 'https://blob/c.jpg')])

    const images = await selectImages(d.db)

    expect(images.map((i) => [i.url, i.meals.map((m) => m.id)])).toEqual([[shared, ['a', 'b']]])
  })
})

describe('run', () => {
  it('reports the sizes and writes nothing on a dry run', async () => {
    const { d, updateMany, put, remove, lines } = deps([meal('a'), meal('b')])

    const result = await run(parseArgs([]), d)

    expect(result).toEqual({ moved: 0, stale: 0, failed: 0, freedBytes: 0 })
    expect(updateMany).not.toHaveBeenCalled()
    expect(put).not.toHaveBeenCalled()
    expect(remove).not.toHaveBeenCalled()
    expect(d.ask).not.toHaveBeenCalled()
    expect(lines).toContain('Meal a  1 KB → 0 KB')
    expect(lines.join('\n')).toContain('2 image(s): 0.0 MB → 0.0 MB')
    expect(lines.join('\n')).toContain('Dry run')
  })

  it('uploads once per image, moves every meal on it under the pins, and deletes the old blob', async () => {
    const shared = 'https://blob/shared.png'
    const { d, updateMany, put, remove } = deps([meal('a', shared), meal('b', shared)])

    const result = await run(parseArgs(['--confirm', '--yes=db.example']), d)

    expect(result).toEqual({ moved: 2, stale: 0, failed: 0, freedBytes: 940 })
    expect(put).toHaveBeenCalledTimes(1)
    expect(put).toHaveBeenCalledWith('a', expect.any(Uint8Array))
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: 'b', imageUrl: shared, imageStatus: 'ready', updatedAt: UPDATED },
      data: { imageUrl: 'https://blob/a-new.jpg', updatedAt: UPDATED },
    })
    expect(remove).toHaveBeenCalledExactlyOnceWith(shared)
  })

  it('keeps the old blob while a meal that changed still points at it', async () => {
    const shared = 'https://blob/shared.png'
    const { d, updateMany, remove, lines } = deps([meal('a', shared), meal('b', shared)])
    updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 })

    const result = await run(parseArgs(['--confirm', '--yes=db.example']), d)

    expect(result).toEqual({ moved: 1, stale: 1, failed: 0, freedBytes: 0 })
    expect(remove).not.toHaveBeenCalled()
    expect(lines.join('\n')).toContain('old image kept, 1 meal(s) still point at it')
  })

  it('deletes the new JPEG when no meal moved to it', async () => {
    const { d, updateMany, remove } = deps([meal('a')])
    updateMany.mockResolvedValue({ count: 0 })

    const result = await run(parseArgs(['--confirm', '--yes=db.example']), d)

    expect(result).toEqual({ moved: 0, stale: 1, failed: 0, freedBytes: 0 })
    expect(remove).toHaveBeenCalledExactlyOnceWith('https://blob/a-new.jpg')
  })

  it('skips an image it cannot fetch and goes on with the rest', async () => {
    const { d, put } = deps([meal('a', 'https://blob/missing.png'), meal('b')])

    const result = await run(parseArgs(['--confirm', '--yes=db.example']), d)

    expect(result).toEqual({ moved: 1, stale: 0, failed: 1, freedBytes: 940 })
    expect(put).toHaveBeenCalledExactlyOnceWith('b', expect.any(Uint8Array))
  })

  it('goes on after a failed upload, and deletes a JPEG no meal moved to after a failed write', async () => {
    const { d, put, updateMany, remove, lines } = deps([meal('a'), meal('b'), meal('c')])
    put.mockRejectedValueOnce(new Error('Blob 503'))
    updateMany.mockRejectedValueOnce(new Error('connection reset'))

    const result = await run(parseArgs(['--confirm', '--yes=db.example']), d)

    expect(result).toEqual({ moved: 1, stale: 0, failed: 2, freedBytes: 940 })
    // `a` never uploaded; `b` uploaded but never moved, so its JPEG goes and its PNG stays.
    expect(remove.mock.calls).toEqual([['https://blob/b-new.jpg'], ['https://blob/c.png']])
    expect(lines.join('\n')).toContain('Meal a: could not be written: Blob 503')
  })

  it('writes nothing when the host typed back does not match', async () => {
    const { d, put } = deps([meal('a')], { ask: vi.fn(async () => 'other.example') })

    await expect(run(parseArgs(['--confirm']), d)).rejects.toThrow('Host not confirmed')
    expect(put).not.toHaveBeenCalled()
  })
})

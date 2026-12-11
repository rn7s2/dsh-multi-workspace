import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  buildDirectoryListing,
  crumbsOf,
  ListingError,
  MAX_LISTING_ENTRIES,
} from '../src/host/listing.js'
import type { ListingErrorCode } from '../src/host/listing.js'

let base: string

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'dsh-multi-workspace-listing-'))
})

afterEach(async () => {
  await rm(base, { recursive: true, force: true })
})

/**
 * Create a directory below the per-test base directory.
 * @param segments - path segments below the base.
 */
async function makeDir(...segments: string[]): Promise<string> {
  const dir = join(base, ...segments)
  await mkdir(dir, { recursive: true })
  return dir
}

/**
 * Await a rejection and assert it is a ListingError with the expected code.
 * @param run - operation expected to reject.
 * @param code - expected ListingError code.
 */
async function expectListingError(
  run: () => Promise<unknown>,
  code: ListingErrorCode,
): Promise<ListingError> {
  const outcome = await run().then(
    () => undefined,
    (error: unknown) => error,
  )
  expect(outcome).toBeInstanceOf(ListingError)
  const error = outcome as ListingError
  expect(error.code).toBe(code)
  return error
}

describe('buildDirectoryListing', () => {
  it('returns only directories, name-sorted, with hidden flags', async () => {
    const level = await makeDir('level')
    await makeDir('level', 'beta')
    await makeDir('level', 'Alpha')
    await makeDir('level', '.hidden')
    await writeFile(join(level, 'note.txt'), 'not a folder')

    const listing = await buildDirectoryListing(level, { home: resolve(base) })
    expect(listing.path).toBe(resolve(level))
    expect(listing.entries.map(entry => ({
      name: entry.name,
      path: entry.path,
      hidden: entry.hidden,
    }))).toEqual([
      { name: '.hidden', path: join(resolve(level), '.hidden'), hidden: true },
      { name: 'Alpha', path: join(resolve(level), 'Alpha'), hidden: false },
      { name: 'beta', path: join(resolve(level), 'beta'), hidden: false },
    ])
    // Every row carries the canonical spelling a member is recorded under.
    for (const entry of listing.entries) {
      expect(entry.real).toBe(await realpath(entry.path))
    }
    expect(listing.truncated).toBe(false)
  })

  it('follows directory symlinks and skips non-directory links', async () => {
    const level = await makeDir('links')
    const target = await makeDir('links', 'target')
    const file = join(level, 'file.txt')
    await writeFile(file, 'x')
    await symlink(target, join(level, 'to-dir'))
    await symlink(file, join(level, 'to-file'), 'file')
    await symlink(join(level, 'missing'), join(level, 'broken'))

    const listing = await buildDirectoryListing(level)
    expect(listing.entries.map(entry => entry.name)).toEqual(['target', 'to-dir'])
  })

  it('reports the home directory when no target is given', async () => {
    const home = await makeDir('home')
    await makeDir('home', 'project')
    const listing = await buildDirectoryListing(undefined, { home })
    expect(listing.path).toBe(resolve(home))
    expect(listing.home).toBe(resolve(home))
    expect(listing.entries.map(entry => entry.name)).toEqual(['project'])
  })

  it('cuts a large level at the bound and flags it', async () => {
    const level = await makeDir('many')
    for (const name of ['a', 'b', 'c', 'd', 'e']) await makeDir('many', name)
    const listing = await buildDirectoryListing(level, { limit: 2 })
    expect(listing.entries.map(entry => entry.name)).toEqual(['a', 'b'])
    expect(listing.truncated).toBe(true)
    expect(MAX_LISTING_ENTRIES).toBeGreaterThan(2)
  })

  it('rejects a relative path', async () => {
    const error = await expectListingError(
      () => buildDirectoryListing('relative/folder'),
      'path-not-absolute',
    )
    expect(error.message).toMatch(/absolute/i)
  })

  it('rejects a missing directory', async () => {
    await expectListingError(() => buildDirectoryListing(join(base, 'missing')), 'path-missing')
  })

  it('rejects a file', async () => {
    const file = join(base, 'file.txt')
    await writeFile(file, 'x')
    await expectListingError(() => buildDirectoryListing(file), 'path-not-directory')
  })
})

describe('buildDirectoryListing on a Windows host', () => {
  it('reports the drives, hides Windows system folders, and sorts case-insensitively', async () => {
    const level = await makeDir('win')
    for (const name of ['zeta', 'Alpha', 'beta', 'AppData', '$Recycle.Bin', 'System Volume Information']) {
      await makeDir('win', name)
    }
    const drives = [
      { name: 'C:', path: 'C:\\', hidden: false },
      { name: 'D:', path: 'D:\\', hidden: false },
    ]
    const listing = await buildDirectoryListing(level, {
      platform: 'win32',
      drives: async () => drives,
    })
    expect(listing.roots).toEqual(drives)
    expect(listing.entries.map(entry => [entry.name, entry.hidden])).toEqual([
      ['$Recycle.Bin', true],
      ['Alpha', false],
      ['AppData', true],
      ['beta', false],
      ['System Volume Information', true],
      ['zeta', false],
    ])
  })

  it('omits the drive list when enumeration fails or on POSIX hosts', async () => {
    const level = await makeDir('quiet')
    const failing = await buildDirectoryListing(level, {
      platform: 'win32',
      drives: async () => {
        throw new Error('no drives')
      },
    })
    expect(failing.roots).toBeUndefined()
    const posix = await buildDirectoryListing(level, { platform: 'linux' })
    expect(posix.roots).toBeUndefined()
  })

  it.runIf(process.platform === 'win32')('enumerates the real drives, including the system drive', async () => {
    const { listWindowsDrives } = await import('../src/host/listing.js')
    const drives = await listWindowsDrives()
    const systemDrive = (process.env['SystemDrive'] ?? 'C:').toUpperCase()
    expect(drives.map(drive => drive.name)).toContain(systemDrive)
    expect(drives.every(drive => /^[A-Z]:\\$/.test(drive.path))).toBe(true)
  })
})

describe('crumbsOf', () => {
  it('returns root-first ancestors ending at the target', async () => {
    const target = await makeDir('a', 'b', 'c')
    const crumbs = crumbsOf(resolve(target))
    expect(crumbs[0]).toEqual({ name: resolve('/'), path: resolve('/'), hidden: false })
    expect(crumbs.at(-1)?.path).toBe(resolve(target))
    expect(crumbs.map(crumb => crumb.name)).toContain('a')
    expect(crumbs.map(crumb => crumb.name)).toContain('b')
    expect(crumbs.map(crumb => crumb.name)).toContain('c')
  })
})

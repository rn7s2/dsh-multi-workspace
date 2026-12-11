/**
 * Host side of the in-app directory browser.
 *
 * The Web profile cannot show an operating-system folder panel: the Host may
 * be a remote Linux machine with no display, and any panel would open on the
 * host's screen rather than in the operator's browser. This module serves the
 * small read-only listing primitive the browser dialog needs, so the Web
 * profile can pick several folders without depending on an OS dialog.
 *
 * Only directories are returned; files are skipped. Symlinks are followed to
 * decide whether they name a directory. The listing is bounded so a huge level
 * cannot exhaust memory or the wire.
 *
 * @module dsh-multi-workspace/host/listing
 */
import { opendir, readdir, realpath, stat } from 'node:fs/promises'
import type { Dirent } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import type { DirectoryEntry, DirectoryListing } from '../shared/listing.js'
import { isErrorCode } from './platform.js'

/** Most child directories one listing returns. */
export const MAX_LISTING_ENTRIES = 2000

/** Stable reason a listing request was rejected. */
export type ListingErrorCode = 'path-not-absolute' | 'path-missing' | 'path-not-directory' | 'listing-failed'

/**
 * Rejection raised while building one directory listing. The transport maps
 * {@link ListingError.code} onto a stable Remote failure.
 */
export class ListingError extends Error {
  /** Stable machine-readable reason. */
  readonly code: ListingErrorCode

  constructor(code: ListingErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'ListingError'
    this.code = code
  }
}

/** Child entries classified at once while building a listing. */
const LISTING_CONCURRENCY = 32

/** Inputs of {@link buildDirectoryListing}. */
export interface ListingOptions {
  /** Home directory used when no target is supplied; defaults to `os.homedir()`. */
  home?: string
  /** Most child directories to return; defaults to {@link MAX_LISTING_ENTRIES}. */
  limit?: number
  /** Host platform; defaults to `process.platform`. */
  platform?: NodeJS.Platform
  /** Drive enumeration override (tests); defaults to {@link listWindowsDrives} on Windows. */
  drives?: () => Promise<DirectoryEntry[]>
}

/** How long one drive probe may take before the drive is listed unverified. */
const DRIVE_PROBE_TIMEOUT_MS = 750

/**
 * Enumerate the drive roots of a Windows Host (`C:\`, `D:\`, ...).
 *
 * Every letter is probed in parallel. A disconnected network drive can stall
 * a probe for seconds, so a probe that has not answered in time keeps its
 * drive in the list; opening it later reports the real failure.
 *
 * @returns the drive roots in letter order.
 */
export async function listWindowsDrives(): Promise<DirectoryEntry[]> {
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('')
  const probes = letters.map(async letter => {
    const root = `${letter}:\\`
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<boolean>(settle => {
      timer = setTimeout(() => settle(true), DRIVE_PROBE_TIMEOUT_MS)
    })
    const probe = stat(root).then(
      info => info.isDirectory(),
      () => false,
    )
    try {
      return (await Promise.race([probe, timeout])) ? root : null
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
  })
  const roots = await Promise.all(probes)
  return roots
    .filter((root): root is string => root !== null)
    .map(root => ({ name: root.slice(0, 2), path: root, hidden: false }))
}

/**
 * Windows folders the shell hides by default even though their names carry no
 * dot: system areas at a drive root and per-user plumbing.
 */
const WINDOWS_HIDDEN_NAMES = new Set([
  '$recycle.bin',
  '$windows.~bt',
  '$windows.~ws',
  '$winreagent',
  'config.msi',
  'documents and settings',
  'msocache',
  'programdata',
  'recovery',
  'system volume information',
  'appdata',
])

/**
 * Whether a child directory is hidden by the host's convention.
 * @param parent - listed directory.
 * @param entry - the child dirent.
 * @param platform - host platform.
 * @returns true for dot-prefixed names everywhere, plus Windows system folders
 *   and the legacy compatibility junctions (`Application Data`, `My Documents`,
 *   ...) that Windows refuses to list.
 */
async function isHiddenEntry(
  parent: string,
  entry: { name: string; isSymbolicLink: () => boolean },
  platform: NodeJS.Platform,
): Promise<boolean> {
  if (entry.name.startsWith('.')) return true
  if (platform !== 'win32') return false
  if (WINDOWS_HIDDEN_NAMES.has(entry.name.toLowerCase())) return true
  if (!entry.isSymbolicLink()) return false
  // Compatibility junctions deny listing to everyone; Explorer hides them.
  try {
    const handle = await opendir(join(parent, entry.name))
    await handle.close()
    return false
  } catch (error) {
    return isErrorCode(error, 'EPERM') || isErrorCode(error, 'EACCES')
  }
}

/**
 * Whether one dirent names a directory, following symlinks.
 * @param parent - listed directory.
 * @param entry - dirent to classify.
 * @returns true for directories and symlinks that resolve to directories.
 */
async function isDirectoryEntry(
  parent: string,
  entry: { name: string; isDirectory: () => boolean; isSymbolicLink: () => boolean },
): Promise<boolean> {
  if (entry.isDirectory()) return true
  if (!entry.isSymbolicLink()) return false
  try {
    return (await stat(join(parent, entry.name))).isDirectory()
  } catch {
    // A broken or unreadable link is not a usable folder row.
    return false
  }
}

/**
 * Ancestor chain from the filesystem root to one directory.
 * @param target - absolute directory.
 * @returns root-first crumbs; the root crumb carries its full path as its name.
 */
export function crumbsOf(target: string): DirectoryEntry[] {
  const crumbs: DirectoryEntry[] = []
  let current = target
  while (true) {
    const parent = dirname(current)
    if (parent === current) {
      crumbs.push({ name: current, path: current, hidden: false })
      break
    }
    crumbs.push({ name: basename(current), path: current, hidden: false })
    current = parent
  }
  return crumbs.reverse()
}

/**
 * Build one directory level for the browser dialog.
 * @param targetPath - absolute directory to list; absent lists {@link ListingOptions.home}.
 * @param options - home directory and result bound.
 * @returns the level, its ancestry, and whether it was truncated.
 * @throws {ListingError} for a relative or missing target, a non-directory, or an unreadable level.
 */
export async function buildDirectoryListing(
  targetPath?: string,
  options: ListingOptions = {},
): Promise<DirectoryListing> {
  const home = resolve(options.home ?? homedir())
  if (targetPath !== undefined && !isAbsolute(targetPath)) {
    throw new ListingError('path-not-absolute', `Folder path must be absolute: "${targetPath}".`)
  }
  const target = targetPath === undefined ? home : resolve(targetPath)
  const limit = Math.max(1, options.limit ?? MAX_LISTING_ENTRIES)
  const platform = options.platform ?? process.platform

  let info: Awaited<ReturnType<typeof stat>>
  try {
    info = await stat(target)
  } catch (error) {
    if (isErrorCode(error, 'ENOENT')) {
      throw new ListingError('path-missing', `Folder does not exist: "${target}".`, { cause: error })
    }
    throw new ListingError('listing-failed', `Could not open folder "${target}".`, { cause: error })
  }
  if (!info.isDirectory()) {
    throw new ListingError('path-not-directory', `Not a directory: "${target}".`)
  }

  let dirents: Dirent[]
  try {
    dirents = await readdir(target, { withFileTypes: true })
  } catch (error) {
    throw new ListingError('listing-failed', `Could not list folder "${target}".`, { cause: error })
  }

  // Classify in bounded parallel batches: one sequential stat/realpath per
  // entry made very large levels (`/nix/store`, `node_modules`) crawl.
  const entries: DirectoryEntry[] = []
  for (let start = 0; start < dirents.length; start += LISTING_CONCURRENCY) {
    const batch = dirents.slice(start, start + LISTING_CONCURRENCY)
    const rows = await Promise.all(
      batch.map(async (dirent): Promise<DirectoryEntry | null> => {
        if (!(await isDirectoryEntry(target, dirent))) return null
        const path = join(target, dirent.name)
        const real = await realpath(path).catch(() => path)
        return { name: dirent.name, path, hidden: await isHiddenEntry(target, dirent, platform), real }
      }),
    )
    for (const row of rows) if (row !== null) entries.push(row)
  }
  // Windows names are case-insensitive, and Explorer orders them that way.
  const key = (name: string): string => (platform === 'win32' ? name.toLowerCase() : name)
  entries.sort((left, right) => {
    const a = key(left.name)
    const b = key(right.name)
    return a < b ? -1 : a > b ? 1 : 0
  })
  const truncated = entries.length > limit
  if (truncated) entries.length = limit

  const listing: DirectoryListing = { path: target, home, crumbs: crumbsOf(target), entries, truncated }
  if (platform === 'win32') {
    const roots = await (options.drives ?? listWindowsDrives)().catch(() => [])
    if (roots.length > 0) listing.roots = roots
  }
  return listing
}

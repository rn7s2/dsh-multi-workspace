/**
 * Host-platform differences the filesystem side has to respect.
 *
 * - **Member links.** POSIX hosts use ordinary directory symlinks. Windows
 *   needs a privilege (or Developer Mode) for those, so a local target is
 *   linked as a directory junction instead, which any account may create and
 *   which every tool follows transparently. A UNC target cannot be the target
 *   of a junction, so it falls back to a directory symlink.
 * - **Path identity.** Windows paths are case-insensitive, so containment and
 *   duplicate checks compare a case-folded key there; POSIX keeps exact
 *   comparison.
 *
 * @module dsh-multi-workspace/host/platform
 */
import { symlink } from 'node:fs/promises'
import { sep as hostSep } from 'node:path'

/** Link type handed to `fs.symlink` for one member directory. */
export type DirectoryLinkType = 'dir' | 'junction'

/**
 * Choose how one member directory is linked on this host.
 * @param target - absolute, canonical target directory.
 * @param platform - host platform; defaults to `process.platform`.
 * @returns `junction` for a local Windows target, `dir` otherwise.
 */
export function directoryLinkType(
  target: string,
  platform: NodeJS.Platform = process.platform,
): DirectoryLinkType {
  if (platform !== 'win32') return 'dir'
  // Junctions cannot point at network shares (`\\server\share`, `\\?\UNC\...`).
  return isUncPath(target) ? 'dir' : 'junction'
}

/**
 * Whether a Windows path names a network location.
 * @param path - absolute Windows path.
 * @returns true for `\\server\share` and `\\?\UNC\server\share` spellings.
 */
export function isUncPath(path: string): boolean {
  if (/^[\\/]{2}[?.][\\/]UNC[\\/]/i.test(path)) return true
  return /^[\\/]{2}(?![?.][\\/])/.test(path)
}

/**
 * Create the entry that links one member directory into a combined workspace.
 * @param target - absolute, canonical target directory.
 * @param path - entry path inside the combined workspace directory.
 * @param platform - host platform; defaults to `process.platform`.
 */
export async function linkDirectory(
  target: string,
  path: string,
  platform: NodeJS.Platform = process.platform,
): Promise<void> {
  try {
    await symlink(target, path, directoryLinkType(target, platform))
  } catch (error) {
    if (platform === 'win32' && isErrorCode(error, 'EPERM') && isUncPath(target)) {
      throw new Error(
        `Windows refused to create a symbolic link to the network folder "${target}". ` +
          'Enable Developer Mode (Settings → System → For developers) or run DeepSeek Harness as an administrator, ' +
          'or pick a folder on a local drive.',
        { cause: error },
      )
    }
    throw error
  }
}

/**
 * Comparison key of one absolute path on this host.
 * @param path - absolute path.
 * @param platform - host platform; defaults to `process.platform`.
 * @returns the path itself on POSIX, its lower-case form on Windows.
 */
export function pathKey(path: string, platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? path.toLowerCase() : path
}

/**
 * Whether two absolute paths name the same location on this host.
 * @param left - absolute path.
 * @param right - absolute path.
 * @param platform - host platform; defaults to `process.platform`.
 */
export function samePath(left: string, right: string, platform: NodeJS.Platform = process.platform): boolean {
  return pathKey(left, platform) === pathKey(right, platform)
}

/**
 * Whether `candidate` is `root` itself or a descendant of it. Both paths must
 * already be normalized absolute paths in the host's own spelling.
 * @param candidate - absolute candidate path.
 * @param root - absolute root path.
 * @param platform - host platform; defaults to `process.platform`.
 * @param separator - path separator; defaults to the host's.
 */
export function isSameOrInside(
  candidate: string,
  root: string,
  platform: NodeJS.Platform = process.platform,
  separator: string = hostSep,
): boolean {
  const left = pathKey(candidate, platform)
  const right = pathKey(root, platform)
  if (left === right) return true
  const prefix = right.endsWith(separator) ? right : `${right}${separator}`
  return left.startsWith(prefix)
}

/**
 * Read an errno-style `code` off an unknown rejection value.
 * @param error - rejection value.
 * @param code - errno code to compare against.
 */
export function isErrorCode(error: unknown, code: string): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === code
  )
}

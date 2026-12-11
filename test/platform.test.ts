import { lstat, mkdir, mkdtemp, readlink, realpath, rm, stat, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  directoryLinkType,
  isSameOrInside,
  isUncPath,
  linkDirectory,
  pathKey,
  samePath,
} from '../src/host/platform.js'

describe('directoryLinkType', () => {
  it('uses plain directory symlinks on POSIX hosts', () => {
    expect(directoryLinkType('/home/me/alpha', 'linux')).toBe('dir')
    expect(directoryLinkType('/Users/me/alpha', 'darwin')).toBe('dir')
  })

  it('uses junctions for local Windows folders and symlinks for network shares', () => {
    expect(directoryLinkType('C:\\code\\alpha', 'win32')).toBe('junction')
    expect(directoryLinkType('\\\\server\\share\\alpha', 'win32')).toBe('dir')
    expect(directoryLinkType('\\\\?\\UNC\\server\\share', 'win32')).toBe('dir')
  })
})

describe('isUncPath', () => {
  it('recognizes network spellings only', () => {
    expect(isUncPath('\\\\server\\share')).toBe(true)
    expect(isUncPath('//server/share')).toBe(true)
    expect(isUncPath('\\\\?\\UNC\\server\\share')).toBe(true)
    expect(isUncPath('\\\\?\\C:\\code')).toBe(false)
    expect(isUncPath('C:\\code')).toBe(false)
    expect(isUncPath('/home/me')).toBe(false)
  })
})

describe('path identity', () => {
  it('folds case on Windows only', () => {
    expect(pathKey('C:\\Code\\Alpha', 'win32')).toBe('c:\\code\\alpha')
    expect(pathKey('/Code/Alpha', 'linux')).toBe('/Code/Alpha')
    expect(samePath('C:\\Code', 'c:\\code', 'win32')).toBe(true)
    expect(samePath('/Code', '/code', 'linux')).toBe(false)
  })

  it('tests containment with the host separator and case rules', () => {
    expect(isSameOrInside('C:\\Users\\Me\\.dsh\\multi-workspaces\\x', 'c:\\users\\me\\.dsh\\multi-workspaces', 'win32', '\\')).toBe(true)
    expect(isSameOrInside('C:\\root', 'c:\\ROOT', 'win32', '\\')).toBe(true)
    expect(isSameOrInside('C:\\root2', 'C:\\root', 'win32', '\\')).toBe(false)
    expect(isSameOrInside('C:\\x', 'C:\\', 'win32', '\\')).toBe(true)
    expect(isSameOrInside('/root/child', '/root', 'linux', '/')).toBe(true)
    expect(isSameOrInside('/Root/child', '/root', 'linux', '/')).toBe(false)
    expect(isSameOrInside('/root2', '/root', 'linux', '/')).toBe(false)
    expect(isSameOrInside('/x', '/', 'linux', '/')).toBe(true)
  })
})

describe('linkDirectory', () => {
  let base: string

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), 'mw-platform-'))
  })

  afterEach(async () => {
    await rm(base, { recursive: true, force: true })
  })

  it('creates a link that resolves to the folder and can be unlinked without touching it', async () => {
    const target = join(base, 'Target')
    await mkdir(target)
    const entry = join(base, 'entry')
    await linkDirectory(target, entry)
    expect((await lstat(entry)).isSymbolicLink()).toBe(true)
    expect(await realpath(entry)).toBe(await realpath(target))
    expect(await readlink(entry)).toBe(target)
    await unlink(entry)
    expect((await stat(target)).isDirectory()).toBe(true)
  })
})

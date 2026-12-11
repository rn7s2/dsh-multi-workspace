/**
 * Filesystem side of a combined workspace: validate the selected directories,
 * materialize one real directory of symlinks, and edit that directory's member
 * set in place. The directory is named after a time-ordered UUID, so its
 * identity never depends on the folders it happens to hold and adding or
 * removing folders never renames the path a Session already recorded.
 *
 * @module dsh-multi-workspace/host/fs
 */
import { lstat, mkdir, readdir, readFile, realpath, rename, rm, rmdir, stat, unlink, writeFile } from 'node:fs/promises'
import { basename, isAbsolute, join, resolve } from 'node:path'
import { HARD_MAX_PATHS, deriveTitleFromPaths, isAutoTitle, uniqueTitle } from '../shared/naming.js'
import { MANIFEST_FILE, MIN_MEMBERS, type WorkspaceLink } from '../shared/rpc.js'
import { uuidv7 } from '../shared/uuid.js'
import { SelectionError, buildPlan, planAddition, planRemoval } from './core.js'
import type { SelectionPlan } from './core.js'
import { isErrorCode, isSameOrInside, linkDirectory, pathKey } from './platform.js'

/** How many times a manifest write is retried after a rename race. */
const MAX_MANIFEST_ATTEMPTS = 3

/** Tail of the mutation chain of each directory, keyed by its resolved path. */
const mutationTails = new Map<string, Promise<void>>()

/**
 * Serialize every mutation of one combined workspace. Two edits at once, or an
 * edit racing the manifest sync that follows a rename, would otherwise
 * interleave their read-modify-write pairs and drop a member.
 * @param dir - directory the mutation touches.
 * @param run - the mutation to perform.
 * @returns the mutation's result.
 */
async function withWorkspaceLock<T>(dir: string, run: () => Promise<T>): Promise<T> {
  const key = await realpath(dir).catch(() => resolve(dir))
  const prior = mutationTails.get(key) ?? Promise.resolve()
  const settled = prior.then(run, run)
  const tail = settled.then(
    () => undefined,
    () => undefined,
  )
  mutationTails.set(key, tail)
  void tail.then(() => {
    if (mutationTails.get(key) === tail) mutationTails.delete(key)
  })
  return await settled
}

/** Manifest versions this build understands; 1 predates the UUID identity. */
const VERSIONS = [1, 2] as const

/** Metadata written into every combined workspace directory. */
export interface WorkspaceManifest {
  /** Manifest schema version. */
  version: typeof VERSIONS[number]
  /** Discriminator so a stray file can be recognized. */
  kind: 'dsh-multi-workspace'
  /** Durable identity: the directory's own name when the workspace was created by this build. */
  id: string
  /** Creation time in ISO 8601. */
  createdAt: string
  /** Durable Workspace title. */
  title: string
  /** Whether {@link WorkspaceManifest.title} is derived from the folders and may be recomputed. */
  titleAuto: boolean
  /** Symlinks created in the directory, in member order. */
  links: WorkspaceLink[]
}

/** One combined workspace as read back from disk. */
export interface CombinedWorkspace {
  /** Absolute directory. */
  dir: string
  /** Durable identity (directory name for workspaces this build created). */
  id: string
  /** Durable Workspace title. */
  title: string
  /** Whether the title is derived from the folders. */
  titleAuto: boolean
  /** Creation stamp recorded in the manifest, or an empty string for a manifest without one. */
  createdAt: string
  /** Member links in member order. */
  links: WorkspaceLink[]
}

/** Inputs of {@link materializeWorkspace}. */
export interface MaterializeOptions {
  /** Directory that holds every combined workspace (created when missing). */
  rootDir: string
  /** Absolute source directories in selection order. */
  paths: readonly string[]
  /** Optional explicit Workspace title. */
  title?: string
  /** Minimum number of folders required; defaults to 2. */
  minPaths?: number
  /** Titles of the other registered workspaces, used to keep an automatic title unique. */
  takenTitles?: readonly string[]
}

/** Result of a successful materialization. */
export interface MaterializedWorkspace {
  /** Absolute path of the real combined workspace directory. */
  dir: string
  /** Durable identity. */
  id: string
  /** Durable Workspace title. */
  title: string
  /** Whether the title is derived from the folders. */
  titleAuto: boolean
  /** Canonical source directories in selection order. */
  sources: string[]
  /** Symlinks inside {@link dir}, in member order. */
  links: WorkspaceLink[]
  /** True when an existing unowned directory was adopted instead of created. */
  adopted: boolean
}

/** Inputs of {@link addFolders} and {@link removeFolders}. */
export interface EditOptions {
  /** Directory that holds every combined workspace; the edited directory must be inside it. */
  rootDir: string
  /** Titles of every other registered Workspace, used when the title is recomputed. */
  takenTitles?: readonly string[]
  /** Lowest member count an edit may leave behind; defaults to 2. */
  minMembers?: number
}

/** Result of an edit. */
export interface EditedWorkspace {
  /**
   * The workspace after the edit. Its `title` is still the previous one: the
   * caller publishes the new title first and only then persists it, so a failed
   * publication cannot leave the manifest claiming a title the registry does
   * not hold.
   */
  workspace: CombinedWorkspace
  /** Links added or removed by the edit. */
  changed: WorkspaceLink[]
  /** Title this edit implies; publish it, then persist it with {@link syncWorkspaceTitle}. */
  title: string
  /** Whether {@link EditedWorkspace.title} is derived from the folders. */
  titleAuto: boolean
}

/**
 * Validate and canonicalize the selected source directories.
 *
 * Paths are checked in selection order: absolute, present, a directory, then
 * resolved with `realpath` (so symlinked spellings collapse onto one source).
 * The first violation wins, which makes the reported code predictable.
 *
 * @param paths - directories chosen by the operator.
 * @param options - workspace root (for the containment check) and minimum count.
 * @returns canonical absolute directories in selection order.
 * @throws {SelectionError} with a code from {@link SelectionErrorCode}.
 */
export async function resolveSources(
  paths: readonly string[],
  options: { rootDir: string; minPaths?: number },
): Promise<string[]> {
  const minPaths = options.minPaths ?? MIN_MEMBERS
  if (paths.length === 0) {
    throw new SelectionError('empty-selection', 'No folders were selected; choose at least one folder.')
  }
  if (paths.length > HARD_MAX_PATHS) {
    throw new SelectionError(
      'too-many-paths',
      `At most ${HARD_MAX_PATHS} folders can be combined; ${paths.length} were selected.`,
    )
  }
  if (paths.length < minPaths) {
    throw new SelectionError(
      'too-few-paths',
      `A combined workspace needs at least ${minPaths} folders; ${paths.length} were selected.`,
    )
  }

  const rootDir = await canonicalRoot(options.rootDir)
  const rawSeen = new Set<string>()
  const canonicalSeen = new Set<string>()
  const sources: string[] = []

  for (const rawPath of paths) {
    const canonical = await canonicalSource(rawPath, rootDir, rawSeen, canonicalSeen)
    sources.push(canonical)
  }

  return sources
}

/**
 * Canonicalize one selected directory and record it in the duplicate sets.
 * @param rawPath - path as chosen by the operator.
 * @param rootDir - canonical workspace root.
 * @param rawSeen - raw spellings already accepted.
 * @param canonicalSeen - resolved paths already accepted.
 * @returns the resolved directory.
 * @throws {SelectionError} when the path is unusable or repeated.
 */
async function canonicalSource(
  rawPath: string,
  rootDir: string,
  rawSeen: Set<string>,
  canonicalSeen: Set<string>,
): Promise<string> {
  if (!isAbsolute(rawPath)) {
    throw new SelectionError(
      'path-not-absolute',
      `Folder path must be absolute: "${rawPath}". Choose the folder through the directory picker.`,
    )
  }
  if (rawSeen.has(pathKey(rawPath))) {
    throw new SelectionError('duplicate-path', `Folder was selected more than once: "${rawPath}".`)
  }
  rawSeen.add(pathKey(rawPath))

  let info: Awaited<ReturnType<typeof stat>>
  try {
    info = await stat(rawPath)
  } catch (cause) {
    if (isErrorCode(cause, 'ENOTDIR')) {
      throw new SelectionError('path-not-directory', `Not a directory: "${rawPath}".`, { cause })
    }
    throw new SelectionError(
      'path-missing',
      `Folder does not exist or is not accessible: "${rawPath}".`,
      { cause },
    )
  }
  if (!info.isDirectory()) {
    throw new SelectionError('path-not-directory', `Not a directory: "${rawPath}".`)
  }

  let canonical: string
  try {
    canonical = await realpath(rawPath)
  } catch (cause) {
    throw new SelectionError('path-missing', `Could not resolve folder path: "${rawPath}".`, { cause })
  }
  if (canonicalSeen.has(pathKey(canonical))) {
    throw new SelectionError(
      'duplicate-path',
      `Folder "${rawPath}" resolves to "${canonical}", which is already selected.`,
    )
  }
  canonicalSeen.add(pathKey(canonical))

  if (isInsideRoot(canonical, rootDir)) {
    throw new SelectionError(
      'inside-workspace-root',
      `Folder "${rawPath}" is inside the combined-workspace root "${rootDir}"; choose a folder outside it.`,
    )
  }
  return canonical
}

/**
 * Create a combined workspace directory, its symlinks, and its manifest.
 *
 * When an unregistered directory under the root already holds exactly these
 * folders, that directory is reused (and repaired) instead of allocating a
 * second identity for the same set.
 *
 * @param options - root, selected paths, and optional title/minimum.
 * @returns the directory, title, canonical sources, links, and adoption flag.
 * @throws {SelectionError} `root-unavailable`, `materialize-failed`, or a
 * validation code from {@link resolveSources}.
 */
export async function materializeWorkspace(options: MaterializeOptions): Promise<MaterializedWorkspace> {
  const rootDir = resolve(options.rootDir)
  const sources = await resolveSources(options.paths, {
    rootDir,
    ...(options.minPaths === undefined ? {} : { minPaths: options.minPaths }),
  })
  const basePlan = options.title === undefined ? buildPlan(sources) : buildPlan(sources, { title: options.title })
  const plan: SelectionPlan = basePlan.titleAuto
    ? { ...basePlan, title: uniqueTitle(basePlan.title, options.takenTitles ?? []) }
    : basePlan

  try {
    await mkdir(rootDir, { recursive: true })
  } catch (cause) {
    throw new SelectionError(
      'root-unavailable',
      `Could not create the combined-workspace root "${rootDir}": ${messageOf(cause)}`,
      { cause },
    )
  }

  const reusable = await findReusableDirectory(rootDir, sources)
  if (reusable !== undefined) {
    // Adoption rewrites the manifest, so it takes the same lock an edit does.
    const adopted = await withWorkspaceLock(reusable, () => adoptDirectory(reusable, plan))
    return {
      dir: adopted.dir,
      id: adopted.id,
      title: adopted.title,
      titleAuto: adopted.titleAuto,
      sources,
      links: adopted.links,
      adopted: true,
    }
  }

  const dir = await createWorkspaceDirectory(rootDir, plan)
  return {
    dir,
    id: basename(dir),
    title: plan.title,
    titleAuto: plan.titleAuto,
    sources,
    links: plan.links,
    adopted: false,
  }
}

/**
 * Append folders to an existing combined workspace.
 * @param dir - absolute combined-workspace directory inside {@link EditOptions.rootDir}.
 * @param paths - absolute directories to link in.
 * @param options - workspace root, sibling titles, and member floor.
 * @returns the updated workspace and the links that were added.
 * @throws {SelectionError} for an unknown directory, a duplicate member, or a failed write.
 */
export async function addFolders(
  dir: string,
  paths: readonly string[],
  options: EditOptions,
): Promise<EditedWorkspace> {
  const target = resolve(dir)
  return await withWorkspaceLock(target, () => addFoldersLocked(target, paths, options))
}

/**
 * Append folders with the directory lock already held.
 * @param dir - absolute combined-workspace directory.
 * @param paths - absolute directories to link in.
 * @param options - workspace root, sibling titles, and member floor.
 * @returns the updated workspace and the links that were added.
 */
async function addFoldersLocked(
  dir: string,
  paths: readonly string[],
  options: EditOptions,
): Promise<EditedWorkspace> {
  const workspace = await requireCombinedWorkspace(dir, options.rootDir)
  if (paths.length === 0) {
    throw new SelectionError('empty-selection', 'No folders were selected; choose at least one folder.')
  }
  if (workspace.links.length + paths.length > HARD_MAX_PATHS) {
    throw new SelectionError(
      'too-many-paths',
      `A combined workspace holds at most ${HARD_MAX_PATHS} folders; this one would hold ${workspace.links.length + paths.length}.`,
    )
  }

  const rawSeen = new Set<string>()
  const canonicalSeen = new Set(workspace.links.map(link => pathKey(link.target)))
  const rootDir = await canonicalRoot(options.rootDir)
  const sources: string[] = []
  for (const rawPath of paths) {
    if (canonicalSeen.has(pathKey(rawPath))) {
      throw new SelectionError('duplicate-path', `Folder is already part of this workspace: "${rawPath}".`)
    }
    const canonical = await canonicalSource(rawPath, rootDir, rawSeen, canonicalSeen)
    sources.push(canonical)
  }

  const added = planAddition(workspace.links, sources)
  const created: WorkspaceLink[] = []
  try {
    for (const link of added) {
      await linkDirectory(link.target, join(workspace.dir, link.name))
      created.push(link)
    }
  } catch (cause) {
    await unlinkQuietly(workspace.dir, created)
    throw new SelectionError(
      'materialize-failed',
      `Could not add the folders to "${workspace.dir}": ${messageOf(cause)}`,
      { cause },
    )
  }

  const links = [...workspace.links, ...added]
  try {
    const next = await commitMembers(workspace, links, options)
    return { ...next, changed: added }
  } catch (error) {
    await unlinkQuietly(workspace.dir, created)
    throw error
  }
}

/**
 * Remove folders from an existing combined workspace. The target directories
 * are never touched: only the symlinks and the manifest entry are dropped.
 * @param dir - absolute combined-workspace directory inside {@link EditOptions.rootDir}.
 * @param names - entry names to drop.
 * @param options - workspace root, sibling titles, and member floor.
 * @returns the updated workspace and the links that were removed.
 * @throws {SelectionError} for an unknown member, a short remainder, or a failed write.
 */
export async function removeFolders(
  dir: string,
  names: readonly string[],
  options: EditOptions,
): Promise<EditedWorkspace> {
  const target = resolve(dir)
  return await withWorkspaceLock(target, () => removeFoldersLocked(target, names, options))
}

/**
 * Remove folders with the directory lock already held.
 * @param dir - absolute combined-workspace directory.
 * @param names - entry names to drop.
 * @param options - workspace root, sibling titles, and member floor.
 * @returns the updated workspace and the links that were removed.
 */
async function removeFoldersLocked(
  dir: string,
  names: readonly string[],
  options: EditOptions,
): Promise<EditedWorkspace> {
  const workspace = await requireCombinedWorkspace(dir, options.rootDir)
  const { remaining, removed } = planRemoval(workspace.links, names, options.minMembers ?? MIN_MEMBERS)

  const unlinked: WorkspaceLink[] = []
  try {
    for (const link of removed) {
      const entryPath = join(workspace.dir, link.name)
      const info = await lstat(entryPath).catch(() => null)
      // The link may already be gone (removed by hand, or by an earlier
      // partial run); the manifest entry is still ours to drop.
      if (info === null) continue
      if (!info.isSymbolicLink()) {
        throw new SelectionError(
          'materialize-failed',
          `"${link.name}" is not a link created by this plugin; remove it from the directory by hand.`,
        )
      }
      await unlink(entryPath)
      unlinked.push(link)
    }
  } catch (cause) {
    await restoreLinks(workspace.dir, unlinked)
    if (cause instanceof SelectionError) throw cause
    throw new SelectionError(
      'materialize-failed',
      `Could not remove the folders from "${workspace.dir}": ${messageOf(cause)}`,
      { cause },
    )
  }

  try {
    const next = await commitMembers(workspace, remaining, options)
    return { ...next, changed: removed }
  } catch (error) {
    await restoreLinks(workspace.dir, unlinked)
    throw error
  }
}

/**
 * Read a combined workspace directory, but only when it really lives under the
 * plugin's own root. A directory elsewhere that happens to hold a file with the
 * manifest name is not ours to read or edit.
 * @param dir - absolute directory named by a caller.
 * @param rootDir - configured combined-workspace root.
 * @returns the workspace, or null when it is not a combined workspace under the root.
 */
export async function readCombinedWorkspaceWithin(
  dir: string,
  rootDir: string,
): Promise<CombinedWorkspace | null> {
  if (!isAbsolute(dir)) return null
  const absolute = resolve(dir)
  const root = await canonicalRoot(rootDir)
  const real = await realpath(absolute).catch(() => absolute)
  if (!isInsideRoot(real, root)) return null
  return await readCombinedWorkspace(real)
}

/**
 * Read a combined workspace directory, tolerating the pre-UUID manifest shape.
 * @param dir - absolute directory.
 * @returns the workspace, or null when the directory holds no valid manifest.
 */
export async function readCombinedWorkspace(dir: string): Promise<CombinedWorkspace | null> {
  let raw: string
  try {
    raw = await readFile(join(dir, MANIFEST_FILE), 'utf8')
  } catch {
    return null
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null) return null
  const record = parsed as Record<string, unknown>
  if (record['kind'] !== 'dsh-multi-workspace') return null
  const links = parseLinks(record['links'])
  if (links === null || links.length === 0) return null
  const title = typeof record['title'] === 'string' && record['title'] !== '' ? record['title'] : ''
  if (title === '') return null
  const id = typeof record['id'] === 'string' && record['id'] !== '' ? record['id'] : basename(resolve(dir))
  const titleAuto =
    typeof record['titleAuto'] === 'boolean'
      ? record['titleAuto']
      : isAutoTitle(title, links.map(link => link.target))
  const createdAt = typeof record['createdAt'] === 'string' ? record['createdAt'] : ''
  return {
    dir: resolve(dir),
    id,
    title,
    titleAuto,
    createdAt,
    links,
  }
}

/**
 * Take a combined workspace directory apart without touching anything it did
 * not create: the member links named by the manifest, the manifest itself, and
 * any manifest temporary file this build may have left behind are unlinked,
 * then the directory is removed only once it is empty.
 *
 * A file somebody dropped into the directory, or a member entry that is no
 * longer a symlink, is left in place — the directory then stays and is adopted
 * again when the same folders are picked.
 *
 * @param dir - absolute workspace directory.
 * @returns true when the directory was removed, false when foreign content kept it.
 */
export async function dissolveWorkspaceDirectory(dir: string): Promise<boolean> {
  // Read, unlink, and rmdir under one lock: an add landing between a read made
  // outside it and the unlinking would leave a live link behind a deleted
  // manifest — a directory nobody could adopt or clean up again.
  return await withWorkspaceLock(dir, async () => {
    const workspace = await readCombinedWorkspace(dir)
    if (workspace === null) return false
    for (const link of workspace.links) {
      const entryPath = join(dir, link.name)
      const info = await lstat(entryPath).catch(() => null)
      if (info !== null && info.isSymbolicLink()) await unlink(entryPath).catch(() => undefined)
    }
    let names: string[] = []
    try {
      names = await readdir(dir)
    } catch {
      return false
    }
    for (const name of names) {
      if (!isManifestArtifact(name)) continue
      const entryPath = join(dir, name)
      const info = await lstat(entryPath).catch(() => null)
      if (info !== null && info.isFile()) await unlink(entryPath).catch(() => undefined)
    }
    try {
      await rmdir(dir)
      return true
    } catch {
      // Anything left is not ours: keep it, and keep the directory with it.
      return false
    }
  })
}

/**
 * Whether a directory entry name is a manifest or one of its temporary files.
 * @param name - entry name inside a combined workspace directory.
 * @returns true for `MANIFEST_FILE` and `MANIFEST_FILE.<pid>.<n>.tmp`.
 */
function isManifestArtifact(name: string): boolean {
  if (name === MANIFEST_FILE) return true
  return name.startsWith(`${MANIFEST_FILE}.`) && name.endsWith('.tmp')
}

/**
 * Delete a directory this call has just created, and everything below it.
 * Only safe for a directory whose contents are entirely ours.
 * @param dir - freshly created workspace directory.
 */
async function discardCreatedDirectory(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true })
}

/**
 * Recompute the durable title after a membership change.
 * @param workspace - workspace before the change.
 * @param links - members after the change.
 * @param options - sibling titles and the workspace root.
 * @returns the title and whether it is automatic.
 */
async function nextTitle(
  workspace: CombinedWorkspace,
  links: readonly WorkspaceLink[],
  options: EditOptions,
): Promise<{ title: string; titleAuto: boolean }> {
  if (!workspace.titleAuto) return { title: workspace.title, titleAuto: false }
  const desired = deriveTitleFromPaths(links.map(link => link.target))
  const taken = (options.takenTitles ?? []).filter(title => title !== workspace.title)
  return { title: uniqueTitle(desired, taken), titleAuto: true }
}

/**
 * Persist the member list of an edited workspace, leaving the recorded title
 * alone. The caller publishes the title afterwards and then calls
 * {@link syncWorkspaceTitle}: a title the registry never accepted must not sit
 * in the manifest, where a later sync would read it as a manual choice.
 * @param workspace - workspace before the change.
 * @param links - members after the change.
 * @param options - sibling titles and the workspace root.
 * @returns the workspace projection and the title the edit implies.
 */
async function commitMembers(
  workspace: CombinedWorkspace,
  links: readonly WorkspaceLink[],
  options: EditOptions,
): Promise<Omit<EditedWorkspace, 'changed'>> {
  const next = await nextTitle(workspace, links, options)
  const manifest: WorkspaceManifest = {
    version: 2,
    kind: 'dsh-multi-workspace',
    id: workspace.id,
    createdAt: workspace.createdAt === '' ? new Date().toISOString() : workspace.createdAt,
    title: workspace.title,
    titleAuto: workspace.titleAuto,
    links: links.map(link => ({ name: link.name, target: link.target })),
  }
  await writeManifest(workspace.dir, manifest)
  return {
    workspace: {
      dir: workspace.dir,
      id: workspace.id,
      title: workspace.title,
      titleAuto: workspace.titleAuto,
      createdAt: workspace.createdAt,
      links: [...links],
    },
    title: next.title,
    titleAuto: next.titleAuto,
  }
}

/**
 * Read and validate the manifest of an editable directory.
 * @param dir - directory named by the caller.
 * @param rootDir - configured workspace root.
 * @returns the workspace projection.
 * @throws {SelectionError} `not-combined` when the directory is foreign or holds no manifest.
 */
async function requireCombinedWorkspace(dir: string, rootDir: string): Promise<CombinedWorkspace> {
  const absolute = resolve(dir)
  const root = await canonicalRoot(rootDir)
  const real = await realpath(absolute).catch(() => absolute)
  if (!isInsideRoot(real, root)) {
    throw new SelectionError(
      'not-combined',
      `"${absolute}" is not inside the combined-workspace root "${root}".`,
    )
  }
  const workspace = await readCombinedWorkspace(real)
  if (workspace === null) {
    throw new SelectionError('not-combined', `"${absolute}" is not a combined workspace.`)
  }
  return workspace
}

/**
 * Find a directory under the root holding exactly these members. A registered
 * directory is reused too: picking the same folders again resolves onto the
 * existing workspace instead of doubling it under a new identity.
 * @param rootDir - existing workspace root.
 * @param sources - canonical directories to match.
 * @returns the reusable directory, or undefined.
 */
async function findReusableDirectory(
  rootDir: string,
  sources: readonly string[],
): Promise<string | undefined> {
  let names: string[]
  try {
    names = await readdir(rootDir)
  } catch {
    return undefined
  }
  const wanted = sources.map(source => pathKey(source)).sort()
  for (const name of names.sort()) {
    const candidate = join(rootDir, name)
    const workspace = await readCombinedWorkspace(candidate)
    if (workspace === null) continue
    const members = workspace.links.map(link => pathKey(link.target)).sort()
    if (members.length !== wanted.length) continue
    if (members.some((member, index) => member !== wanted[index])) continue
    return candidate
  }
  return undefined
}

/**
 * Take over an existing directory: repair missing links, adopt the plan's
 * title when the manifest has none, and rewrite the manifest.
 * @param dir - reusable directory.
 * @param plan - plan describing the same member set.
 * @returns the adopted workspace.
 */
async function adoptDirectory(dir: string, plan: SelectionPlan): Promise<CombinedWorkspace> {
  const existing = await readCombinedWorkspace(dir)
  const links = existing?.links ?? plan.links
  for (const link of links) {
    try {
      await lstat(join(dir, link.name))
    } catch {
      await linkDirectory(link.target, join(dir, link.name))
    }
  }
  const title = existing?.title ?? plan.title
  const titleAuto = existing?.titleAuto ?? plan.titleAuto
  const manifest: WorkspaceManifest = {
    version: 2,
    kind: 'dsh-multi-workspace',
    id: existing?.id ?? basename(dir),
    createdAt: existing?.createdAt !== undefined && existing.createdAt !== ''
      ? existing.createdAt
      : new Date().toISOString(),
    title,
    titleAuto,
    links,
  }
  await writeManifest(dir, manifest)
  return { dir: resolve(dir), id: manifest.id, title, titleAuto, createdAt: manifest.createdAt, links }
}

/**
 * Create the UUID-named directory, add every symlink, and write the manifest.
 * Removes the directory again if any of those steps fail.
 * @param rootDir - existing workspace root.
 * @param plan - validated plan.
 * @returns the absolute path of the new directory.
 */
async function createWorkspaceDirectory(rootDir: string, plan: SelectionPlan): Promise<string> {
  const dir = join(rootDir, uuidv7())
  try {
    await mkdir(dir)
    for (const link of plan.links) {
      await linkDirectory(link.target, join(dir, link.name))
    }
    const manifest: WorkspaceManifest = {
      version: 2,
      kind: 'dsh-multi-workspace',
      id: basename(dir),
      createdAt: new Date().toISOString(),
      title: plan.title,
      titleAuto: plan.titleAuto,
      links: plan.links.map(link => ({ name: link.name, target: link.target })),
    }
    await writeManifest(dir, manifest)
    return dir
  } catch (cause) {
    try {
      await discardCreatedDirectory(dir)
    } catch {
      // Best effort: the original failure is the one worth reporting.
    }
    throw new SelectionError(
      'materialize-failed',
      `Could not materialize the combined workspace in "${rootDir}": ${messageOf(cause)}`,
      { cause },
    )
  }
}

/**
 * Write the manifest through a temporary file so a crash cannot leave a
 * half-written record.
 * @param dir - combined workspace directory.
 * @param manifest - complete manifest.
 */
async function writeManifest(dir: string, manifest: WorkspaceManifest): Promise<void> {
  const target = join(dir, MANIFEST_FILE)
  const body = `${JSON.stringify(manifest, null, 2)}\n`
  let lastError: unknown
  for (let attempt = 0; attempt < MAX_MANIFEST_ATTEMPTS; attempt += 1) {
    const temporary = join(dir, `${MANIFEST_FILE}.${process.pid}.${attempt}.tmp`)
    try {
      await writeFile(temporary, body, 'utf8')
      await rename(temporary, target)
      return
    } catch (cause) {
      lastError = cause
      await unlink(temporary).catch(() => undefined)
      // Windows refuses to replace a file another process (an indexer, an
      // antivirus scan, a concurrent reader) holds open; that clears quickly.
      if (isTransientReplaceError(cause) && attempt + 1 < MAX_MANIFEST_ATTEMPTS) {
        await new Promise(settle => setTimeout(settle, 50 * (attempt + 1)))
      }
    }
  }
  throw new SelectionError(
    'materialize-failed',
    `Could not write the workspace manifest in "${dir}": ${messageOf(lastError)}`,
    { cause: lastError },
  )
}

/**
 * Whether a failed manifest replacement is worth retrying after a short pause.
 * @param error - rejection of the write or rename.
 * @returns true for the sharing violations Windows reports while a file is open.
 */
function isTransientReplaceError(error: unknown): boolean {
  return isErrorCode(error, 'EPERM') || isErrorCode(error, 'EACCES') || isErrorCode(error, 'EBUSY')
}

/**
 * Parse the `links` array of a manifest.
 * @param value - unknown manifest field.
 * @returns the links, or null when malformed.
 */
function parseLinks(value: unknown): WorkspaceLink[] | null {
  if (!Array.isArray(value)) return null
  const links: WorkspaceLink[] = []
  for (const entry of value) {
    if (typeof entry !== 'object' || entry === null) return null
    const name = (entry as { name?: unknown }).name
    const target = (entry as { target?: unknown }).target
    // A name is one entry of the workspace directory: a separator, `.`, or
    // `..` would let a corrupt manifest steer unlink/rmdir outside it.
    if (typeof name !== 'string' || !isPlainEntryName(name)) return null
    if (typeof target !== 'string' || target === '') return null
    links.push({ name, target })
  }
  return links
}

/**
 * Whether a manifest link name addresses exactly one entry of its directory.
 * @param name - recorded entry name.
 * @returns false for empty names, `.`, `..`, separators, and control characters.
 */
function isPlainEntryName(name: string): boolean {
  if (name === '' || name === '.' || name === '..') return false
  // eslint-disable-next-line no-control-regex
  return !/[\\/\u0000-\u001f]/.test(name)
}

/**
 * Unlink the links at the given names, ignoring entries that are already gone.
 * @param dir - combined workspace directory.
 * @param links - links to drop.
 */
async function unlinkQuietly(dir: string, links: readonly WorkspaceLink[]): Promise<void> {
  for (const link of links) {
    await unlink(join(dir, link.name)).catch(() => undefined)
  }
}

/**
 * Recreate symlinks that a failed removal already unlinked.
 * @param dir - combined workspace directory.
 * @param links - links to restore.
 */
async function restoreLinks(dir: string, links: readonly WorkspaceLink[]): Promise<void> {
  for (const link of links) {
    await linkDirectory(link.target, join(dir, link.name)).catch(() => undefined)
  }
}

/**
 * Canonical absolute form of the workspace root. When the root does not exist
 * yet (or cannot be resolved) its normalized absolute path is used instead.
 * @param rootDir - configured workspace root.
 * @returns real path when possible, otherwise an absolute path.
 */
async function canonicalRoot(rootDir: string): Promise<string> {
  const absolute = resolve(rootDir)
  try {
    return await realpath(absolute)
  } catch {
    return absolute
  }
}

/**
 * True when `candidate` is `root` itself or a descendant of it (case-folded on
 * Windows, where paths are case-insensitive).
 * @param candidate - canonical candidate path.
 * @param root - canonical root path.
 */
function isInsideRoot(candidate: string, root: string): boolean {
  return isSameOrInside(candidate, root)
}

/**
 * Human-readable message for an unknown rejection value.
 * @param error - rejection value.
 */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Bring a manifest title back in step with the durable Workspace title after a
 * rename made elsewhere (the shipped Rename dialog writes the registry only).
 *
 * Only a genuinely different title counts as a rename: when the Registry still
 * carries the title the manifest already holds, its recorded automatic/manual
 * flag is kept as it is. Re-deriving the flag there would judge the title
 * against the folder list it was *not* built from — an edit whose publication
 * failed would be read as an operator's manual choice and stop updating.
 *
 * @param dir - combined workspace directory.
 * @param title - durable Workspace title.
 * @param titleAuto - provenance to record, used when the title really changes.
 * @returns true when the manifest changed.
 */
export async function syncWorkspaceTitle(
  dir: string,
  title: string,
  titleAuto?: boolean,
): Promise<boolean> {
  return await withWorkspaceLock(dir, async () => {
    const workspace = await readCombinedWorkspace(dir)
    if (workspace === null) return false
    if (workspace.title === title) return false
    const nextAuto = titleAuto ?? isAutoTitle(title, workspace.links.map(link => link.target))
    await writeManifest(dir, {
      version: 2,
      kind: 'dsh-multi-workspace',
      id: workspace.id,
      createdAt: workspace.createdAt === '' ? new Date().toISOString() : workspace.createdAt,
      title,
      titleAuto: nextAuto,
      links: workspace.links,
    })
    return true
  })
}

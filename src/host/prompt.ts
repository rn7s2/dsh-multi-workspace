/**
 * Per-session guidance for combined workspaces.
 *
 * A combined workspace is a real directory whose entries are symlinks to
 * independent project folders. Several built-in tools assume "the session cwd
 * is one Git repository" and behave differently at that root, so the Host adds
 * one concise context contribution that explains the correct usage. The text is
 * registered through `ctx.systemPrompt.context()` with a provider, so it only
 * materializes for sessions whose effective directory is inside the plugin's
 * workspace root; normal single-directory workspaces see nothing.
 *
 * @module dsh-multi-workspace/host/prompt
 */
import { readFileSync, realpathSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { MANIFEST_FILE } from '../shared/rpc.js'
import { isSameOrInside, samePath } from './platform.js'

/** Unique name of the context contribution. */
export const GUIDANCE_CONTEXT_NAME = 'multi-workspace:tooling'

/** The Session surface the provider reads. */
export interface PromptSessionLike {
  readonly header?: { readonly cwd?: string }
}

/** The per-assembly context handed to the provider (the Agent rides on it at runtime). */
export interface PromptAssembleContextLike {
  readonly agent?: { readonly session?: PromptSessionLike }
}

/** Registry contract of `ctx.systemPrompt.context()`. */
export interface SystemPromptLike {
  context(definition: {
    name: string
    order: number
    required?: boolean
    text: (context: PromptAssembleContextLike) => string
  }): () => void
  getContextOrder?(name: string): number
}

/** The minimal Host context surface this module uses. */
export interface PromptHostContextLike {
  inject(dependencies: string[], callback: (scope: { systemPrompt: SystemPromptLike }) => void): void
}

/** One member link recorded in a combined workspace manifest. */
export interface WorkspaceMember {
  readonly name: string
  readonly target: string
}

/** Options of {@link registerCombinedWorkspaceGuidance}. */
export interface GuidanceOptions {
  /** Absolute directory that holds the combined workspaces. */
  rootDir: string
  /** Resolve the Session's effective directory (falls back to the header cwd). */
  resolveCwd: (session: PromptSessionLike | undefined) => string | undefined
}

/**
 * Every spelling a workspace root can appear as: the configured absolute path
 * and its real path (the dsh home itself may be symlinked).
 * @param rootDir - configured combined-workspace root.
 * @returns unique absolute variants.
 */
export function workspaceRootVariants(rootDir: string): string[] {
  const variants = new Set<string>([resolve(rootDir)])
  try {
    variants.add(resolve(realpathSync(rootDir)))
  } catch {
    // A missing root keeps the resolved variant; realpath is only an extra match.
  }
  return [...variants]
}

/**
 * Whether one directory is the workspace root itself or below it.
 * @param candidate - absolute directory to test.
 * @param roots - absolute root variants.
 * @returns true for the root and its descendants.
 */
export function isInsideRoot(candidate: string, roots: readonly string[]): boolean {
  const normalized = resolve(candidate)
  if (matchesRoot(normalized, roots)) return true
  try {
    // The Session may address the workspace through a symlinked dsh home; the
    // real path decides when both spellings exist.
    return matchesRoot(resolve(realpathSync(normalized)), roots)
  } catch {
    return false
  }
}

function matchesRoot(normalized: string, roots: readonly string[]): boolean {
  return matchingRoot(normalized, roots) !== undefined
}

/**
 * The root variant a normalized directory sits in.
 * @param normalized - absolute directory.
 * @param roots - absolute root variants.
 * @returns the matching root, or undefined.
 */
function matchingRoot(normalized: string, roots: readonly string[]): string | undefined {
  // Paths are case-insensitive on Windows, and a root may arrive unresolved.
  return roots.map(root => resolve(root)).find(root => isSameOrInside(normalized, root))
}

/** Where a Session directory sits inside the combined-workspace root. */
export interface CombinedLocation {
  /** The combined workspace directory (`<root>/<id>`), or the root itself. */
  workspacePath: string
  /** Entry name of the member the directory is inside, when it is below one. */
  member?: string
}

/**
 * Locate a Session directory inside the combined-workspace root. The runtime
 * does not resolve links on `cd`, so a Session that followed the guidance into
 * a member reports `<root>/<id>/<member>/...`; the workspace is still `<root>/<id>`.
 * @param cwd - effective Session directory.
 * @param roots - absolute root variants.
 * @returns the workspace directory and member, or undefined outside the root.
 */
export function locateCombined(cwd: string, roots: readonly string[]): CombinedLocation | undefined {
  let normalized = resolve(cwd)
  let root = matchingRoot(normalized, roots)
  if (root === undefined) {
    try {
      normalized = resolve(realpathSync(normalized))
    } catch {
      return undefined
    }
    root = matchingRoot(normalized, roots)
    if (root === undefined) return undefined
  }
  const rest = relative(root, normalized)
  if (rest === '') return { workspacePath: normalized }
  const [id, member] = rest.split(/[\\/]+/)
  const workspacePath = join(root, id as string)
  return member === undefined || member === '' ? { workspacePath } : { workspacePath, member }
}

/**
 * Whether an effective Session directory belongs to a combined workspace.
 * @param cwd - effective Session directory, when known.
 * @param rootDir - combined-workspace root.
 * @returns true when the Session runs inside the plugin's workspace root.
 */
export function isCombinedWorkspacePath(cwd: string | undefined, rootDir: string): boolean {
  if (cwd === undefined || cwd.trim() === '') return false
  return isInsideRoot(cwd, workspaceRootVariants(rootDir))
}

/**
 * Read the member links of one combined workspace from its hidden manifest.
 * @param workspacePath - combined workspace directory.
 * @returns recorded members, or an empty list when the manifest is missing/invalid.
 */
export function readWorkspaceMembers(workspacePath: string): WorkspaceMember[] {
  try {
    const raw = readFileSync(join(workspacePath, MANIFEST_FILE), 'utf8')
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null) return []
    const links = (parsed as { links?: unknown }).links
    if (!Array.isArray(links)) return []
    const members: WorkspaceMember[] = []
    for (const link of links) {
      if (typeof link !== 'object' || link === null) continue
      const name = (link as { name?: unknown }).name
      const target = (link as { target?: unknown }).target
      if (typeof name === 'string' && typeof target === 'string' && name !== '' && target !== '') {
        members.push({ name, target })
      }
    }
    return members
  } catch {
    return []
  }
}

/**
 * Build the model-facing guidance for one combined workspace.
 * @param workspacePath - effective Session directory (the combined workspace).
 * @param members - recorded member links, if available.
 * @param position - the Session's own directory when it has moved below the
 *   workspace root, and the member it is inside.
 * @returns one concise context block explaining the tool differences.
 */
export function buildCombinedWorkspaceGuidance(
  workspacePath: string,
  members: readonly WorkspaceMember[] = [],
  position: { cwd?: string; member?: string } = {},
  platform: NodeJS.Platform = process.platform,
): string {
  // Windows members are directory junctions (symlinks only for network folders).
  const linkNoun = platform === 'win32' ? 'junctions (directory links)' : 'symlinks'
  const memberLines =
    members.length === 0
      ? ''
      : `\nMembers:\n${members.map(member => `- ${member.name} -> ${member.target}`).join('\n')}\n`
  // Only a recorded member is named: any other folder below the root (a stray
  // directory, the worktree pool) is not one of the linked projects.
  const member =
    position.member === undefined
      ? undefined
      : members.find(candidate => samePath(candidate.name, position.member as string, platform))
  const elsewhere = position.cwd !== undefined && !samePath(position.cwd, workspacePath, platform)
  const header =
    member !== undefined
      ? `This Session is working inside member \`${member.name}\` (${member.target}) of a combined workspace created by dsh-multi-workspace:
${workspacePath}
Current directory: ${position.cwd ?? workspacePath}
Inside a member, Git, worktrees, grep and glob behave as in any project; the notes below apply at the combined root.`
      : elsewhere
        ? `This Session is working below a combined workspace created by dsh-multi-workspace:
${workspacePath}
Current directory: ${position.cwd}`
        : `This Session's directory is a combined workspace created by dsh-multi-workspace:
${workspacePath}`
  return `${header}
The combined root is a directory of ${linkNoun} to independent project folders, not a Git repository.
${memberLines}
- Worktrees: this root is not a Git repository, so \`enter_worktree\` and \`exit_worktree\` cannot be used from a Session rooted here. Create one explicitly for a member with \`git -C <member> worktree add <member>/.agents/worktrees/<name> -b <branch>\` and work in it through explicit paths or \`git -C\`. Use the worktree tools from a separate Session whose workspace is that member repository. Never create sibling worktree directories.
- grep/glob: a search started here skips the linked members; search a member path explicitly (\`<member>/...\`) or use the shell tool with \`rg --follow\`.
- read/edit/write/shell: these tools follow the links; use member-relative or absolute paths. A command that must start in a member can use the shell tool's \`workdir\` argument (\`<member>\`) or \`git -C <member> ...\`.
- Sandbox: under workspace-write, linked member folders may sit outside the Session workspace root, so writes there can be denied. If a needed write is denied, say once that switching the Session to Full access allows it; continue with permitted work — do not block the task and do not retry in a loop. Per-call escalation is only for a specific operation the user asks for.
- Git: use \`git -C <member> ...\`.
`
}

/**
 * Register the combined-workspace guidance as one runtime context contribution.
 * The provider returns an empty string outside the plugin's workspace root, so
 * ordinary workspaces are untouched.
 * @param ctx - Host plugin context (must expose the Cordis `inject` mixin).
 * @param options - workspace root and effective-directory resolver.
 */
export function registerCombinedWorkspaceGuidance(ctx: PromptHostContextLike, options: GuidanceOptions): void {
  const roots = workspaceRootVariants(options.rootDir)
  ctx.inject(['systemPrompt'], scope => {
    const fallbackOrder = 115
    const order =
      typeof scope.systemPrompt.getContextOrder === 'function'
        ? scope.systemPrompt.getContextOrder('SANDBOX_POLICY') + 5
        : fallbackOrder
    scope.systemPrompt.context({
      name: GUIDANCE_CONTEXT_NAME,
      order,
      required: true,
      text: assemble => {
        const cwd = options.resolveCwd(assemble.agent?.session)
        if (cwd === undefined || cwd.trim() === '') return ''
        const location = locateCombined(cwd, roots)
        if (location === undefined) return ''
        const members = readWorkspaceMembers(location.workspacePath)
        return buildCombinedWorkspaceGuidance(location.workspacePath, members, {
          cwd: resolve(cwd),
          ...(location.member === undefined ? {} : { member: location.member }),
        })
      },
    })
  })
}

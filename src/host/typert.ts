/**
 * Host Typert manifest: `dsh-typert-loader` imports this module's `TYPERT`
 * export for every Loader entry whose package publishes `./typert`.
 *
 * @module dsh-multi-workspace/host/typert
 */
import { z } from 'zod'
import { createTypertRemoteInfo } from '../shared/remote-info.js'
import { buildRemoteSpec } from '../shared/remote-spec.js'
import {
  ADD_METHOD,
  CREATE_METHOD,
  INSPECT_METHOD,
  LIST_METHOD,
  NAMESPACE,
  PACKAGE_NAME,
  REMOVE_METHOD,
} from '../shared/rpc.js'

const $remote = createTypertRemoteInfo(buildRemoteSpec(), z)

const serviceDescription =
  'Creates one combined workspace: a real directory under the dsh home whose entries are links (symlinks, or junctions on Windows) to the selected folders. The picker is a native macOS or Windows panel when the host has a local display, and an in-app browser elsewhere.'
const createDescription =
  'Materialize a real directory under ~/.dsh/multi-workspaces, symlink each selected folder into it, and register the durable Workspace with the derived title.'
const createJsDoc = `/**\n * Materialize a real directory under ~/.dsh/multi-workspaces, symlink each\n * selected folder into it, and register the durable Workspace with the derived\n * "A, B and C" title.\n * @param request - the folder paths and an optional title override.\n * @returns the created workspace directory, its links, and its durable registration.\n */`
const pickDescription =
  'Open the native macOS or Windows folder panel with multiple selection enabled and return the picked absolute folder paths, or null when cancelled. Hosts without a local desktop refuse so the Client can open the in-app browser.'
const pickJsDoc = `/**\n * Open the native macOS or Windows folder panel with multiple selection enabled.\n * @param message - prompt shown inside the panel.\n * @returns the picked absolute folder paths, or null when cancelled.\n */`
const listDescription =
  'List one directory level for the in-app browser: absolute child directories only, name-sorted, with hidden flags and ancestry.'
const listJsDoc = `/**\n * List one directory level for the in-app browser.\n * @param path - absolute directory; null lists the host home directory.\n * @returns the bounded level and its ancestry.\n */`
const inspectDescription =
  'Describe one combined workspace: durable title, whether the title is still derived from the folders, and the symlinked members in order. Returns null when the directory holds no manifest.'
const inspectJsDoc = `/**\n * Describe one combined workspace.\n * @param request - the directory to describe.\n * @returns the workspace, or null when the directory is not a combined workspace.\n */`
const addDescription =
  'Append folders to an existing combined workspace, symlink them in, rewrite the manifest, and recompute an automatic title.'
const addJsDoc = `/**\n * Append folders to a combined workspace.\n * @param request - the workspace directory and the folders to link in.\n * @returns the updated workspace.\n */`
const removeDescription =
  'Remove folders from a combined workspace, dropping their links and manifest entries but never their directories, and refusing to leave fewer than two members.'
const removeJsDoc = `/**\n * Remove folders from a combined workspace.\n * @param request - the workspace directory and the member names to drop.\n * @returns the updated workspace.\n */`

/**
 * The generated-artifact-shaped manifest consumed by `@deepseek-ai/dsh-typert-loader`.
 */
export const TYPERT = {
  package: PACKAGE_NAME,
  face: 'host' as const,
  schemas: [] as unknown[],
  get invocations() {
    return $remote.descriptors
  },
  model: {
    services: [
      {
        description: serviceDescription,
        summary: serviceDescription,
        tags: [] as unknown[],
        jsDoc: `/** ${serviceDescription} */`,
        key: NAMESPACE,
        exportName: 'default',
        members: [
          {
            kind: 'method',
            name: LIST_METHOD,
            signature: 'async list(path: string | null): Promise<DirectoryListing>',
            summary: listDescription,
            jsDoc: listJsDoc,
          },
          {
            kind: 'method',
            name: 'pick',
            signature: 'async pick(message: string): Promise<string[] | null>',
            summary: pickDescription,
            jsDoc: pickJsDoc,
          },
          {
            kind: 'method',
            name: CREATE_METHOD,
            signature: 'async create(request: WorkspaceCreateRequest): Promise<WorkspaceCreateResult>',
            summary: createDescription,
            jsDoc: createJsDoc,
          },
          {
            kind: 'method',
            name: INSPECT_METHOD,
            signature: 'async inspect(request: WorkspaceInspectRequest): Promise<WorkspaceInfo | null>',
            summary: inspectDescription,
            jsDoc: inspectJsDoc,
          },
          {
            kind: 'method',
            name: ADD_METHOD,
            signature: 'async addFolders(request: WorkspaceAddRequest): Promise<WorkspaceUpdateResult>',
            summary: addDescription,
            jsDoc: addJsDoc,
          },
          {
            kind: 'method',
            name: REMOVE_METHOD,
            signature: 'async removeFolders(request: WorkspaceRemoveRequest): Promise<WorkspaceUpdateResult>',
            summary: removeDescription,
            jsDoc: removeJsDoc,
          },
        ],
        types: [] as unknown[],
      },
    ],
    events: [] as unknown[],
    objects: [] as unknown[],
  },
}

export default TYPERT

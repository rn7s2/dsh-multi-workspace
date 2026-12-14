import { describe, expect, it, vi } from 'vitest'
import { apply } from '../src/client/index.js'

describe('multi-workspace client entry', () => {
  it('occupies every directory-flow hole, including the reusable picker hole', async () => {
    const names: string[] = []
    const context = {
      remote: { $mount: async () => async () => undefined },
      locale: {
        register: () => () => undefined,
        bind: () => (key: string) => key,
      },
      slots: {
        inject: (_name: string, callback: () => unknown) => {
          callback()
          return () => undefined
        },
        register: (options: { name: string }) => {
          names.push(options.name)
          return () => undefined
        },
      },
      effect: (callback: () => (() => void) | void) => callback() ?? (() => undefined),
      inject: (_deps: string[], callback: (scope: unknown) => unknown) => {
        callback({
          contextMenus: { register: vi.fn(() => () => undefined) },
        })
        return { dispose: () => undefined }
      },
    }

    const dispose = await apply(context)
    expect(names.filter(name => name.includes('directoryFlow'))).toEqual([
      'conversation.hero.workspace.directoryFlow',
      'sidebar.workspaces.directoryFlow',
      'workspace.picker.directoryFlow',
    ])
    await dispose()
  })
})

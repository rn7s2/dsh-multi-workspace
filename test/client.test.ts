import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { apply } from '../src/client/index.js'

describe('multi-workspace client entry', () => {
  it('shadows every directory-flow hole, including the reusable picker hole', async () => {
    const registrations: { name: string; priority: number | undefined }[] = []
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
        register: (options: { name: string; priority?: number }) => {
          registrations.push({ name: options.name, priority: options.priority })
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
    expect(registrations.filter(item => item.name.includes('directoryFlow'))).toEqual([
      { name: 'conversation.hero.workspace.directoryFlow', priority: -1 },
      { name: 'sidebar.workspaces.directoryFlow', priority: -1 },
      { name: 'workspace.picker.directoryFlow', priority: -1 },
    ])
    await dispose()
  })

  it('leaves the shipped directory picker and its Host service installed', () => {
    const patch = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
    expect(patch).not.toMatch(/^\s*-\s*id:\s*directory-picker\s*$/m)
    expect(patch).not.toContain('@deepseek-ai/dsh-host-directory-picker-native')
    expect(patch).toContain("name: 'dsh-multi-workspace'")
  })
})

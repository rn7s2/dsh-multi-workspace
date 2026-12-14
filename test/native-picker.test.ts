import { describe, expect, it, vi } from 'vitest'
import {
  nativePanelBlocker,
  parsePickerOutput,
  pickNativeDirectories,
  windowsDialogScript,
} from '../src/host/native-picker.js'

describe('parsePickerOutput', () => {
  it('returns null for empty output (operator cancelled)', () => {
    expect(parsePickerOutput('')).toBeNull()
    expect(parsePickerOutput('\n')).toBeNull()
    expect(parsePickerOutput('  \r\n')).toBeNull()
  })

  it('parses a JSON array of absolute paths', () => {
    expect(parsePickerOutput('["/tmp/a","/tmp/b"]')).toEqual(['/tmp/a', '/tmp/b'])
    expect(parsePickerOutput('["/tmp/a","/tmp/b"]\n')).toEqual(['/tmp/a', '/tmp/b'])
  })

  it('accepts an explicitly empty selection array', () => {
    expect(parsePickerOutput('[]')).toEqual([])
  })

  it('rejects invalid JSON, non-arrays and non-string entries', () => {
    expect(() => parsePickerOutput('not-json')).toThrow(/invalid output/)
    expect(() => parsePickerOutput('{"a":1}')).toThrow(/non-array/)
    expect(() => parsePickerOutput('["/a", 2]')).toThrow(/non-string/)
    expect(() => parsePickerOutput('[""]')).toThrow(/non-string/)
  })
})

describe('pickNativeDirectories', () => {
  it('rejects platforms without a native panel and never spawns', async () => {
    const run = vi.fn()
    await expect(pickNativeDirectories('pick', { platform: 'linux', run })).rejects.toThrow(
      /only supported on macOS and Windows/,
    )
    expect(run).not.toHaveBeenCalled()
  })

  it('runs Windows PowerShell with a multi-select folder dialog and parses the selection', async () => {
    const run = vi.fn(async () => ({ stdout: '["C:\\\\code\\\\one","D:\\\\caf\\u00e9"]', stderr: '' }))
    const paths = await pickNativeDirectories('Choose "folders" $(whoami)', { platform: 'win32', run })
    expect(paths).toEqual(['C:\\code\\one', 'D:\\caf\u00e9'])
    const [command, args] = run.mock.calls[0] as unknown as [string, string[]]
    expect(command.toLowerCase()).toMatch(/system32\\windowspowershell\\v1\.0\\powershell\.exe$/)
    expect(args).toContain('-NoProfile')
    expect(args).toContain('-Sta')
    expect(args[args.length - 2]).toBe('-EncodedCommand')
    const script = Buffer.from(args[args.length - 1] as string, 'base64').toString('utf16le')
    expect(script).toContain('FOS_ALLOWMULTISELECT')
    expect(script).toContain('FOS_PICKFOLDERS')
    // The prompt never appears as source text: it travels base64-encoded.
    expect(script).not.toContain('whoami')
    expect(script).toContain(Buffer.from('Choose "folders" $(whoami)', 'utf8').toString('base64'))
  })

  it('returns null when the operator cancels the Windows dialog', async () => {
    const run = vi.fn(async () => ({ stdout: '', stderr: '' }))
    await expect(pickNativeDirectories('pick', { platform: 'win32', run })).resolves.toBeNull()
  })

  it('runs osascript with a multi-selection NSOpenPanel script and parses the selection', async () => {
    const run = vi.fn(async () => ({ stdout: '["/tmp/one","/tmp/two"]\n', stderr: '' }))
    const paths = await pickNativeDirectories('Choose folders', { platform: 'darwin', run })
    expect(paths).toEqual(['/tmp/one', '/tmp/two'])
    expect(run).toHaveBeenCalledTimes(1)
    const call = run.mock.calls[0]
    expect(call).toBeDefined()
    const [command, args] = call as unknown as [string, string[]]
    expect(command).toBe('osascript')
    expect(args[0]).toBe('-l')
    expect(args[1]).toBe('JavaScript')
    expect(args[2]).toBe('-e')
    expect(args[3]).toContain('allowsMultipleSelection = true')
    expect(args[3]).toContain('NSOpenPanel')
    expect(args[3]).toContain('canChooseDirectories = true')
    expect(args[4]).toBe('Choose folders')
  })

  it('returns null when the operator cancels the panel', async () => {
    const run = vi.fn(async () => ({ stdout: '', stderr: '' }))
    await expect(pickNativeDirectories('pick', { platform: 'darwin', run })).resolves.toBeNull()
  })

  it('propagates chooser launch failures', async () => {
    const run = vi.fn(async () => {
      throw new Error('osascript: command not found')
    })
    await expect(pickNativeDirectories('pick', { platform: 'darwin', run })).rejects.toThrow(
      /command not found/,
    )
  })
})

describe('windowsDialogScript', () => {
  it('enables per-monitor DPI awareness before creating any window', () => {
    const script = windowsDialogScript('Choose folders')
    const enable = script.indexOf('[DshMultiWorkspace.DpiAwareness]::Enable()')
    expect(enable).toBeGreaterThan(-1)
    expect(script.indexOf('Add-Type -AssemblyName System.Windows.Forms')).toBeGreaterThan(enable)
    expect(script.indexOf('New-Object System.Windows.Forms.Form')).toBeGreaterThan(enable)
    expect(script).toContain('SetProcessDpiAwarenessContext(new IntPtr(-4))')
    expect(script).toContain('SetProcessDpiAwareness(2)')
    expect(script).toContain('SetProcessDPIAware()')
  })
})

describe('nativePanelBlocker', () => {
  it('blocks every platform without a native panel', () => {
    expect(nativePanelBlocker({ platform: 'linux' })).toBe('platform')
    expect(nativePanelBlocker({ platform: 'freebsd' })).toBe('platform')
  })

  it('allows an interactive local Windows desktop', () => {
    expect(nativePanelBlocker({ platform: 'win32', env: { SESSIONNAME: 'Console' } })).toBeNull()
    expect(nativePanelBlocker({ platform: 'win32', env: { SESSIONNAME: 'RDP-Tcp#3' } })).toBeNull()
  })

  it('blocks Windows hosts without an interactive desktop, over SSH, or trusting remote authorities', () => {
    expect(nativePanelBlocker({ platform: 'win32', env: {} })).toBe('no-desktop')
    expect(
      nativePanelBlocker({ platform: 'win32', env: { SESSIONNAME: 'Console', SSH_CONNECTION: 'x' } }),
    ).toBe('ssh')
    expect(
      nativePanelBlocker({ platform: 'win32', env: { SESSIONNAME: 'Console' }, allowsRemoteAuthorities: true }),
    ).toBe('remote-authority')
  })

  it('allows a local macOS desktop without remote trust', () => {
    expect(
      nativePanelBlocker({ platform: 'darwin', env: {}, allowsRemoteAuthorities: false }),
    ).toBeNull()
  })

  it('blocks an SSH launch', () => {
    expect(nativePanelBlocker({ platform: 'darwin', env: { SSH_CONNECTION: 'remote' } })).toBe(
      'ssh',
    )
    expect(nativePanelBlocker({ platform: 'darwin', env: { SSH_TTY: '/dev/pts/1' } })).toBe('ssh')
  })

  it('blocks a Web deployment that trusts remote authorities', () => {
    expect(
      nativePanelBlocker({ platform: 'darwin', env: {}, allowsRemoteAuthorities: true }),
    ).toBe('remote-authority')
  })
})

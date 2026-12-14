/**
 * Native multi-folder pickers for macOS and Windows.
 *
 * On Windows the shell's `IFileOpenDialog` runs in folder-picking,
 * multiple-selection mode inside Windows PowerShell (see
 * {@link windowsDialogScript}).
 *
 * On macOS the panel is a scripted AppKit `NSOpenPanel` run by the system JXA host
 * (`osascript -l JavaScript`), with `allowsMultipleSelection` enabled. The
 * dialog is native OS chrome and runs modal on the host display; the picked
 * paths come back as one JSON array on stdout, and a cancel prints nothing.
 *
 * The script installs a standard Edit menu first: a native panel resolves
 * ⌘C/⌘V/⌘A/⌘X as main-menu key equivalents rather than as focused-field
 * behavior, so without that menu the panel's text fields (Go to Folder,
 * Search) cannot paste. The prompt arrives as argv, never as source.
 *
 * Other platforms reject with an actionable message; the Client then uses its
 * in-app browser.
 *
 * @module dsh-multi-workspace/host/native-picker
 */
import { spawn } from 'node:child_process'

/** The AppKit panel source executed by `osascript -l JavaScript`. */
const MAC_PANEL = `
ObjC.import('AppKit');
function run(argv) {
  var app = $.NSApplication.sharedApplication;
  app.setActivationPolicy($.NSApplicationActivationPolicyAccessory);
  var mainMenu = $.NSMenu.alloc.init;
  mainMenu.addItem($.NSMenuItem.alloc.init);
  var editMenu = $.NSMenu.alloc.initWithTitle('Edit');
  var editItem = $.NSMenuItem.alloc.init;
  editItem.submenu = editMenu;
  mainMenu.addItem(editItem);
  editMenu.addItemWithTitleActionKeyEquivalent('Undo', 'undo:', 'z');
  editMenu.addItemWithTitleActionKeyEquivalent('Redo', 'redo:', 'Z');
  editMenu.addItemWithTitleActionKeyEquivalent('Cut', 'cut:', 'x');
  editMenu.addItemWithTitleActionKeyEquivalent('Copy', 'copy:', 'c');
  editMenu.addItemWithTitleActionKeyEquivalent('Paste', 'paste:', 'v');
  editMenu.addItemWithTitleActionKeyEquivalent('Select All', 'selectAll:', 'a');
  app.mainMenu = mainMenu;
  app.activateIgnoringOtherApps(true);
  var panel = $.NSOpenPanel.openPanel;
  panel.canChooseFiles = false;
  panel.canChooseDirectories = true;
  panel.canCreateDirectories = true;
  panel.allowsMultipleSelection = true;
  panel.message = argv[0];
  if (panel.runModal !== $.NSModalResponseOK) return '';
  var urls = panel.URLs;
  var paths = [];
  for (var i = 0; i < urls.count; i++) paths.push(ObjC.unwrap(urls.objectAtIndex(i).path));
  return JSON.stringify(paths);
}`

/**
 * The Windows folder dialog: the shell's `IFileOpenDialog` (the same dialog
 * Explorer-based apps use) with folder picking and multiple selection enabled.
 * The result is printed as ASCII-only JSON (`\uXXXX` escapes), so the console
 * code page cannot mangle non-ASCII paths; a cancel prints nothing. The
 * PowerShell process opts into per-monitor DPI awareness before it creates any
 * window, with older-Windows fallbacks, so the dialog stays sharp on HiDPI
 * displays.
 */
const WINDOWS_DIALOG_CS = `
using System;
using System.Runtime.InteropServices;
using System.Text;

namespace DshMultiWorkspace {
  [ComImport, Guid("DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7")]
  internal class FileOpenDialogClass {}

  [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  internal interface IShellItem {
    void BindToHandler(IntPtr pbc, [MarshalAs(UnmanagedType.LPStruct)] Guid bhid, [MarshalAs(UnmanagedType.LPStruct)] Guid riid, out IntPtr ppv);
    void GetParent(out IShellItem ppsi);
    void GetDisplayName(uint sigdnName, out IntPtr ppszName);
    void GetAttributes(uint sfgaoMask, out uint psfgaoAttribs);
    void Compare(IShellItem psi, uint hint, out int piOrder);
  }

  [ComImport, Guid("B63EA76D-1F85-456F-A19C-48159EFA858B"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  internal interface IShellItemArray {
    void BindToHandler(IntPtr pbc, [MarshalAs(UnmanagedType.LPStruct)] Guid bhid, [MarshalAs(UnmanagedType.LPStruct)] Guid riid, out IntPtr ppvOut);
    void GetPropertyStore(int flags, [MarshalAs(UnmanagedType.LPStruct)] Guid riid, out IntPtr ppv);
    void GetPropertyDescriptionList(IntPtr keyType, [MarshalAs(UnmanagedType.LPStruct)] Guid riid, out IntPtr ppv);
    void GetAttributes(int attribFlags, uint sfgaoMask, out uint psfgaoAttribs);
    void GetCount(out uint pdwNumItems);
    void GetItemAt(uint dwIndex, out IShellItem ppsi);
    void EnumItems(out IntPtr ppenumShellItems);
  }

  [ComImport, Guid("D57C7288-D4AD-4768-BE02-9D969532D960"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  internal interface IFileOpenDialog {
    [PreserveSig] int Show(IntPtr parent);
    void SetFileTypes(uint cFileTypes, IntPtr rgFilterSpec);
    void SetFileTypeIndex(uint iFileType);
    void GetFileTypeIndex(out uint piFileType);
    void Advise(IntPtr pfde, out uint pdwCookie);
    void Unadvise(uint dwCookie);
    void SetOptions(uint fos);
    void GetOptions(out uint pfos);
    void SetDefaultFolder(IShellItem psi);
    void SetFolder(IShellItem psi);
    void GetFolder(out IShellItem ppsi);
    void GetCurrentSelection(out IShellItem ppsi);
    void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string pszName);
    void GetFileName(out IntPtr pszName);
    void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string pszTitle);
    void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string pszText);
    void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string pszLabel);
    void GetResult(out IShellItem ppsi);
    void AddPlace(IShellItem psi, int fdap);
    void SetDefaultExtension([MarshalAs(UnmanagedType.LPWStr)] string pszDefaultExtension);
    void Close(int hr);
    void SetClientGuid([MarshalAs(UnmanagedType.LPStruct)] Guid guid);
    void ClearClientData();
    void SetFilter(IntPtr pFilter);
    void GetResults(out IShellItemArray ppenum);
    void GetSelectedItems(out IShellItemArray ppsai);
  }

  public static class DpiAwareness {
    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool SetProcessDpiAwarenessContext(IntPtr value);

    [DllImport("shcore.dll")]
    private static extern int SetProcessDpiAwareness(int value);

    [DllImport("user32.dll")]
    private static extern bool SetProcessDPIAware();

    public static void Enable() {
      try {
        if (SetProcessDpiAwarenessContext(new IntPtr(-4))) return;
      } catch {
      }
      try {
        if (SetProcessDpiAwareness(2) == 0) return;
      } catch {
      }
      try {
        SetProcessDPIAware();
      } catch {
      }
    }
  }

  public static class FolderPicker {
    const uint FOS_NOCHANGEDIR = 0x8;
    const uint FOS_PICKFOLDERS = 0x20;
    const uint FOS_FORCEFILESYSTEM = 0x40;
    const uint FOS_ALLOWMULTISELECT = 0x200;
    const uint FOS_PATHMUSTEXIST = 0x800;
    const uint SIGDN_FILESYSPATH = 0x80058000;
    const int ERROR_CANCELLED = unchecked((int)0x800704C7);

    public static string Pick(IntPtr owner, string title) {
      IFileOpenDialog dialog = (IFileOpenDialog)new FileOpenDialogClass();
      try {
        uint options;
        dialog.GetOptions(out options);
        dialog.SetOptions(options | FOS_NOCHANGEDIR | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_ALLOWMULTISELECT | FOS_PATHMUSTEXIST);
        dialog.SetClientGuid(new Guid("6F3C4A52-2D7B-4E8A-9C61-5B0D7E2A9F14"));
        if (!String.IsNullOrEmpty(title)) dialog.SetTitle(title);
        int hr = dialog.Show(owner);
        if (hr == ERROR_CANCELLED) return "";
        if (hr != 0) Marshal.ThrowExceptionForHR(hr);
        IShellItemArray results;
        dialog.GetResults(out results);
        uint count;
        results.GetCount(out count);
        StringBuilder json = new StringBuilder("[");
        for (uint i = 0; i < count; i++) {
          IShellItem item;
          results.GetItemAt(i, out item);
          IntPtr raw;
          item.GetDisplayName(SIGDN_FILESYSPATH, out raw);
          string path;
          try { path = Marshal.PtrToStringUni(raw); } finally { Marshal.FreeCoTaskMem(raw); }
          if (i > 0) json.Append(',');
          Quote(json, path);
        }
        return json.Append(']').ToString();
      } finally {
        Marshal.ReleaseComObject(dialog);
      }
    }

    static void Quote(StringBuilder json, string value) {
      json.Append('"');
      foreach (char c in value) {
        if (c == '"' || c == '\\\\') { json.Append('\\\\').Append(c); }
        else if (c < 0x20 || c > 0x7E) { json.Append("\\\\u").Append(((int)c).ToString("x4")); }
        else { json.Append(c); }
      }
      json.Append('"');
    }
  }
}
`

/**
 * Build the PowerShell script that shows the Windows folder dialog.
 *
 * The prompt travels as base64 inside the script and the whole script as
 * `-EncodedCommand`, so no operator text is ever parsed by a shell. A hidden
 * topmost owner window keeps the dialog in front of the app that asked for it.
 *
 * @param message - prompt shown in the dialog's title bar.
 * @returns the script source.
 */
export function windowsDialogScript(message: string): string {
  const encodedMessage = Buffer.from(message, 'utf8').toString('base64')
  return [
    "$ErrorActionPreference = 'Stop'",
    "$ProgressPreference = 'SilentlyContinue'",
    'try {',
    `  Add-Type -TypeDefinition @'\n${WINDOWS_DIALOG_CS}\n'@`,
    '  [DshMultiWorkspace.DpiAwareness]::Enable()',
    '  Add-Type -AssemblyName System.Windows.Forms',
    `  $message = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${encodedMessage}'))`,
    '  $owner = New-Object System.Windows.Forms.Form',
    '  $owner.TopMost = $true',
    '  $owner.ShowInTaskbar = $false',
    "  $owner.FormBorderStyle = 'None'",
    "  $owner.StartPosition = 'CenterScreen'",
    '  $owner.Size = New-Object System.Drawing.Size(1, 1)',
    '  $owner.Opacity = 0',
    '  $owner.Show()',
    '  $owner.Activate()',
    '  try {',
    '    $selection = [DshMultiWorkspace.FolderPicker]::Pick($owner.Handle, $message)',
    '  } finally {',
    '    $owner.Close()',
    '    $owner.Dispose()',
    '  }',
    '  [Console]::Out.Write($selection)',
    '} catch {',
    '  [Console]::Error.Write($_.Exception.Message)',
    '  exit 1',
    '}',
  ].join('\n')
}

/**
 * Full path of Windows PowerShell 5.1, which every supported Windows x64
 * release ships; resolving it from `SystemRoot` keeps a PATH entry from
 * substituting another binary.
 * @param env - process environment.
 * @returns the absolute executable path.
 */
export function windowsPowerShellPath(env: NodeJS.ProcessEnv = process.env): string {
  const systemRoot = (env['SystemRoot'] ?? env['SYSTEMROOT'] ?? '').trim() || 'C:\\Windows'
  return `${systemRoot.replace(/[\\/]+$/, '')}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`
}

/**
 * Argv that runs one PowerShell script without a profile, a console window,
 * or execution-policy prompts.
 * @param script - PowerShell source.
 * @returns the arguments for `powershell.exe`.
 */
export function windowsPowerShellArgs(script: string): string[] {
  return [
    '-NoLogo',
    '-NoProfile',
    '-NonInteractive',
    '-Sta',
    '-ExecutionPolicy',
    'Bypass',
    '-EncodedCommand',
    Buffer.from(script, 'utf16le').toString('base64'),
  ]
}

/** One completed native command. */
export interface NativeCommandResult {
  readonly stdout: string
  readonly stderr: string
}

/** Injectable command runner (tests provide a deterministic fake). */
export type NativeCommandRunner = (
  command: string,
  args: readonly string[],
) => Promise<NativeCommandResult>

/** Picker dependencies, injectable for tests. */
export interface NativePickerOptions {
  /** Host platform; defaults to `process.platform`. */
  platform?: NodeJS.Platform
  /** Runner override; defaults to spawning the real command without a shell. */
  run?: NativeCommandRunner
  /** Test-only command name override (used by the dev E2E double); defaults to `osascript`. */
  command?: string
}

/** Facts that make a local OS folder panel unusable for this Client. */
export type NativePanelBlocker = 'platform' | 'ssh' | 'remote-authority' | 'no-desktop'

/** Platforms with a native multi-folder panel. */
const NATIVE_PLATFORMS: readonly NodeJS.Platform[] = ['darwin', 'win32']

/**
 * Decide whether this host can show an OS folder panel to the operator.
 *
 * The panel opens on the host's display, so it only makes sense when the host
 * is a local macOS or Windows machine, not an SSH launch, not a Windows
 * service without an interactive desktop, and not a Web deployment that admits
 * remote authorities. Anything else falls back to the in-app browser.
 *
 * @param options - platform, environment, and the Connection trust fact.
 * @returns the blocking reason, or null when the native panel may be used.
 */
export function nativePanelBlocker(
  options: {
    platform?: NodeJS.Platform
    env?: NodeJS.ProcessEnv
    allowsRemoteAuthorities?: boolean
  } = {},
): NativePanelBlocker | null {
  const platform = options.platform ?? process.platform
  if (!NATIVE_PLATFORMS.includes(platform)) return 'platform'
  const env = options.env ?? process.env
  if ((env['SSH_CONNECTION'] ?? '').trim() !== '' || (env['SSH_TTY'] ?? '').trim() !== '') {
    return 'ssh'
  }
  // Interactive Windows logons (console or RDP) carry SESSIONNAME; services and
  // scheduled tasks run without a visible desktop, where a dialog would wait
  // forever for a click nobody can make.
  if (platform === 'win32' && (env['SESSIONNAME'] ?? '').trim() === '') return 'no-desktop'
  if (options.allowsRemoteAuthorities === true) return 'remote-authority'
  return null
}

/**
 * Run one native command without a shell and collect its output.
 * @param command - executable name resolved through PATH.
 * @param args - argv (never interpolated into a shell string).
 * @returns stdout/stderr after a zero exit.
 */
export const runNativeCommand: NativeCommandRunner = async (command, args) =>
  await new Promise<NativeCommandResult>((resolve, reject) => {
    // windowsHide keeps a console window from flashing up behind the dialog.
    const child = spawn(command, [...args], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk
    })
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk
    })
    child.once('error', error => {
      reject(error)
    })
    child.once('close', code => {
      if (code === 0) {
        resolve({ stdout, stderr })
        return
      }
      const detail = stderr.trim()
      reject(new Error(detail !== '' ? detail : `${command} exited with code ${String(code)}`))
    })
  })

/**
 * Parse the picker's stdout into absolute folder paths.
 * @param stdout - raw command output.
 * @returns the picked paths in panel order, or null when the operator cancelled.
 * @throws Error when the output is not a JSON array of non-empty strings.
 */
export function parsePickerOutput(stdout: string): string[] | null {
  const text = stdout.replace(/[\r\n]+$/, '').trim()
  if (text === '') return null
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    throw new Error(`native folder picker returned invalid output: ${text.slice(0, 200)}`, {
      cause: error,
    })
  }
  if (!Array.isArray(parsed)) {
    throw new Error('native folder picker returned a non-array selection')
  }
  const paths: string[] = []
  for (const value of parsed) {
    if (typeof value !== 'string' || value === '') {
      throw new Error('native folder picker returned a non-string path')
    }
    paths.push(value)
  }
  return paths
}

/**
 * Open the native folder panel with multiple selection enabled: the AppKit
 * open panel on macOS, the shell folder dialog on Windows.
 * @param message - prompt shown inside the panel.
 * @param options - platform/runner overrides.
 * @returns the picked absolute folder paths, or null when the operator cancels.
 * @throws Error on unsupported platforms or a failed chooser launch.
 */
export async function pickNativeDirectories(
  message: string,
  options: NativePickerOptions = {},
): Promise<string[] | null> {
  const platform = options.platform ?? process.platform
  const run = options.run ?? runNativeCommand
  if (platform === 'darwin') {
    const command = options.command ?? 'osascript'
    const result = await run(command, ['-l', 'JavaScript', '-e', MAC_PANEL, message])
    return parsePickerOutput(result.stdout)
  }
  if (platform === 'win32') {
    const command = options.command ?? windowsPowerShellPath()
    const result = await run(command, windowsPowerShellArgs(windowsDialogScript(message)))
    return parsePickerOutput(result.stdout)
  }
  throw new Error(
    'The native multi-folder picker is only supported on macOS and Windows; this host runs on ' + platform + '.',
  )
}

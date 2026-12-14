# dsh-multi-workspace

**One workspace. Many folders.**

Pick several project folders in one picker — the native macOS or Windows folder dialog on a local
desktop, or the plugin's in-app browser on the Web — and DeepSeek Harness treats them as one
workspace: every folder becomes a link (a symlink; a directory junction on Windows) inside a real
directory under `~/.dsh/multi-workspaces/`, so one session can read, edit, and run commands across
all of them.

![One DSH workspace made of three folders: the terminal lists the member symlinks and the workspace manifest](docs/screenshot.png)

## What you get

- **Multi-select everywhere.** All three directory-flow holes — the sidebar folder-plus action,
  the prompt-above **Choose workspace → Add workspace…** menu, and reusable Workspace pickers —
  let you select several folders at once: a normal macOS or Windows folder dialog on a local
  desktop, or the plugin's in-app browser in the Web profile.
- **Windows x64 ready.** Members are directory junctions, which need neither administrator rights
  nor Developer Mode (a network-share member falls back to a directory symlink, which does). The
  in-app browser offers a drive switcher, hides Windows system folders, and compares paths
  case-insensitively. Over SSH, or on a Windows host without an interactive desktop (a service),
  the in-app browser is used instead of the native dialog.
- **Web profile ready.** The in-app browser lists the Host's directories over its own Remote, so a
  remote Linux host with no display can still pick folders from your browser. Nothing opens on the
  host's screen.
- **One workspace, all folders.** The workspace is a real directory whose entries are symlinks to
  your folders, so `alpha/` and `beta/` sit side by side in the same session.
- **Edit the member list later.** A combined workspace's **⋯** menu gains **Add folders…** and
  **Remove folders…** beside the shipped Rename and Delete rows. Adding uses the same picker;
  removing lists the members and refuses to go below two folders. Only links change — the folders
  on disk are never touched.
- **Stable identity, honest name.** The real directory is named after a time-ordered (v7) UUID, so
  it never changes when the member list does and `ls` stays in creation order. The sidebar title is
  still derived from the folders — `alpha and beta`, `alpha, beta and gamma` — and is recomputed
  automatically after an edit. A title you renamed yourself is left alone.
- **Single folder stays stock.** Pick one folder and nothing special happens: it opens directly,
  exactly like the built-in picker.
- **Nothing is moved, copied, or deleted.** Only symlinks are created; removing the workspace or a
  member never touches your folders.

## Install

Built artifacts are committed, so install straight from GitHub:

```bash
dsh plugin --profile desktop add github:rn7s2/dsh-multi-workspace
# use --profile web for `dsh web`
```

Restart the app once afterwards. For a local development checkout:

```bash
git clone https://github.com/rn7s2/dsh-multi-workspace.git
cd dsh-multi-workspace && pnpm install && pnpm build
dsh plugin --profile desktop add "$PWD"
```

Requires DeepSeek Harness **0.3.0-rc.2+** (below 0.4.0) and Node.js 24.22.3+ or 26.13.1+. On a
local desktop the picker is the native folder panel; in the Web profile it is the plugin's in-app
browser, so remote hosts work too.

> Troubleshooting: if the "Add workspace" button disappears, the bundle was installed without its
> committed `lib/` artifacts. Reinstall with the commands above and restart.

## Tool caveats in combined workspaces

The root is a directory of links (symlinks, or junctions on Windows), not a Git repository. The plugin injects a short per-session
note for combined workspaces; the essentials:

- **Worktrees** — the combined root is not a Git repository, so the built-in `enter_worktree` and
  `exit_worktree` tools cannot be used from a Session rooted here. Create a worktree explicitly
  with `git -C <member> worktree add <member>/.agents/worktrees/<name> -b <branch>` and work in it
  via explicit paths or `git -C`. Use the worktree tools from a separate Session whose workspace
  is that member repository. Never create sibling worktree directories.
- **grep / glob** — search a member path explicitly, or use the shell tool with `rg --follow`; a
  search started at the root skips the symlinked members.
- **read / edit / write / shell** — these tools follow the links; use member-relative or absolute
  paths. A command that must start in a member can use the shell tool's `workdir` argument
  (`<member>`) or `git -C <member> ...`. The removed `working_directory` tool is not available.
- **`workspace-write`** — member folders may sit outside the sandbox root, so writes there can be
  denied. Switching the Session to Full access fixes it; when a write is denied the model mentions it once,
  does not block the task, and continues with permitted work.

## Details

- Workspaces live under `~/.dsh/multi-workspaces/<uuid-v7>`; each contains a hidden
  `.dsh-multi-workspace.json` recording its id, title, whether that title is automatic, and its
  links. Manifests written before this identity change are still read: the directory name is taken
  as the id and the title is treated as derived.
- Picking exactly the folders that an existing directory already holds reuses that directory instead
  of allocating a second one — including a directory whose workspace was deleted, provided that
  workspace never owned a session.
- Deleting a workspace is careful: only the links named by the manifest and the manifest itself are
  removed, then the directory is dropped once it is empty. A file you put in there — or a member
  entry that is no longer a link — keeps the directory alive, and it is adopted again if the same
  folders are picked later. A workspace that ever owned a session keeps its directory too, because
  those sessions hold that path as their recorded cwd.
- The removal dialog marks members a running session is working in, and warns before removing them.
- A title renamed through the shipped dialog is written back into the manifest, so a later add or
  remove cannot undo it. Two workspaces that would derive the same title get ` (2)`, ` (3)`, … and
  keep updating as folders change.
- The Workspace menu rows are an addition, not a requirement: a harness without the context-menu
  service still loads this plugin and keeps creating workspaces.
- The shipped adaptive directory picker stays mounted, keeping its Host `directoryPicker` service
  available. The plugin shadows the shipped occupants of all three directory-flow holes at a lower
  slot priority; disabling the plugin restores them.
- Override the root with the plugin row's `config.rootDir` (absolute path).
- Duplicate folder names get `-2`, `-3`, … on the symlink; the display title keeps the plain
  folder names.
- In the Web dialog, one selected folder opens directly; two or more create the combined workspace.
  Hidden folders are shown on demand, and directory levels are bounded by the Host.
- The Windows native picker opts into per-monitor DPI awareness before opening, with older-Windows
  fallbacks, so the dialog stays sharp at any display scale.

## Development

```bash
pnpm run typecheck && pnpm run test && pnpm run build
```

`lib/` is committed because GitHub installs do not run a build — rebuild and commit it with every
source change. See [dev/](dev/) for an isolated end-to-end instance.

## License

MIT.

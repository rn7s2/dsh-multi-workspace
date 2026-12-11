/**
 * In-app multi-folder browser for hosts that cannot show an operating-system
 * panel (the Web profile on a remote or non-macOS machine).
 *
 * The dialog lists one directory level at a time through the Host's
 * `multiWorkspace/list` method, accumulates folders in pick order, and hands
 * the complete selection to the flow. One folder keeps stock behavior (open
 * it directly); two or more become one combined workspace.
 *
 * @module dsh-multi-workspace/client/dialog
 */
import * as React from 'react'
import { createPortal } from 'react-dom'
import type { DirectoryEntry, DirectoryListing } from '../shared/listing.js'
import { HARD_MAX_PATHS } from '../shared/naming.js'
import { messageOf } from './errors.js'
import { removeSelection, selectionHas, selectionPaths, toggleSelection } from './selection.js'
import type { Translate } from './translate.js'

/** Props of the in-app browser. */
export interface MultiFolderDialogProps {
  /** List one Host directory level; absent lists the Host home directory. */
  list: (path: string | null) => Promise<DirectoryListing>
  /** Bound locale function. */
  t: Translate
  /** The workspace owner is adopting a picked path; freeze the dialog. */
  busy: boolean
  /** Create the workspace (one folder opens it directly) or report a failure. */
  onConfirm: (paths: readonly string[]) => Promise<void>
  /** Dismiss without picking. */
  onCancel: () => void
  /** Copy and behaviour overrides for the append-to-workspace variant. */
  overrides?: MultiFolderDialogOverrides
}

/** Overrides that turn the browser from "create a workspace" into "append folders". */
export interface MultiFolderDialogOverrides {
  /** Panel heading; defaults to the create copy. */
  title?: string
  /** One-line explanation under the heading. */
  subtitle?: string
  /** Confirm button label; defaults to the create/open copy. */
  confirm?: string
  /** Confirm button label while the request is in flight. */
  pending?: string
  /** Failure from an earlier attempt, shown without discarding the selection. */
  error?: string | null
  /** Canonical paths already inside the workspace; their rows are shown disabled. */
  exclude?: readonly string[]
  /** Most folders this selection may hold (the room left in the workspace); defaults to the hard cap. */
  maxSelection?: number
}

/** Inline styles; theme tokens keep light and dark modes coherent. */
export const panelStyles = {
  overlay: {
    position: 'fixed',
    inset: 0,
    zIndex: 2000,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    background: 'rgba(0, 0, 0, 0.45)',
    padding: 16,
  },
  panel: {
    display: 'flex',
    flexDirection: 'column',
    width: 'min(620px, calc(100vw - 32px))',
    maxHeight: 'min(78vh, 720px)',
    background: 'var(--dsw-alias-bg-overlay, #ffffff)',
    color: 'var(--dsw-alias-label-primary, #1f1f1f)',
    border: '1px solid var(--dsw-alias-border-l2, #d0d0d0)',
    borderRadius: 12,
    boxShadow: '0 18px 50px rgba(0, 0, 0, 0.35)',
    font: 'inherit',
    outline: 'none',
  },
  header: {
    padding: '16px 20px 0',
  },
  title: {
    margin: 0,
    fontSize: 16,
    fontWeight: 600,
  },
  subtitle: {
    margin: '6px 0 0',
    fontSize: 12,
    lineHeight: 1.5,
    color: 'var(--dsw-alias-label-secondary, #666)',
  },
  breadcrumb: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 2,
    padding: '10px 20px',
    borderBottom: '1px solid var(--dsw-alias-border-l1, #e5e5e5)',
    fontSize: 12,
    color: 'var(--dsw-alias-label-secondary, #666)',
  },
  crumb: {
    border: 'none',
    background: 'transparent',
    color: 'inherit',
    font: 'inherit',
    padding: '2px 4px',
    borderRadius: 4,
    cursor: 'pointer',
  },
  separator: {
    opacity: 0.5,
    padding: '0 2px',
  },
  controls: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    padding: '8px 20px',
    borderBottom: '1px solid var(--dsw-alias-border-l1, #e5e5e5)',
    fontSize: 12,
  },
  hiddenToggle: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    cursor: 'pointer',
    userSelect: 'none',
  },
  refresh: {
    border: '1px solid var(--dsw-alias-border-l1, #ddd)',
    background: 'transparent',
    color: 'inherit',
    font: 'inherit',
    padding: '3px 10px',
    borderRadius: 6,
    cursor: 'pointer',
  },
  list: {
    flex: '1 1 auto',
    minHeight: 180,
    overflowY: 'auto',
    padding: '6px 10px',
  },
  row: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    padding: '4px 8px',
    borderRadius: 6,
  },
  checkbox: {
    margin: 0,
    cursor: 'pointer',
    accentColor: 'var(--dsw-alias-brand-primary, #3b82f6)',
  },
  name: {
    flex: '1 1 auto',
    minWidth: 0,
    textAlign: 'left',
    border: 'none',
    background: 'transparent',
    color: 'inherit',
    font: 'inherit',
    fontSize: 13,
    padding: '4px 0',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    cursor: 'pointer',
  },
  hiddenNote: {
    fontSize: 11,
    opacity: 0.6,
  },
  status: {
    padding: '16px 12px',
    fontSize: 12,
    color: 'var(--dsw-alias-label-secondary, #666)',
    textAlign: 'center',
  },
  error: {
    margin: '8px 12px',
    padding: '8px 10px',
    fontSize: 12,
    color: 'var(--dsw-alias-state-error-primary, #cc3344)',
    background: 'var(--dsw-alias-bg-layer-2, #f7f7f7)',
    borderRadius: 6,
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-word',
  },
  selected: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 6,
    padding: '8px 20px',
    borderTop: '1px solid var(--dsw-alias-border-l1, #e5e5e5)',
    fontSize: 12,
  },
  selectedLabel: {
    color: 'var(--dsw-alias-label-secondary, #666)',
  },
  chip: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    maxWidth: '100%',
    padding: '2px 6px 2px 8px',
    border: '1px solid var(--dsw-alias-border-l1, #ddd)',
    borderRadius: 999,
    background: 'var(--dsw-alias-bg-layer-2, #f5f5f5)',
  },
  chipName: {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    maxWidth: 180,
  },
  chipRemove: {
    border: 'none',
    background: 'transparent',
    color: 'inherit',
    font: 'inherit',
    lineHeight: 1,
    padding: '0 2px',
    cursor: 'pointer',
    opacity: 0.75,
  },
  footer: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 8,
    padding: '12px 20px 16px',
  },
  button: {
    border: '1px solid var(--dsw-alias-border-l1, #ddd)',
    background: 'var(--dsw-alias-bg-layer-2, #f5f5f5)',
    color: 'inherit',
    font: 'inherit',
    fontSize: 13,
    padding: '7px 14px',
    borderRadius: 8,
    cursor: 'pointer',
  },
  primary: {
    border: '1px solid transparent',
    background: 'var(--dsw-alias-brand-primary, #3b82f6)',
    color: '#ffffff',
    font: 'inherit',
    fontSize: 13,
    fontWeight: 500,
    padding: '7px 14px',
    borderRadius: 8,
    cursor: 'pointer',
  },
  disabled: {
    opacity: 0.5,
    cursor: 'not-allowed',
  },
  capNote: {
    color: 'var(--dsw-alias-state-warn-primary, #a15c00)',
  },
  drives: {
    border: '1px solid var(--dsw-alias-border-l1, #ddd)',
    background: 'transparent',
    color: 'inherit',
    font: 'inherit',
    padding: '1px 4px',
    marginLeft: 4,
    borderRadius: 4,
    cursor: 'pointer',
  },
} satisfies Record<string, React.CSSProperties>

/**
 * Whether a Host path is spelled the Windows way (`C:\...` or `\\server\...`).
 * @param path - absolute Host path.
 */
function isWindowsPath(path: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(path) || path.startsWith('\\\\')
}

/**
 * Label of the filesystem-root crumb: the drive (`C:`) or share on Windows,
 * the localized "Root" on POSIX.
 * @param path - root crumb path.
 * @param t - bound locale function.
 */
function rootLabel(path: string, t: Translate): string {
  if (/^[A-Za-z]:[\\/]?$/.test(path)) return path.slice(0, 2).toUpperCase()
  if (path.startsWith('\\\\')) return path.replace(/[\\/]+$/, '')
  return t('dialog.root')
}

/**
 * Render the dialog over the application shell.
 * @param props - listing call, locale, owner busy state, and outcomes.
 * @returns the dialog element, or null when no document is available.
 */
export function MultiFolderDialog(props: MultiFolderDialogProps): React.ReactElement | null {
  const { list, t, busy, onConfirm, onCancel, overrides } = props
  const excluded = React.useMemo(() => new Set(overrides?.exclude ?? []), [overrides])
  const isExcluded = React.useCallback(
    // Members are recorded canonically, so compare the resolved spelling: a
    // browsed path may reach the same folder through a link.
    (entry: DirectoryEntry): boolean => excluded.has(entry.real ?? entry.path),
    [excluded],
  )
  const [listing, setListing] = React.useState<DirectoryListing | null>(null)
  const [loading, setLoading] = React.useState(true)
  const [error, setError] = React.useState<string | null>(null)
  const [submitError, setSubmitError] = React.useState<string | null>(null)
  const [showHidden, setShowHidden] = React.useState(false)
  const [selected, setSelected] = React.useState<DirectoryEntry[]>([])
  const [submitting, setSubmitting] = React.useState(false)
  const request = React.useRef(0)
  const panel = React.useRef<HTMLDivElement | null>(null)
  const titleId = React.useId()
  const disabled = submitting || busy
  const cap = Math.max(0, Math.min(overrides?.maxSelection ?? HARD_MAX_PATHS, HARD_MAX_PATHS))

  const load = React.useCallback(
    async (path?: string): Promise<void> => {
      const seq = (request.current += 1)
      setLoading(true)
      setError(null)
      setListing(null)
      try {
        const next = await list(path ?? null)
        if (seq !== request.current) return
        setListing(next)
      } catch (failure) {
        if (seq !== request.current) return
        setError(messageOf(failure))
      } finally {
        if (seq === request.current) setLoading(false)
      }
    },
    [list],
  )

  React.useEffect(() => {
    void load()
  }, [load])

  React.useEffect(() => {
    panel.current?.focus()
  }, [])

  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !disabled) {
        event.preventDefault()
        onCancel()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [disabled, onCancel])

  const visible = React.useMemo(
    () => (listing === null ? [] : listing.entries.filter(entry => showHidden || !entry.hidden)),
    [listing, showHidden],
  )

  const toggle = (entry: DirectoryEntry): void => {
    if (disabled || isExcluded(entry)) return
    setSelected(current => toggleSelection(current, entry, cap))
  }

  const confirm = async (): Promise<void> => {
    if (disabled) return
    const paths = selectionPaths(selected)
    if (paths.length === 0) return
    setSubmitting(true)
    setSubmitError(null)
    try {
      await onConfirm(paths)
    } catch (failure) {
      // Shown beside the footer: the listing state stays intact, so the rows
      // (and the selection) remain usable for a corrected attempt.
      setSubmitError(messageOf(failure))
    } finally {
      // The owner may settle the failure itself and keep this dialog open, so
      // the busy state always comes back down.
      setSubmitting(false)
    }
  }

  if (typeof document === 'undefined') return null
  const confirmLabel = submitting
    ? (overrides?.pending ?? t('dialog.creating'))
    : overrides?.confirm !== undefined
      ? overrides.confirm
      : selected.length === 1
        ? t('dialog.open')
        : t('dialog.create')
  const crumbButtons =
    listing === null
      ? []
      : listing.crumbs.filter(crumb => crumb.path !== listing.home)
  const rootPath = listing?.crumbs[0]?.path
  const windowsHost = listing !== null && isWindowsPath(listing.path)
  const separator = windowsHost ? '\\' : '/'
  const roots = listing?.roots ?? []
  const currentRoot =
    rootPath === undefined
      ? undefined
      : roots.find(root => root.path.toLowerCase() === rootPath.toLowerCase())?.path

  return createPortal(
    <div
      style={panelStyles.overlay}
      onMouseDown={event => {
        if (event.target === event.currentTarget && !disabled) onCancel()
      }}
    >
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        style={panelStyles.panel}
        onMouseDown={event => event.stopPropagation()}
      >
        <div style={panelStyles.header}>
          <h2 id={titleId} style={panelStyles.title}>
            {overrides?.title ?? t('dialog.title')}
          </h2>
          <p style={panelStyles.subtitle}>{overrides?.subtitle ?? t('dialog.subtitle')}</p>
        </div>

        <div style={panelStyles.breadcrumb}>
          <button
            type="button"
            style={panelStyles.crumb}
            disabled={disabled}
            onClick={() => void load(listing?.home)}
          >
            {t('dialog.home')}
          </button>
          {roots.length > 1 ? (
            <select
              style={panelStyles.drives}
              aria-label={t('dialog.drive')}
              disabled={disabled}
              value={currentRoot ?? ''}
              onChange={event => {
                const next = event.currentTarget.value
                if (next !== '') void load(next)
              }}
            >
              {currentRoot === undefined ? (
                <option value="" disabled>
                  {rootPath ?? ''}
                </option>
              ) : null}
              {roots.map(root => (
                <option key={root.path} value={root.path}>
                  {root.name}
                </option>
              ))}
            </select>
          ) : null}
          {crumbButtons.map(crumb => (
            <React.Fragment key={crumb.path}>
              <span style={panelStyles.separator}>{separator}</span>
              <button
                type="button"
                style={panelStyles.crumb}
                disabled={disabled}
                title={crumb.path}
                onClick={() => void load(crumb.path)}
              >
                {crumb.path === rootPath ? rootLabel(crumb.path, t) : crumb.name}
              </button>
            </React.Fragment>
          ))}
        </div>

        <div style={panelStyles.controls}>
          <label style={panelStyles.hiddenToggle}>
            <input
              type="checkbox"
              style={panelStyles.checkbox}
              checked={showHidden}
              disabled={disabled}
              onChange={event => setShowHidden(event.currentTarget.checked)}
            />
            {t('dialog.hidden')}
          </label>
          <button
            type="button"
            style={panelStyles.refresh}
            disabled={disabled || loading}
            onClick={() => void load(listing?.path)}
          >
            {t('dialog.refresh')}
          </button>
        </div>

        <div style={panelStyles.list}>
          {loading ? <div style={panelStyles.status}>{t('dialog.loading')}</div> : null}
          {error !== null ? (
            <div role="alert" style={panelStyles.error}>
              {error}
            </div>
          ) : null}
          {!loading && error === null && visible.length === 0 ? (
            <div style={panelStyles.status}>{t('dialog.empty')}</div>
          ) : null}
          {!loading && error === null
            ? visible.map(entry => (
                <div key={entry.path} style={panelStyles.row}>
                  <input
                    type="checkbox"
                    style={panelStyles.checkbox}
                    checked={selectionHas(selected, entry.path) || isExcluded(entry)}
                    disabled={disabled || isExcluded(entry)}
                    aria-label={entry.name}
                    onChange={() => toggle(entry)}
                  />
                  <button
                    type="button"
                    style={panelStyles.name}
                    disabled={disabled}
                    title={entry.path}
                    onClick={() => void load(entry.path)}
                  >
                    {entry.name}
                  </button>
                  {isExcluded(entry) ? (
                    <span style={panelStyles.hiddenNote}>{t('dialog.alreadyMember')}</span>
                  ) : entry.hidden ? (
                    <span style={panelStyles.hiddenNote}>{t('dialog.hiddenTag')}</span>
                  ) : null}
                </div>
              ))
            : null}
          {!loading && listing?.truncated === true ? (
            <div style={panelStyles.status}>{t('dialog.truncated')}</div>
          ) : null}
        </div>

        {selected.length > 0 ? (
          <div style={panelStyles.selected}>
            <span style={panelStyles.selectedLabel}>{t('dialog.selected', { count: selected.length })}</span>
            {selected.map(entry => (
              <span key={entry.path} style={panelStyles.chip} title={entry.path}>
                <span style={panelStyles.chipName}>{entry.name}</span>
                <button
                  type="button"
                  style={panelStyles.chipRemove}
                  disabled={disabled}
                  aria-label={t('dialog.remove', { name: entry.name })}
                  onClick={() => setSelected(current => removeSelection(current, entry.path))}
                >
                  ×
                </button>
              </span>
            ))}
            {selected.length >= cap ? (
              <span style={panelStyles.capNote}>{t('dialog.max', { count: cap })}</span>
            ) : null}
          </div>
        ) : null}

        {overrides?.error !== undefined && overrides.error !== null ? (
          <div role="alert" style={panelStyles.error}>
            {overrides.error}
          </div>
        ) : null}
        {submitError !== null && submitError !== overrides?.error ? (
          <div role="alert" style={panelStyles.error}>
            {submitError}
          </div>
        ) : null}

        <div style={panelStyles.footer}>
          <button type="button" style={panelStyles.button} disabled={disabled} onClick={onCancel}>
            {t('dialog.cancel')}
          </button>
          <button
            type="button"
            style={{ ...panelStyles.primary, ...(disabled || selected.length === 0 ? panelStyles.disabled : {}) }}
            disabled={disabled || selected.length === 0}
            onClick={() => void confirm()}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}

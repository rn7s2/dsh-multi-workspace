// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MultiFolderDialog } from '../src/client/dialog.js'
import type { DirectoryListing } from '../src/shared/listing.js'

afterEach(cleanup)

/** The POSIX listing used to show the single-root layout is unchanged. */
const listing: DirectoryListing = {
  path: '/tmp',
  home: '/tmp',
  crumbs: [{ name: '/', path: '/', hidden: false }],
  entries: [
    { name: 'alpha', path: '/tmp/alpha', hidden: false },
    { name: 'beta', path: '/tmp/beta', hidden: false },
  ],
  truncated: false,
}

/**
 * Render the dialog with deterministic props.
 * @param overrides - prop overrides for one case.
 */
function renderDialog(overrides: Partial<Parameters<typeof MultiFolderDialog>[0]> = {}): void {
  render(
    <MultiFolderDialog
      list={async () => listing}
      t={key => key}
      busy={false}
      onConfirm={vi.fn(async () => undefined)}
      onCancel={vi.fn()}
      {...overrides}
    />,
  )
}
describe('MultiFolderDialog on a Windows host', () => {
  const windowsListing = (path: string, root: string): DirectoryListing => ({
    path,
    home: 'C:\\Users\\me',
    crumbs: [
      { name: root, path: root, hidden: false },
      ...(path === root ? [] : [{ name: 'code', path, hidden: false }]),
    ],
    entries: [{ name: 'alpha', path: `${path}\\alpha`, hidden: false }],
    truncated: false,
    roots: [
      { name: 'C:', path: 'C:\\', hidden: false },
      { name: 'D:', path: 'D:\\', hidden: false },
    ],
  })

  it('labels the root crumb with its drive and switches drives', async () => {
    const list = vi.fn(async (path: string | null) =>
      path === 'D:\\' ? windowsListing('D:\\', 'D:\\') : windowsListing('C:\\code', 'C:\\'),
    )
    renderDialog({ list })
    await screen.findByRole('checkbox', { name: 'alpha' })
    expect(screen.getByRole('button', { name: 'C:' })).toBeTruthy()
    expect(screen.queryByText('dialog.root')).toBeNull()
    expect(screen.getAllByText('\\').length).toBeGreaterThan(0)
    const drives = screen.getByRole('combobox', { name: 'dialog.drive' }) as HTMLSelectElement
    expect(drives.value).toBe('C:\\')
    fireEvent.change(drives, { target: { value: 'D:\\' } })
    await waitFor(() => {
      expect(list).toHaveBeenLastCalledWith('D:\\')
    })
    await waitFor(() => {
      expect((screen.getByRole('combobox', { name: 'dialog.drive' }) as HTMLSelectElement).value).toBe('D:\\')
    })
  })

  it('shows no drive switcher for a single-root POSIX host', async () => {
    renderDialog()
    await screen.findByRole('checkbox', { name: 'alpha' })
    expect(screen.queryByRole('combobox', { name: 'dialog.drive' })).toBeNull()
    expect(screen.getByText('dialog.root')).toBeTruthy()
  })
})

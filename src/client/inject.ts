/**
 * Disposal of a Cordis `ctx.inject` registration, whatever shape the runtime
 * hands back.
 *
 * @module dsh-multi-workspace/client/inject
 */

/** What `ctx.inject` hands back: a Cordis fiber (or, on older runtimes, a disposer). */
export type InjectionHandle = { dispose?: () => unknown } | (() => unknown) | undefined

/**
 * Dispose one `ctx.inject` registration whatever shape the runtime returned.
 * @param handle - the fiber or disposer.
 */
export function disposeInjection(handle: InjectionHandle): void {
  try {
    const settled =
      typeof handle === 'function'
        ? handle()
        : handle !== undefined && typeof handle.dispose === 'function'
          ? handle.dispose()
          : undefined
    // A fiber's disposer may answer with a Promise; a late rejection must not
    // surface as an unhandled rejection during unload.
    if (typeof (settled as PromiseLike<unknown> | undefined)?.then === 'function') {
      ;(settled as PromiseLike<unknown>).then(undefined, () => undefined)
    }
  } catch {
    // Already disposed with the plugin's own fiber.
  }
}

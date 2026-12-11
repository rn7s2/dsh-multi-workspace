import { describe, expect, it, vi } from 'vitest'
import {
  localizePickFailure,
  PICK_BUSY_CODE,
  PICK_UNAVAILABLE_CODE,
  RemoteCallError,
} from '../src/client/errors.js'
import { disposeInjection } from '../src/client/inject.js'

describe('localizePickFailure', () => {
  const t = (key: string): string => `t:${key}`

  it('localizes the busy failure and keeps its code', () => {
    const localized = localizePickFailure(new RemoteCallError(PICK_BUSY_CODE, 'English text'), t)
    expect(localized).toBeInstanceOf(RemoteCallError)
    expect((localized as RemoteCallError).code).toBe(PICK_BUSY_CODE)
    expect((localized as RemoteCallError).message).toBe('t:picker.busy')
  })

  it('passes every other failure through untouched', () => {
    const unavailable = new RemoteCallError(PICK_UNAVAILABLE_CODE, 'no display')
    const plain = new Error('boom')
    expect(localizePickFailure(unavailable, t)).toBe(unavailable)
    expect(localizePickFailure(plain, t)).toBe(plain)
  })
})

describe('disposeInjection', () => {
  it('disposes a fiber and a plain disposer', () => {
    const fiber = { dispose: vi.fn() }
    const disposer = vi.fn()
    disposeInjection(fiber)
    disposeInjection(disposer)
    disposeInjection(undefined)
    expect(fiber.dispose).toHaveBeenCalledOnce()
    expect(disposer).toHaveBeenCalledOnce()
  })

  it('swallows a synchronous throw and a rejected disposal', async () => {
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    try {
      disposeInjection(() => {
        throw new Error('already disposed')
      })
      disposeInjection({ dispose: () => Promise.reject(new Error('late')) })
      await new Promise(resolve => setTimeout(resolve, 20))
      expect(unhandled).not.toHaveBeenCalled()
    } finally {
      process.off('unhandledRejection', unhandled)
    }
  })
})

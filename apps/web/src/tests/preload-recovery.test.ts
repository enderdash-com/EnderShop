import { expect, test } from "bun:test"

import { startPreloadRecovery } from "../lib/preload-recovery"

function fixture() {
  const events = new EventTarget()
  const state: { reloads: number; guard: string | null; elapsed: number } = {
    reloads: 0,
    guard: null,
    elapsed: 0,
  }
  const browser = {
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    performance: { timeOrigin: 100_000, now: () => state.elapsed },
    navigator: { onLine: true },
    location: {
      reload: () => {
        state.reloads++
      },
    },
    sessionStorage: {
      getItem: () => state.guard,
      setItem: (_key: string, value: string) => {
        state.guard = value
      },
    },
  }
  const dispatch = () =>
    events.dispatchEvent(new Event("vite:preloadError", { cancelable: true }))
  return { state, browser, dispatch }
}

test("only cancel when a reload starts and keep the guard across documents", () => {
  const { state, browser, dispatch } = fixture()
  const stop = startPreloadRecovery(browser)
  browser.navigator.onLine = false
  expect(dispatch()).toBe(true)
  expect(state.guard).toBeNull()
  browser.navigator.onLine = true
  expect(dispatch()).toBe(false)
  stop()
  const dispose = startPreloadRecovery(browser)
  expect(dispatch()).toBe(true)
  state.elapsed = 10_001
  expect(dispatch()).toBe(false)
  expect(state.reloads).toBe(2)
  dispose()
  state.elapsed = 30_000
  expect(dispatch()).toBe(true)
})

test.each(["getItem", "setItem", "reload"] as const)(
  "keep the import rejection when %s is blocked",
  (operation) => {
    const { browser, dispatch, state } = fixture()
    const denied = Proxy.revocable({ value: 1 }, {})
    denied.revoke()
    Object.defineProperty(
      operation === "reload" ? browser.location : browser.sessionStorage,
      operation,
      { get: () => denied.proxy.value }
    )
    const stop = startPreloadRecovery(browser)
    expect(dispatch()).toBe(true)
    expect(state.reloads).toBe(0)
    stop()
  }
)

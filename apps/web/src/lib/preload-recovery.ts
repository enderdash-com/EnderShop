import { Result } from "effect"

type RecoveryBrowser = Pick<
  Window,
  "addEventListener" | "removeEventListener"
> & {
  navigator: Pick<Navigator, "onLine">
  location: Pick<Location, "reload">
  sessionStorage: Pick<Storage, "getItem" | "setItem">
  performance: Pick<Performance, "timeOrigin" | "now">
}

export function startPreloadRecovery(browser: RecoveryBrowser) {
  function recover(event: Event) {
    if (!browser.navigator.onLine || event.defaultPrevented) return
    const reload = Result.try(() => {
      const storage = browser.sessionStorage
      const now = browser.performance.timeOrigin + browser.performance.now()
      const key = "vite-preload-reload"
      const previous = storage.getItem(key)
      if (previous !== null && now - Number(previous) <= 10_000) return false
      storage.setItem(key, String(now))
      browser.location.reload()
      return true
    })
    // Vite resolves a cancelled import as undefined. Preserve the rejection
    // when storage or navigation is blocked, or a reload just failed.
    if (Result.isSuccess(reload) && reload.success) event.preventDefault()
  }
  browser.addEventListener("vite:preloadError", recover)
  return () => {
    browser.removeEventListener("vite:preloadError", recover)
  }
}

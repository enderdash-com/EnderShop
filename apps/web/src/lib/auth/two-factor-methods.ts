import { Result, Schema } from "effect"

export type TwoFactorMethod = "totp" | "otp"

const TWO_FACTOR_METHODS: Array<TwoFactorMethod> = ["totp", "otp"]

const encodeTwoFactorMethods = Schema.encodeResult(
  Schema.fromJsonString(Schema.Array(Schema.Literals(TWO_FACTOR_METHODS)))
)

/** Auth plugin id used by Better Auth UI's two-factor integration. */
export const TWO_FACTOR_PLUGIN_ID = "twoFactor"

/**
 * `sessionStorage` key holding the methods reported by the sign-in response.
 *
 * Only the non-sensitive method names are stored, never a code, token, or the
 * two-factor cookie, which stays HTTP-only.
 */
export const TWO_FACTOR_METHODS_STORAGE_KEY =
  "better-auth-ui.two-factor-methods"

interface TwoFactorRedirect {
  twoFactorRedirect: true
  twoFactorMethods?: unknown
}

/** Detect the redirect payload Better Auth returns before a second factor. */
export function isTwoFactorRedirect(data: unknown): data is TwoFactorRedirect {
  return (
    typeof data === "object" &&
    data !== null &&
    (data as { twoFactorRedirect?: unknown }).twoFactorRedirect === true
  )
}

/** Narrow arbitrary method names to the challenge views this UI supports. */
export function parseTwoFactorMethods(
  methods?: unknown
): Array<TwoFactorMethod> {
  if (!Array.isArray(methods)) return []

  return TWO_FACTOR_METHODS.filter((method) => methods.includes(method))
}

/** Persist the enabled method names without blocking sign-in on storage errors. */
export function storeTwoFactorMethods(methods?: unknown) {
  if (typeof sessionStorage === "undefined") return

  const encoded = encodeTwoFactorMethods(parseTwoFactorMethods(methods))
  if (Result.isFailure(encoded)) return

  // The challenge falls back to every method when storage is unavailable.
  Result.try(() => {
    sessionStorage.setItem(TWO_FACTOR_METHODS_STORAGE_KEY, encoded.success)
  })
}

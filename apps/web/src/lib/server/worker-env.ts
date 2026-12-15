import { env } from "cloudflare:workers"
import { Effect, Option } from "effect"

import { ShopConfigurationError } from "./shop-services"

export { env } from "cloudflare:workers"

function readEnv(name: string) {
  const value: unknown = Reflect.get(env, name)
  return typeof value === "string" ? value.trim() : value
}

function readStringEnv(name: string) {
  const value = readEnv(name)
  return typeof value === "string" && value.length > 0
    ? Option.some(value)
    : Option.none()
}

function missingBinding(binding: string) {
  return ShopConfigurationError.make({ binding, cause: undefined })
}

/** Reads a non-empty string binding, or fails with `ShopConfigurationError`. */
export function requireStringEnv(name: string) {
  return Effect.fromOption(readStringEnv(name)).pipe(
    Effect.mapError(() => missingBinding(name))
  )
}

/**
 * Returns a binding that Better Auth or Drizzle needs when `auth.ts` loads.
 * Their config takes plain values before any Effect runs, so a missing binding
 * stops the Worker with a `ShopConfigurationError`.
 */
function requireBindingNow<TValue>(
  binding: string,
  value: Option.Option<TValue>
) {
  if (Option.isSome(value)) return value.value
  // oxlint-disable-next-line effect-native/no-throw -- Better Auth and Drizzle take their config synchronously when auth.ts loads. A missing binding must stop the Worker there.
  throw missingBinding(binding)
}

export function requireStringEnvNow(name: string) {
  return requireBindingNow(name, readStringEnv(name))
}

export function getOptionalStringEnv(name: keyof typeof env) {
  return Option.getOrNull(readStringEnv(name))
}

export function getD1Database() {
  const bindings: Partial<typeof env> = env
  return requireBindingNow("DB", Option.fromNullishOr(bindings.DB))
}

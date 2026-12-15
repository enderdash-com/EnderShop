import { env } from "cloudflare:workers"
import { Effect, Option, Result } from "effect"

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

export function stringBinding(name: string) {
  return Result.fromOption(readStringEnv(name), () => missingBinding(name))
}

export function requireStringEnv(name: string) {
  return Effect.fromResult(stringBinding(name))
}

export function getOptionalStringEnv(name: keyof typeof env) {
  return Option.getOrNull(readStringEnv(name))
}

export function getD1Database() {
  const bindings: Partial<typeof env> = env
  return Result.fromOption(Option.fromNullishOr(bindings.DB), () =>
    missingBinding("DB")
  )
}

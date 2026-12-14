import { Effect, Layer } from "effect"
import { SecureRandom } from "effect/crypto"

import { getDb } from "./db"
import { EnderdashGateway, makeEnderdashGateway } from "./enderdash"
import { publicShopEffect } from "./shop-boundary"
import {
  ShopConfigurationError,
  ShopDatabase,
  ShopSettings,
  makeShopDatabase,
} from "./shop-services"
import { StripeGateway, stripeGateway } from "./stripe-gateway"
import { requireStringEnv } from "./worker-env"

export type ShopServices =
  | ShopDatabase
  | ShopSettings
  | EnderdashGateway
  | StripeGateway
  | SecureRandom.SecureRandom

// Values resolve request bindings only when an operation needs them. Reading a
// profile must not require a Stripe key or Enderdash credentials.
const shopLayer = Layer.mergeAll(
  Layer.succeed(ShopDatabase, makeShopDatabase(getDb)),
  Layer.succeed(ShopSettings, {
    require: (name) =>
      Effect.try({
        try: () => requireStringEnv(name),
        catch: (cause) => ShopConfigurationError.make({ binding: name, cause }),
      }),
  }),
  Layer.succeed(EnderdashGateway, makeEnderdashGateway()),
  Layer.succeed(StripeGateway, stripeGateway),
  SecureRandom.layerWebCrypto
)

export function runShopEffect<TValue, TError>(
  program: Effect.Effect<TValue, TError, ShopServices>,
  signal?: AbortSignal
): Promise<TValue> {
  // oxlint-disable-next-line eslint/no-restricted-properties -- TanStack server functions, the Stripe webhook route and Better Auth hooks are not Effect-aware and take a Promise
  return Effect.runPromise(
    publicShopEffect(program).pipe(Effect.provide(shopLayer)),
    { signal }
  )
}

import { Effect, Layer, ManagedRuntime } from "effect"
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
import { StripeGateway, makeStripeGateway } from "./stripe-gateway"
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
  Layer.effect(EnderdashGateway, makeEnderdashGateway()),
  Layer.effect(StripeGateway, makeStripeGateway()),
  SecureRandom.layerWebCrypto
).pipe(
  Layer.provideMerge(
    Layer.succeed(ShopSettings, {
      require: (name) =>
        Effect.try({
          try: () => requireStringEnv(name),
          catch: (cause) =>
            ShopConfigurationError.make({ binding: name, cause }),
        }),
    })
  )
)

/**
 * Runs every shop Effect. The services are built once per Worker isolate on
 * first use. Building them cannot fail and reads no binding: the services read
 * the module-level Worker bindings, which stay valid across requests, only when
 * an operation runs. No service keeps request state: the D1 client and the
 * Stripe client are created for each operation.
 */
const shopRuntime = ManagedRuntime.make(shopLayer)

/**
 * Runs a shop Effect for TanStack server functions, the Stripe webhook route
 * and Better Auth hooks, which are not Effect-aware and take a Promise. The
 * Promise rejects with the squashed failure. Aborting `signal` interrupts the
 * Effect.
 */
export function runShopEffect<TValue, TError>(
  program: Effect.Effect<TValue, TError, ShopServices>,
  signal?: AbortSignal
): Promise<TValue> {
  return shopRuntime.runPromise(publicShopEffect(program), { signal })
}

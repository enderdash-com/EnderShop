import { Effect, Schema } from "effect"

import {
  PublicShopError,
  ShopInputError,
  ShopStoreError,
} from "./shop-services"

/** Keep typed causes inside services; framework serializers can expose error properties. */
export function publicShopEffect<TValue, TError, TContext>(
  program: Effect.Effect<TValue, TError, TContext>
) {
  return program.pipe(
    Effect.mapError((error) =>
      PublicShopError.make({
        message:
          Schema.is(ShopInputError)(error) || Schema.is(ShopStoreError)(error)
            ? error.message
            : "Shop operation failed.",
      })
    )
  )
}

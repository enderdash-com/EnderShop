import { Effect } from "effect"

import { PublicShopError } from "./shop-services"

/** Keep typed causes inside services; framework serializers can expose error properties. */
export function publicShopEffect<TValue, TError, TContext>(
  program: Effect.Effect<TValue, TError, TContext>
) {
  return program.pipe(
    Effect.mapError((error) =>
      PublicShopError.make({
        message:
          error instanceof Error ? error.message : "Shop operation failed.",
      })
    )
  )
}

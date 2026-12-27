import { createServerFn } from "@tanstack/react-start"
import { getRequest } from "@tanstack/react-start/server"
import { Effect, Schema } from "effect"

import {
  checkoutSessionId,
  saveProfileSchema,
  startCheckoutSchema,
} from "@/lib/shop/input-schemas"

import { auth } from "./auth"
import { runShopEffect } from "./shop-runtime"
import type { ShopServices } from "./shop-runtime"
import {
  ShopSession,
  ShopSessionError,
  beginShopCheckout,
  loadCheckoutStatus,
  loadShopState,
  openShopBillingPortal,
  saveShopProfile,
} from "./shop-workflows"

function runSessionEffect<TValue, TError>(
  program: Effect.Effect<TValue, TError, ShopServices | ShopSession>
) {
  const request = getRequest()
  return runShopEffect(
    program.pipe(
      Effect.provideService(ShopSession, {
        current: Effect.fromResult(auth).pipe(
          Effect.mapError((cause) => ShopSessionError.make({ cause })),
          Effect.flatMap((configured) =>
            Effect.tryPromise({
              try: () =>
                configured.api.getSession({ headers: request.headers }),
              catch: (cause) => ShopSessionError.make({ cause }),
            })
          ),
          Effect.map((session) => session?.user ?? null)
        ),
      })
    ),
    request.signal
  )
}

export const getShopState = createServerFn({ method: "GET" }).handler(() =>
  runSessionEffect(loadShopState())
)
export const saveProfile = createServerFn({ method: "POST" })
  .inputValidator(Schema.toStandardSchemaV1(saveProfileSchema))
  .handler(({ data }) =>
    runSessionEffect(saveShopProfile(data.minecraftUsername))
  )
export const startCheckout = createServerFn({ method: "POST" })
  .inputValidator(Schema.toStandardSchemaV1(startCheckoutSchema))
  .handler(({ data }) =>
    runSessionEffect(beginShopCheckout(data, getRequest()))
  )
export const openBillingPortal = createServerFn({ method: "POST" }).handler(
  () => runSessionEffect(openShopBillingPortal(getRequest()))
)

// Keep the checkout identifier out of the server function URL and caches.
export const getCheckoutStatus = createServerFn({ method: "POST" })
  .inputValidator(Schema.toStandardSchemaV1(checkoutSessionId))
  .handler(({ data }) => runSessionEffect(loadCheckoutStatus(data)))

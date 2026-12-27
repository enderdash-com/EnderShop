import { Context, Effect, Schema } from "effect"

import { shopCatalog } from "@/lib/shop/catalog"
import type { startCheckoutSchema } from "@/lib/shop/input-schemas"
import type {
  CustomerProfile,
  PurchaseRecord,
  RankStateSnapshot,
  ShopProduct,
} from "@/lib/shop/types"

import { resolveMinecraftUsername } from "./enderdash"
import { ShopInputError } from "./shop-services"
import {
  getEligibleProducts,
  getRankStateByUuid,
  requireEligibleProduct,
} from "./shop-state"
import {
  ensureCustomerProfile,
  getCheckoutState,
  getCustomerProfile,
  updateCustomerProfile,
} from "./store"
import {
  createBillingPortalSession,
  createCheckoutSession,
  listCustomerPurchases,
} from "./stripe"

export interface ShopUser {
  id: string
  email?: string | null
  isAnonymous?: boolean | null | undefined
}
export class ShopSessionError extends Schema.TaggedError<
  ShopSessionError,
  { readonly brand: unique symbol }
>()("ShopSessionError", {
  cause: Schema.Unknown,
}) {
  public override get message() {
    return "Could not load your session. Try again shortly."
  }
}
export class ShopSession extends Context.Service<
  ShopSession,
  {
    readonly current: Effect.Effect<ShopUser | null, ShopSessionError>
  }
>()("web/lib/server/shop-workflows/ShopSession") {}

export interface ShopStatePayload {
  profile: CustomerProfile
  rankState: RankStateSnapshot
  eligibleProductIds: Array<string>
  catalog: Array<ShopProduct>
  purchases: Array<PurchaseRecord>
}

const requireUser = Effect.fn("Shop.requireUser")(function* (
  registered = false
) {
  const session = yield* ShopSession
  const user = yield* session.current
  if (!user) return yield* ShopInputError.make({ message: "Unauthorized" })
  if (registered && user.isAnonymous)
    return yield* ShopInputError.make({
      message: "Create an account before purchasing.",
    })
  return user
})

export const loadShopState = Effect.fn("Shop.loadShopState")(function* () {
  const user = yield* requireUser()
  const profile = yield* ensureCustomerProfile(user.id)
  const rankState = profile.minecraftUuid
    ? yield* getRankStateByUuid(profile.minecraftUuid)
    : { currentTier: null, activeUltra: null, groups: [] }
  const purchases = profile.stripeCustomerId
    ? yield* listCustomerPurchases(profile.stripeCustomerId)
    : []
  return {
    profile,
    rankState,
    eligibleProductIds: profile.minecraftUuid
      ? getEligibleProducts(rankState).map((product) => product.id)
      : [],
    catalog: shopCatalog,
    purchases,
  } satisfies ShopStatePayload
})

export const saveShopProfile = Effect.fn("Shop.saveShopProfile")(function* (
  minecraftUsername: string
) {
  const user = yield* requireUser()
  const lookup = yield* resolveMinecraftUsername(minecraftUsername).pipe(
    Effect.mapError(() =>
      ShopInputError.make({
        message:
          "Could not verify that Minecraft username right now. Try again shortly.",
      })
    )
  )
  if (!lookup?.found || !lookup.uuid)
    return yield* ShopInputError.make({
      message: "That Minecraft username could not be found on the server.",
    })
  return yield* updateCustomerProfile({
    minecraftUsername: lookup.username ?? minecraftUsername,
    minecraftUuid: lookup.uuid,
    userId: user.id,
  })
})

export const beginShopCheckout = Effect.fn("Shop.beginShopCheckout")(function* (
  { productId, expectedUuid }: typeof startCheckoutSchema.Type,
  request: Request
) {
  const user = yield* requireUser(true)
  const profile = yield* getCustomerProfile(user.id)
  if (!profile.minecraftUsername || !profile.minecraftUuid)
    return yield* ShopInputError.make({
      message: "Link your Minecraft username before checkout.",
    })
  if (expectedUuid !== profile.minecraftUuid)
    return yield* ShopInputError.make({
      message: "Your linked player changed. Check the player before buying.",
    })
  const rankState = yield* getRankStateByUuid(profile.minecraftUuid)
  const product = yield* requireEligibleProduct(productId, rankState)
  return yield* createCheckoutSession({
    product,
    request,
    user,
    uuid: profile.minecraftUuid,
    username: profile.minecraftUsername,
  })
})

export const openShopBillingPortal = Effect.fn("Shop.openShopBillingPortal")(
  function* (request: Request) {
    const user = yield* requireUser(true)
    return yield* createBillingPortalSession({ request, userId: user.id })
  }
)

export const loadCheckoutStatus = Effect.fn("Shop.loadCheckoutStatus")(
  function* (sessionId: string) {
    const user = yield* requireUser(true)
    return yield* getCheckoutState(user.id, sessionId)
  }
)

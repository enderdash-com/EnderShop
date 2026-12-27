import { and, eq, inArray, ne, sql } from "drizzle-orm"
import { DateTime, Effect, Struct } from "effect"

import { customerProfile, stripeEvent } from "@/lib/server/schema"
import type { CustomerProfile } from "@/lib/shop/types"

import { ShopInputError, databaseOperation } from "./shop-services"

const nowIso = DateTime.now.pipe(Effect.map(DateTime.formatIso))

function mapProfileRow(
  row:
    | {
        minecraftUsername: string | null
        minecraftUuid: string | null
        stripeCustomerId: string | null
        updatedAt: string
      }
    | undefined
): CustomerProfile {
  return {
    minecraftUsername: row?.minecraftUsername ?? null,
    minecraftUuid: row?.minecraftUuid ?? null,
    stripeCustomerId: row?.stripeCustomerId ?? null,
    updatedAt: row?.updatedAt ?? null,
  }
}

export const getCustomerProfile = Effect.fn("ShopStore.getCustomerProfile")(
  function* (userId: string) {
    const [row] = yield* databaseOperation("get-profile", (db) =>
      db
        .select({
          minecraftUsername: customerProfile.minecraftUsername,
          minecraftUuid: customerProfile.minecraftUuid,
          stripeCustomerId: customerProfile.stripeCustomerId,
          updatedAt: customerProfile.updatedAt,
        })
        .from(customerProfile)
        .where(eq(customerProfile.userId, userId))
        .limit(1)
    )

    return mapProfileRow(row)
  }
)

export const ensureCustomerProfile = Effect.fn(
  "ShopStore.ensureCustomerProfile"
)(function* (userId: string) {
  const existing = yield* getCustomerProfile(userId)
  if (existing.updatedAt) {
    return existing
  }

  const timestamp = yield* nowIso

  yield* databaseOperation("create-profile", (db) =>
    db
      .insert(customerProfile)
      .values({
        createdAt: timestamp,
        minecraftUsername: null,
        minecraftUuid: null,
        stripeCustomerId: null,
        updatedAt: timestamp,
        userId,
      })
      .onConflictDoNothing({ target: customerProfile.userId })
  )

  return yield* getCustomerProfile(userId)
}, Effect.uninterruptible)

export const updateCustomerProfile = Effect.fn(
  "ShopStore.updateCustomerProfile"
)(function* (input: {
  minecraftUsername: string
  minecraftUuid: string
  userId: string
}) {
  yield* ensureCustomerProfile(input.userId)

  const conflicts = yield* databaseOperation("find-profile-conflict", (db) =>
    db
      .select({ userId: customerProfile.userId })
      .from(customerProfile)
      .where(
        and(
          eq(customerProfile.minecraftUuid, input.minecraftUuid),
          ne(customerProfile.userId, input.userId)
        )
      )
      .limit(1)
  )

  if (conflicts.length > 0) {
    return yield* ShopInputError.make({
      message:
        "That Minecraft account is already linked to another shop account.",
    })
  }

  const timestamp = yield* nowIso

  yield* databaseOperation("update-profile", (db) =>
    db
      .update(customerProfile)
      .set({
        minecraftUsername: input.minecraftUsername,
        minecraftUuid: input.minecraftUuid,
        updatedAt: timestamp,
      })
      .where(eq(customerProfile.userId, input.userId))
  )

  return yield* getCustomerProfile(input.userId)
}, Effect.uninterruptible)

export const setStripeCustomerId = Effect.fn("ShopStore.setStripeCustomerId")(
  function* (input: { stripeCustomerId: string; userId: string }) {
    yield* ensureCustomerProfile(input.userId)

    const timestamp = yield* nowIso
    yield* databaseOperation("set-stripe-customer", (db) =>
      db
        .update(customerProfile)
        .set({
          stripeCustomerId: input.stripeCustomerId,
          updatedAt: timestamp,
        })
        .where(eq(customerProfile.userId, input.userId))
    )

    return yield* getCustomerProfile(input.userId)
  },
  Effect.uninterruptible
)

export const reassignAnonymousUserData = Effect.fn(
  "ShopStore.reassignAnonymousUserData"
)(function* (input: { newUserId: string; previousUserId: string }) {
  if (input.previousUserId === input.newUserId) return
  const previous = yield* getCustomerProfile(input.previousUserId)

  if (!previous.updatedAt) {
    return
  }

  // D1 batches are atomic. Release the previous UUID and publish the merged
  // profile in the same batch, so the unique UUID index never blocks transfer
  // and a failed publication restores the previous profile.
  const createdAt = previous.updatedAt
  const timestamp = yield* nowIso
  yield* databaseOperation("transfer-profile", (db) =>
    db.batch([
      db
        .delete(customerProfile)
        .where(eq(customerProfile.userId, input.previousUserId)),
      db
        .insert(customerProfile)
        .values({
          userId: input.newUserId,
          createdAt,
          updatedAt: timestamp,
          minecraftUsername: previous.minecraftUsername,
          minecraftUuid: previous.minecraftUuid,
          stripeCustomerId: previous.stripeCustomerId,
        })
        .onConflictDoUpdate({
          target: customerProfile.userId,
          set: {
            minecraftUsername: sql`coalesce(${customerProfile.minecraftUsername}, excluded.minecraft_username)`,
            minecraftUuid: sql`coalesce(${customerProfile.minecraftUuid}, excluded.minecraft_uuid)`,
            stripeCustomerId: sql`coalesce(${customerProfile.stripeCustomerId}, excluded.stripe_customer_id)`,
            updatedAt: timestamp,
          },
        }),
    ])
  )
}, Effect.uninterruptible)

export const recordStripeEvent = Effect.fn("ShopStore.recordStripeEvent")(
  function* (input: { id: string; type: string }) {
    const timestamp = yield* nowIso
    const inserted = yield* databaseOperation("claim-stripe-event", (db) =>
      db
        .insert(stripeEvent)
        .values({
          id: input.id,
          processedAt: timestamp,
          type: input.type,
        })
        .onConflictDoNothing({ target: stripeEvent.id })
        .returning({ id: stripeEvent.id })
    )

    return inserted.length > 0
  }
)

export const forgetStripeEvent = Effect.fn("ShopStore.forgetStripeEvent")(
  function* (id: string) {
    yield* databaseOperation("release-stripe-event", (db) =>
      db.delete(stripeEvent).where(eq(stripeEvent.id, id))
    )
  }
)

// Stripe can send different event IDs for one Checkout Session. Keep the
// session claim in the same ledger as the raw events, under a separate key.
// Only the account attached at checkout can look up the resulting receipt.
const receiptKey = (userId: string, sessionId: string) =>
  `checkout:${userId}:${sessionId}`

const transitions = {
  payment_pending: [],
  payment_failed: ["payment_pending"],
  delivering: ["payment_pending", "payment_failed", "delivery_failed"],
  delivery_failed: ["delivering"],
  delivered: ["delivering"],
} as const

type ReceiptState = keyof typeof transitions

export const recordCheckoutState = Effect.fn("ShopStore.recordCheckoutState")(
  function* (userId: string, sessionId: string, type: ReceiptState) {
    const processedAt = yield* nowIso
    const id = receiptKey(userId, sessionId)
    // An atomic conditional upsert elects one worker, even when two events
    // arrive together. Late payment notices cannot undo a completed delivery.
    const changed = yield* databaseOperation("record-checkout-state", (db) =>
      db
        .insert(stripeEvent)
        .values({ id, type, processedAt })
        .onConflictDoUpdate({
          target: stripeEvent.id,
          set: { type, processedAt },
          setWhere: inArray(stripeEvent.type, [...transitions[type]]),
        })
        .returning({ id: stripeEvent.id })
    )
    return changed.length > 0
  }
)

export const getCheckoutState = Effect.fn("ShopStore.getCheckoutState")(
  function* (userId: string, sessionId: string) {
    const [row] = yield* databaseOperation("read-checkout-state", (db) =>
      db
        .select({ type: stripeEvent.type })
        .from(stripeEvent)
        .where(eq(stripeEvent.id, receiptKey(userId, sessionId)))
    )
    return (
      Struct.keys(transitions).find((state) => state === row?.type) ??
      "unconfirmed"
    )
  }
)

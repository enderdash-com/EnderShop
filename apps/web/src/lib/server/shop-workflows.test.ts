import { expect } from "bun:test"
import assert from "node:assert/strict"

import { eq } from "drizzle-orm"
import { Clock, Deferred, Effect, Exit, Fiber, FiberSet, Latch } from "effect"

import { assertPending, effectDescribe, toPromise } from "@/tests/effect-test"

import {
  ShopFixture,
  ShopWorker,
  asUser,
  unavailableEnderdash,
} from "./fixtures/shop-fixture"
import { customerProfile, user as shopUser } from "./schema"
import {
  ShopDatabase,
  databaseOperation,
  makeShopDatabase,
} from "./shop-services"
import {
  beginShopCheckout,
  loadShopState,
  openShopBillingPortal,
  saveShopProfile,
} from "./shop-workflows"
import {
  getCustomerProfile,
  reassignAnonymousUserData,
  updateCustomerProfile,
} from "./store"

const withFixture = { layer: ShopFixture.layer }

// Each test gets an empty database, so these set up the state that a test needs.
const linkCustomer = saveShopProfile("Player")
const setStripeCustomer = Effect.fn("setStripeCustomer")(function* (
  userId: string,
  stripeCustomerId: string
) {
  const { db } = yield* ShopFixture
  yield* Effect.promise(() =>
    db
      .update(customerProfile)
      .set({ stripeCustomerId })
      .where(eq(customerProfile.userId, userId))
  )
})
const registeredProfile = Effect.gen(function* () {
  const fixture = yield* ShopFixture
  yield* fixture.addUser("registered")
  yield* updateCustomerProfile({
    userId: "registered",
    minecraftUuid: "guest-uuid",
    minecraftUsername: "Guest",
  })
})

effectDescribe("shop workflows", ShopWorker.layer, (it) => {
  it(
    "D1 assigns millisecond timestamps to new users",
    () =>
      Effect.gen(function* () {
        const fixture = yield* ShopFixture
        const start = yield* Clock.currentTimeMillis
        yield* fixture.addUser("timestamp")
        const [row] = yield* Effect.promise(() =>
          fixture.db.select().from(shopUser).where(eq(shopUser.id, "timestamp"))
        )
        const end = yield* Clock.currentTimeMillis
        assert.ok(row)
        for (const date of [row.createdAt, row.updatedAt]) {
          expect(date.getTime()).toBeGreaterThanOrEqual(start - 1)
          expect(date.getTime()).toBeLessThanOrEqual(end + 1)
        }
      }),
    withFixture
  )

  it(
    "anonymous and unauthenticated users cannot start checkout",
    () =>
      Effect.gen(function* () {
        for (const user of [null, { id: "customer", isAnonymous: true }]) {
          const failure = yield* beginShopCheckout(
            { productId: "prime", expectedUuid: "player-uuid" },
            new Request("https://shop.example")
          ).pipe(asUser(user), Effect.flip)
          expect(failure).toMatchObject({
            message: user
              ? "Create an account before purchasing."
              : "Unauthorized",
          })
        }
      }),
    withFixture
  )

  it(
    "profile validation uses verified Minecraft identity and rejects a conflicting account",
    () =>
      Effect.gen(function* () {
        const fixture = yield* ShopFixture
        const profile = yield* saveShopProfile("Player")
        assert.equal(profile.minecraftUuid, "player-uuid")
        yield* fixture.addUser("conflict")
        const failure = yield* Effect.flip(
          updateCustomerProfile({
            userId: "conflict",
            minecraftUsername: "Player",
            minecraftUuid: "player-uuid",
          })
        )
        expect(failure).toMatchObject({
          message:
            "That Minecraft account is already linked to another shop account.",
        })
      }),
    withFixture
  )

  it(
    "rank lookup failure blocks checkout instead of treating the player as rankless",
    () =>
      Effect.gen(function* () {
        const fixture = yield* ShopFixture
        yield* linkCustomer
        let checkouts = 0
        fixture.enderdash.snapshot = () => unavailableEnderdash
        fixture.stripe.checkout = () => {
          checkouts++
          return Effect.succeed({ url: "https://unexpected.example" })
        }
        const failure = yield* Effect.flip(
          beginShopCheckout(
            { productId: "prime", expectedUuid: "player-uuid" },
            new Request("https://shop.example")
          )
        )
        expect(failure).toMatchObject({
          message: "Enderdash is unavailable. Try again shortly.",
        })
        assert.equal(checkouts, 0)
      }),
    withFixture
  )

  it(
    "a player linked in another tab cannot silently replace the checkout recipient",
    () =>
      Effect.gen(function* () {
        const fixture = yield* ShopFixture
        const viewed = yield* linkCustomer
        assert.ok(viewed.minecraftUuid)
        yield* updateCustomerProfile({
          userId: "customer",
          minecraftUsername: "OtherPlayer",
          minecraftUuid: "other-uuid",
        })
        let checkouts = 0
        fixture.stripe.checkout = () => {
          checkouts++
          return Effect.succeed({ url: "https://checkout.example/session" })
        }
        const failure = yield* Effect.flip(
          beginShopCheckout(
            { productId: "prime", expectedUuid: viewed.minecraftUuid },
            new Request("https://shop.example")
          )
        )
        assert.equal(checkouts, 0)
        assert.equal(failure._tag, "ShopInputError")
      }),
    withFixture
  )

  it(
    "checkout composes rank eligibility and product metadata before a single Stripe mutation",
    () =>
      Effect.gen(function* () {
        const fixture = yield* ShopFixture
        yield* linkCustomer
        const inputs: Array<Parameters<typeof fixture.stripe.checkout>[0]> = []
        fixture.stripe.checkout = (input) => {
          inputs.push(input)
          return Effect.succeed({ url: "https://checkout.example/session" })
        }
        const session = yield* beginShopCheckout(
          { productId: "prime", expectedUuid: "player-uuid" },
          new Request("https://shop.example")
        )
        assert.deepEqual(session, { url: "https://checkout.example/session" })
        assert.equal(inputs.length, 1)
        const [input] = inputs
        assert.ok(input)
        assert.equal(input.mode, "payment")
        assert.equal(input.customer_creation, "always")
        assert.deepEqual(input.metadata, {
          minecraftUsername: "Player",
          minecraftUuid: "player-uuid",
          productId: "prime",
          productKind: "base_rank",
          tier: "prime",
          userId: "customer",
        })
        assert.equal(
          input.success_url,
          "https://shop.example/checkout/success?session_id={CHECKOUT_SESSION_ID}"
        )
      }),
    withFixture
  )

  it(
    "billing rejects an account with no linked Stripe customer",
    () =>
      Effect.gen(function* () {
        yield* linkCustomer
        const failure = yield* Effect.flip(
          openShopBillingPortal(new Request("https://shop.example"))
        )
        expect(failure).toMatchObject({
          message: "No billing account is linked to your account yet.",
        })
      }),
    withFixture
  )

  it(
    "shop state keeps independent request users isolated",
    () =>
      Effect.gen(function* () {
        const fixture = yield* ShopFixture
        yield* linkCustomer
        yield* fixture.addUser("other")
        yield* saveShopProfile("Other").pipe(
          asUser({ id: "other" }),
          Effect.provideService(ShopDatabase, fixture.database),
          Effect.catchTag("ShopInputError", () => Effect.void)
        )
        const [first, second] = yield* Effect.all(
          [
            loadShopState().pipe(asUser({ id: "customer" })),
            loadShopState().pipe(asUser({ id: "other" })),
          ],
          { concurrency: "unbounded" }
        )
        assert.equal(first.profile.minecraftUuid, "player-uuid")
        assert.equal(second.profile.minecraftUuid, null)
      }),
    withFixture
  )

  it(
    "anonymous profile transfer moves a unique UUID atomically and preserves target values",
    () =>
      Effect.gen(function* () {
        const fixture = yield* ShopFixture
        yield* fixture.addUser("guest")
        yield* fixture.addUser("registered")
        yield* updateCustomerProfile({
          userId: "guest",
          minecraftUuid: "guest-uuid",
          minecraftUsername: "Guest",
        })
        yield* reassignAnonymousUserData({
          previousUserId: "guest",
          newUserId: "registered",
        })
        const registered = yield* getCustomerProfile("registered")
        const guest = yield* getCustomerProfile("guest")
        assert.equal(registered.minecraftUuid, "guest-uuid")
        assert.equal(guest.updatedAt, null)
        yield* reassignAnonymousUserData({
          previousUserId: "registered",
          newUserId: "registered",
        })
        const unchanged = yield* getCustomerProfile("registered")
        assert.equal(unchanged.minecraftUuid, "guest-uuid")
      }),
    withFixture
  )

  it(
    "failed profile transfer rolls back deletion of the previous profile",
    () =>
      Effect.gen(function* () {
        yield* registeredProfile
        const failure = yield* Effect.flip(
          reassignAnonymousUserData({
            previousUserId: "registered",
            newUserId: "missing-user",
          })
        )
        expect(failure).toMatchObject({
          message: "Shop storage is unavailable. Try again shortly.",
        })
        const registered = yield* getCustomerProfile("registered")
        assert.equal(registered.minecraftUuid, "guest-uuid")
      }),
    withFixture
  )

  it(
    "a submitted D1 operation settles before cancellation returns",
    () =>
      Effect.gen(function* () {
        const fixture = yield* ShopFixture
        const started = yield* Latch.make()
        const submit = yield* FiberSet.makeRuntime()
        const written = yield* Deferred.make<string>()
        const database = makeShopDatabase(Effect.succeed(fixture.db))
        // D1 operations return Promises, so the fake runs the wait for the test's result here.
        const fiber = yield* databaseOperation("delayed-write", () => {
          submit(started.open)
          return Deferred.await(written).pipe(toPromise)
        }).pipe(Effect.provideService(ShopDatabase, database), Effect.forkChild)
        yield* started.await
        const interruption = yield* fiber.pipe(
          Fiber.interrupt,
          Effect.forkChild
        )
        yield* Effect.yieldNow
        assertPending(fiber)
        yield* Deferred.succeed(written, "written")
        yield* Fiber.join(interruption)
        const exit = yield* Fiber.await(fiber)
        assert.equal(Exit.isFailure(exit), true)
      }),
    withFixture
  )

  it(
    "missing profiles keep their public null shape",
    () =>
      Effect.gen(function* () {
        const { db } = yield* ShopFixture
        const profile = yield* getCustomerProfile("missing")
        assert.deepEqual(profile, {
          minecraftUsername: null,
          minecraftUuid: null,
          stripeCustomerId: null,
          updatedAt: null,
        })
        const rows = yield* Effect.promise(() =>
          db
            .select()
            .from(customerProfile)
            .where(eq(customerProfile.userId, "missing"))
        )
        assert.equal(rows.length, 0)
      }),
    withFixture
  )

  it(
    "profile transfer preserves an existing identity and fills a missing Stripe customer",
    () =>
      Effect.gen(function* () {
        const fixture = yield* ShopFixture
        yield* registeredProfile
        yield* fixture.addUser("second-guest")
        yield* updateCustomerProfile({
          userId: "second-guest",
          minecraftUuid: "second-uuid",
          minecraftUsername: "Second",
        })
        yield* setStripeCustomer("second-guest", "cus_second")
        yield* reassignAnonymousUserData({
          previousUserId: "second-guest",
          newUserId: "registered",
        })
        const target = yield* getCustomerProfile("registered")
        assert.equal(target.minecraftUuid, "guest-uuid")
        assert.equal(target.minecraftUsername, "Guest")
        assert.equal(target.stripeCustomerId, "cus_second")
        const previous = yield* getCustomerProfile("second-guest")
        assert.equal(previous.updatedAt, null)
      }),
    withFixture
  )

  it(
    "subscription checkout retains Stripe subscription metadata and existing customer",
    () =>
      Effect.gen(function* () {
        const fixture = yield* ShopFixture
        yield* linkCustomer
        yield* setStripeCustomer("customer", "cus_customer")
        const inputs: Array<Parameters<typeof fixture.stripe.checkout>[0]> = []
        fixture.enderdash.snapshot = () =>
          Effect.succeed({
            found: true,
            user: {
              uuid: "player-uuid",
              primary_group: "prime",
              groups: [{ name: "prime" }],
            },
          })
        fixture.stripe.checkout = (input) => {
          inputs.push(input)
          return Effect.succeed({
            url: "https://checkout.example/subscription",
          })
        }
        yield* beginShopCheckout(
          { productId: "prime_ultra", expectedUuid: "player-uuid" },
          new Request("https://shop.example")
        )
        const [input] = inputs
        assert.ok(input)
        assert.equal(input.mode, "subscription")
        assert.equal(input.customer, "cus_customer")
        assert.equal(input.customer_email, undefined)
        assert.deepEqual(input.subscription_data?.metadata, input.metadata)
      }),
    withFixture
  )

  it(
    "first subscription lets Stripe create its customer in subscription mode",
    () =>
      Effect.gen(function* () {
        const fixture = yield* ShopFixture
        yield* linkCustomer
        fixture.enderdash.snapshot = () =>
          Effect.succeed({
            found: true,
            user: {
              uuid: "player-uuid",
              primary_group: "prime",
              groups: [{ name: "prime" }],
            },
          })
        const inputs: Array<Parameters<typeof fixture.stripe.checkout>[0]> = []
        fixture.stripe.checkout = (input) => {
          inputs.push(input)
          return Effect.succeed({
            url: "https://checkout.example/subscription",
          })
        }
        yield* beginShopCheckout(
          { productId: "prime_ultra", expectedUuid: "player-uuid" },
          new Request("https://shop.example")
        )
        const [input] = inputs
        assert.ok(input)
        assert.equal(input.mode, "subscription")
        assert.equal(input.customer, undefined)
        assert.equal(input.customer_creation, undefined)
        assert.equal(input.customer_email, "customer@example.test")
      }),
    withFixture
  )

  it(
    "billing portal uses the linked Stripe customer and current request origin",
    () =>
      Effect.gen(function* () {
        const fixture = yield* ShopFixture
        yield* linkCustomer
        yield* setStripeCustomer("customer", "cus_customer")
        const inputs: Array<Parameters<typeof fixture.stripe.portal>[0]> = []
        fixture.stripe.portal = (input) => {
          inputs.push(input)
          return Effect.succeed({ url: "https://billing.example/portal" })
        }
        const portal = yield* openShopBillingPortal(
          new Request("https://shop.example/account")
        )
        assert.deepEqual(portal, { url: "https://billing.example/portal" })
        assert.deepEqual(inputs, [
          { customer: "cus_customer", return_url: "https://shop.example/" },
        ])
      }),
    withFixture
  )
})

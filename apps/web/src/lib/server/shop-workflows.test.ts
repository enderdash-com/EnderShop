import { expect } from "bun:test"
import assert from "node:assert/strict"
import { after, before } from "node:test"

import { eq } from "drizzle-orm"
import { Effect, Exit, Fiber, Layer } from "effect"

import { effectTest } from "@/tests/effect-test"

import { shopFixture, unavailableEnderdash } from "./fixtures/shop-fixture"
import { customerProfile } from "./schema"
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

let fixture: Effect.Success<ReturnType<typeof shopFixture>>
before(async () => {
  fixture = await Effect.runPromise(shopFixture())
  await Effect.runPromise(fixture.addUser("customer"))
})
after(async () => fixture.worker.dispose())
// The fixture exists only after `before` runs, so build its layer per test.
const withFixture = { layer: Layer.suspend(() => fixture.layer()) }

effectTest("anonymous and unauthenticated users cannot start checkout", () =>
  Effect.gen(function* () {
    for (const user of [null, { id: "customer", isAnonymous: true }]) {
      const failure = yield* beginShopCheckout(
        "prime",
        new Request("https://shop.example")
      ).pipe(Effect.provide(fixture.layer(user)), Effect.flip)
      expect(failure).toMatchObject({
        message: user ? "Create an account before purchasing." : "Unauthorized",
      })
    }
  })
)

effectTest(
  "profile validation uses verified Minecraft identity and rejects a conflicting account",
  () =>
    Effect.gen(function* () {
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

effectTest(
  "rank lookup failure blocks checkout instead of treating the player as rankless",
  () => {
    const original = fixture.enderdash.snapshot
    let checkouts = 0
    const checkout = fixture.stripe.checkout
    fixture.enderdash.snapshot = () => unavailableEnderdash
    fixture.stripe.checkout = () => {
      checkouts++
      return Effect.succeed({ url: "https://unexpected.example" })
    }
    return Effect.gen(function* () {
      const failure = yield* Effect.flip(
        beginShopCheckout("prime", new Request("https://shop.example"))
      )
      expect(failure).toMatchObject({
        message: "Enderdash is unavailable. Try again shortly.",
      })
      assert.equal(checkouts, 0)
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          fixture.enderdash.snapshot = original
          fixture.stripe.checkout = checkout
        })
      )
    )
  },
  withFixture
)

effectTest(
  "checkout composes rank eligibility and product metadata before a single Stripe mutation",
  () => {
    const original = fixture.stripe.checkout
    const inputs: Array<Parameters<typeof original>[0]> = []
    fixture.stripe.checkout = (input) => {
      inputs.push(input)
      return Effect.succeed({ url: "https://checkout.example/session" })
    }
    return Effect.gen(function* () {
      const session = yield* beginShopCheckout(
        "prime",
        new Request("https://shop.example")
      )
      assert.deepEqual(session, { url: "https://checkout.example/session" })
      assert.equal(inputs.length, 1)
      const [input] = inputs
      assert.ok(input)
      assert.equal(input.mode, "payment")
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
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          fixture.stripe.checkout = original
        })
      )
    )
  },
  withFixture
)

effectTest(
  "billing rejects an account with no linked Stripe customer",
  () =>
    Effect.gen(function* () {
      const failure = yield* Effect.flip(
        openShopBillingPortal(new Request("https://shop.example"))
      )
      expect(failure).toMatchObject({
        message: "No billing account is linked to your account yet.",
      })
    }),
  withFixture
)

effectTest("shop state keeps independent request users isolated", () =>
  Effect.gen(function* () {
    yield* fixture.addUser("other")
    yield* saveShopProfile("Other").pipe(
      Effect.provide(fixture.layer({ id: "other" })),
      Effect.provideService(ShopDatabase, fixture.database),
      Effect.catchTag("ShopInputError", () => Effect.void)
    )
    const [first, second] = yield* Effect.all(
      [
        loadShopState().pipe(Effect.provide(fixture.layer({ id: "customer" }))),
        loadShopState().pipe(Effect.provide(fixture.layer({ id: "other" }))),
      ],
      { concurrency: "unbounded" }
    )
    assert.equal(first.profile.minecraftUuid, "player-uuid")
    assert.equal(second.profile.minecraftUuid, null)
  })
)

effectTest(
  "anonymous profile transfer moves a unique UUID atomically and preserves target values",
  () =>
    Effect.gen(function* () {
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

effectTest(
  "failed profile transfer rolls back deletion of the previous profile",
  () =>
    Effect.gen(function* () {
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

effectTest("a submitted D1 operation settles before cancellation returns", () =>
  Effect.gen(function* () {
    let start!: () => void
    let finish!: () => void
    const started = new Promise<void>((resolve) => {
      start = resolve
    })
    const pending = new Promise<string>((resolve) => {
      finish = () => {
        resolve("written")
      }
    })
    const database = makeShopDatabase(() => fixture.db)
    const fiber = yield* databaseOperation("delayed-write", () => {
      start()
      return pending
    }).pipe(Effect.provideService(ShopDatabase, database), Effect.forkChild)
    yield* Effect.promise(() => started)
    const interruption = yield* fiber.pipe(Fiber.interrupt, Effect.forkChild)
    yield* Effect.yieldNow
    assert.equal(fiber.pollUnsafe(), undefined)
    finish()
    yield* Fiber.join(interruption)
    const exit = yield* Fiber.await(fiber)
    assert.equal(Exit.isFailure(exit), true)
  })
)

effectTest(
  "missing profiles keep their public null shape",
  () =>
    Effect.gen(function* () {
      const profile = yield* getCustomerProfile("missing")
      assert.deepEqual(profile, {
        minecraftUsername: null,
        minecraftUuid: null,
        stripeCustomerId: null,
        updatedAt: null,
      })
      const rows = yield* Effect.promise(() =>
        fixture.db
          .select()
          .from(customerProfile)
          .where(eq(customerProfile.userId, "missing"))
      )
      assert.equal(rows.length, 0)
    }),
  withFixture
)

effectTest(
  "profile transfer preserves an existing identity and fills a missing Stripe customer",
  () =>
    Effect.gen(function* () {
      yield* fixture.addUser("second-guest")
      yield* updateCustomerProfile({
        userId: "second-guest",
        minecraftUuid: "second-uuid",
        minecraftUsername: "Second",
      })
      yield* Effect.promise(() =>
        fixture.db
          .update(customerProfile)
          .set({ stripeCustomerId: "cus_second" })
          .where(eq(customerProfile.userId, "second-guest"))
      )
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

effectTest(
  "subscription checkout retains Stripe subscription metadata and existing customer",
  () =>
    Effect.gen(function* () {
      yield* Effect.promise(() =>
        fixture.db
          .update(customerProfile)
          .set({ stripeCustomerId: "cus_customer" })
          .where(eq(customerProfile.userId, "customer"))
      )
      const oldSnapshot = fixture.enderdash.snapshot
      const oldCheckout = fixture.stripe.checkout
      const inputs: Array<Parameters<typeof oldCheckout>[0]> = []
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
        return Effect.succeed({ url: "https://checkout.example/subscription" })
      }
      yield* Effect.gen(function* () {
        yield* beginShopCheckout(
          "prime_ultra",
          new Request("https://shop.example")
        )
        const [input] = inputs
        assert.ok(input)
        assert.equal(input.mode, "subscription")
        assert.equal(input.customer, "cus_customer")
        assert.equal(input.customer_email, undefined)
        assert.deepEqual(input.subscription_data?.metadata, input.metadata)
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            fixture.enderdash.snapshot = oldSnapshot
            fixture.stripe.checkout = oldCheckout
          })
        )
      )
    }),
  withFixture
)

effectTest(
  "billing portal uses the linked Stripe customer and current request origin",
  () => {
    const original = fixture.stripe.portal
    const inputs: Array<Parameters<typeof original>[0]> = []
    fixture.stripe.portal = (input) => {
      inputs.push(input)
      return Effect.succeed({ url: "https://billing.example/portal" })
    }
    return Effect.gen(function* () {
      const portal = yield* openShopBillingPortal(
        new Request("https://shop.example/account")
      )
      assert.deepEqual(portal, { url: "https://billing.example/portal" })
      assert.deepEqual(inputs, [
        { customer: "cus_customer", return_url: "https://shop.example/" },
      ])
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          fixture.stripe.portal = original
        })
      )
    )
  },
  withFixture
)

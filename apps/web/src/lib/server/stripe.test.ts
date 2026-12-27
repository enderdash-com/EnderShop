import { expect } from "bun:test"
import assert from "node:assert/strict"

import { eq } from "drizzle-orm"
import { Cause, Effect, Exit, Fiber, Latch, Result, Schema } from "effect"

import { assertPending, effectDescribe } from "@/tests/effect-test"

import { EnderdashError } from "./enderdash"
import {
  ShopFixture,
  ShopWorker,
  asUser,
  checkoutEvent,
  stripeEvent,
} from "./fixtures/shop-fixture"
import { stripeEvent as stripeEventTable } from "./schema"
import {
  ShopConfigurationError,
  ShopDatabase,
  ShopSettings,
  ShopStoreError,
} from "./shop-services"
import { loadCheckoutStatus } from "./shop-workflows"
import { getCustomerProfile } from "./store"
import {
  handleStripeWebhook,
  processStripeEvent,
  listCustomerPurchases,
  webhookFailureFields,
} from "./stripe"
import {
  StripeOperationError,
  StripeGateway,
  makeStripeGateway,
} from "./stripe-gateway"

const withFixture = { layer: ShopFixture.layer }
const marker = Effect.fn("marker")(function* (id: string) {
  const { db } = yield* ShopFixture
  return yield* Effect.promise(() =>
    db.select().from(stripeEventTable).where(eq(stripeEventTable.id, id))
  )
})
const command = <Input extends object>(input: Input) => ({
  ...input,
  requestId: "request",
  commandResult: 1,
  error: null,
  success: true,
})

function subscription(id = "sub_ultra") {
  return {
    id,
    metadata: {
      productKind: "ultra_subscription",
      tier: "prime",
      minecraftUuid: "player-uuid",
      minecraftUsername: "Player",
    },
    status: "active" as const,
    created: 100,
    items: { data: [] },
  }
}

effectDescribe("Stripe webhooks", ShopWorker.layer, (it) => {
  it(
    "checkout webhooks link the customer, cancel old subscriptions, revoke, then grant",
    () =>
      Effect.gen(function* () {
        const fixture = yield* ShopFixture
        const calls: Array<string> = []
        fixture.stripe.subscriptions = () =>
          Effect.gen(function* () {
            const profile = yield* getCustomerProfile("customer").pipe(
              Effect.provideService(ShopDatabase, fixture.database),
              Effect.mapError((cause) =>
                StripeOperationError.make({
                  operation: "load subscription profile",
                  cause,
                })
              )
            )
            assert.equal(profile.stripeCustomerId, "cus_test")
            return [subscription()]
          })
        fixture.stripe.cancel = (id) =>
          Effect.sync(() => {
            calls.push(`cancel:${id}`)
          })
        fixture.enderdash.execute = (input) =>
          Effect.sync(() => {
            calls.push(input.command)
            return command(input)
          })
        const event = yield* checkoutEvent()
        const first = yield* processStripeEvent(event)
        assert.deepEqual(first, { received: true })
        assert.deepEqual(calls, [
          "cancel:sub_ultra",
          "lp user player-uuid parent remove prime_ultra",
          "lp user player-uuid parent set elite",
        ])
        const replay = yield* processStripeEvent(event)
        assert.deepEqual(replay, { received: true, replay: true })
        assert.equal(calls.length, 3)
        const markers = yield* marker(event.id)
        assert.equal(markers.length, 1)
      }),
    withFixture
  )

  it(
    "a completed checkout with delayed payment waits before changing a rank or subscription",
    () =>
      Effect.gen(function* () {
        const fixture = yield* ShopFixture
        const actions: Array<string> = []
        fixture.stripe.subscriptions = () =>
          Effect.sync(() => {
            actions.push("subscriptions")
            return []
          })
        fixture.enderdash.execute = (input) =>
          Effect.sync(() => {
            actions.push(input.command)
            return command(input)
          })
        const pending = yield* checkoutEvent("evt_pending", {
          payment: "unpaid",
        })
        const unconfirmed = yield* loadCheckoutStatus("cs_test")
        assert.equal(unconfirmed, "unconfirmed")
        yield* processStripeEvent(pending)
        const paymentPending = yield* loadCheckoutStatus("cs_test")
        assert.equal(paymentPending, "payment_pending")
        assert.deepEqual(actions, [])
        const profile = yield* getCustomerProfile("customer")
        assert.equal(profile.stripeCustomerId, null)
        const paid = yield* checkoutEvent("evt_paid", {
          type: "checkout.session.async_payment_succeeded",
        })
        yield* processStripeEvent(paid)
        const delivered = yield* loadCheckoutStatus("cs_test")
        assert.equal(delivered, "delivered")
        yield* processStripeEvent(pending)
        yield* processStripeEvent(paid)
        assert.deepEqual(actions, [
          "subscriptions",
          "lp user player-uuid parent set elite",
        ])
      }),
    withFixture
  )

  it(
    "distinct event IDs for the same checkout only grant a rank once",
    () =>
      Effect.gen(function* () {
        const fixture = yield* ShopFixture
        const actions: Array<string> = []
        fixture.enderdash.execute = (input) =>
          Effect.sync(() => {
            actions.push(input.command)
            return command(input)
          })
        const events = yield* Effect.all(
          [checkoutEvent("evt_first"), checkoutEvent("evt_second")],
          { concurrency: 2 }
        )
        yield* Effect.forEach(events, processStripeEvent, { concurrency: 2 })
        assert.deepEqual(actions, ["lp user player-uuid parent set elite"])
      }),
    withFixture
  )

  it(
    "incomplete, expired and mismatched checkouts do not update a customer",
    () =>
      Effect.gen(function* () {
        for (const invalid of [
          { status: "expired" },
          { status: "open" },
          { reference: "somebody-else" },
        ] as const) {
          const event = yield* checkoutEvent(undefined, invalid)
          yield* processStripeEvent(event)
          const profile = yield* getCustomerProfile("customer")
          assert.equal(profile.stripeCustomerId, null)
        }
      }),
    withFixture
  )

  it(
    "a failed payment stays failed when an older unpaid event arrives",
    () =>
      Effect.gen(function* () {
        const fixture = yield* ShopFixture
        fixture.enderdash.execute = () =>
          assert.fail("Unpaid checkout sent a command")
        const failed = yield* checkoutEvent("evt_failed", {
          type: "checkout.session.async_payment_failed",
          payment: "unpaid",
        })
        const late = yield* checkoutEvent("evt_late", { payment: "unpaid" })
        yield* processStripeEvent(failed)
        yield* processStripeEvent(late)
        const paymentFailed = yield* loadCheckoutStatus("cs_test")
        assert.equal(paymentFailed, "payment_failed")
        const otherAccount = yield* loadCheckoutStatus("cs_test").pipe(
          asUser({ id: "other" })
        )
        assert.equal(otherAccount, "unconfirmed")
        const denied = yield* loadCheckoutStatus("cs_test").pipe(
          asUser(null),
          Effect.flip
        )
        assert.equal(denied._tag, "ShopInputError")
      }),
    withFixture
  )

  it(
    "a completed free checkout is delivered and late payment notices cannot undo it",
    () =>
      Effect.gen(function* () {
        const fixture = yield* ShopFixture
        const actions: Array<string> = []
        fixture.enderdash.execute = (input) =>
          Effect.sync(() => {
            actions.push(input.command)
            return command(input)
          })
        const free = yield* checkoutEvent("evt_free", {
          payment: "no_payment_required",
        })
        const late = yield* checkoutEvent("evt_old", {
          type: "checkout.session.async_payment_failed",
          payment: "unpaid",
        })
        yield* processStripeEvent(free)
        yield* processStripeEvent(late)
        const delivered = yield* loadCheckoutStatus("cs_test")
        assert.equal(delivered, "delivered")
        const otherCheckout = yield* loadCheckoutStatus("cs_different")
        assert.equal(otherCheckout, "unconfirmed")
        assert.deepEqual(actions, ["lp user player-uuid parent set elite"])
      }),
    withFixture
  )

  it(
    "purchase history never describes an unpaid session as complete",
    () =>
      Effect.gen(function* () {
        const fixture = yield* ShopFixture
        const session = {
          id: "cs_test",
          status: "complete",
          customer: "cus_test",
          payment_status: "unpaid",
          amount_total: 550,
          currency: "usd",
          metadata: { productId: "elite" },
          created: 1_712_300_000,
        } as const
        fixture.stripe.sessions = () =>
          Effect.succeed([
            session,
            { ...session, id: "cs_open", status: "open" },
            {
              ...session,
              id: "cs_paid",
              payment_status: "paid",
              created: 1_712_200_000,
            },
          ])
        const purchases = yield* listCustomerPurchases("cus_test")
        assert.deepEqual(
          purchases.map((item) => item.status),
          ["unpaid", "paid"]
        )
      }),
    withFixture
  )

  it(
    "failed fulfillment releases its marker so Stripe can replay the event",
    () =>
      Effect.gen(function* () {
        const fixture = yield* ShopFixture
        const original = fixture.enderdash.execute
        fixture.enderdash.execute = () =>
          Effect.fail(
            EnderdashError.make({
              operation: "executeConsoleCommand",
              reason: "transport",
              uncertain: true,
              message: "lost acknowledgement",
            })
          )
        const event = yield* checkoutEvent()
        const failed = yield* processStripeEvent(event).pipe(Effect.result)
        assert.ok(Result.isFailure(failed))
        assert.equal(failed.failure._tag, "WebhookProcessingError")
        assert.deepEqual(webhookFailureFields(failed.failure), {
          eventId: event.id,
          stage: "fulfillment",
          marker: "released",
          category: "failure",
          completedCommands: 0,
          uncertain: true,
        })
        const released = yield* marker(event.id)
        assert.equal(released.length, 0)
        const deliveryFailed = yield* loadCheckoutStatus("cs_test")
        assert.equal(deliveryFailed, "delivery_failed")
        fixture.enderdash.execute = original
        const replayed = yield* processStripeEvent(event)
        assert.deepEqual(replayed, { received: true })
        const claimed = yield* marker(event.id)
        assert.equal(claimed.length, 1)
        const delivered = yield* loadCheckoutStatus("cs_test")
        assert.equal(delivered, "delivered")
      }),
    withFixture
  )

  it(
    "a lost receipt write keeps the delivery claim across Stripe retries",
    () =>
      Effect.gen(function* () {
        const fixture = yield* ShopFixture
        let sent = 0
        fixture.enderdash.execute = (input) =>
          Effect.sync(() => {
            sent++
            return command(input)
          })
        const event = yield* checkoutEvent()
        const failed = yield* processStripeEvent(event).pipe(
          Effect.provideService(ShopDatabase, {
            run: (operation, execute) =>
              sent > 0 && operation === "record-checkout-state"
                ? Effect.fail(
                    ShopStoreError.make({ operation, cause: "unavailable" })
                  )
                : fixture.database.run(operation, execute),
          }),
          Effect.result
        )
        assert.ok(Result.isFailure(failed))
        assert.equal(failed.failure._tag, "WebhookProcessingError")
        assert.equal(sent, 1)
        const released = yield* marker(event.id)
        assert.equal(released.length, 0)
        yield* processStripeEvent(event)
        const another = yield* checkoutEvent("evt_another")
        yield* processStripeEvent(another)
        assert.equal(sent, 1)
        const status = yield* loadCheckoutStatus("cs_test")
        assert.equal(status, "delivering")
      }),
    withFixture
  )

  it(
    "cancellation after event claim waits for submitted fulfillment and retains its marker",
    () =>
      Effect.gen(function* () {
        const started = yield* Latch.make()
        const release = yield* Latch.make()
        // Release a held command when the test fails early, so its fiber can finish.
        yield* Effect.addFinalizer(() => release.open)
        const fixture = yield* ShopFixture
        let commands = 0
        fixture.enderdash.execute = (input) =>
          Effect.gen(function* () {
            commands++
            yield* started.open
            yield* release.await
            return command(input)
          })
        const event = yield* checkoutEvent()
        const fiber = yield* Effect.forkChild(processStripeEvent(event))
        yield* started.await
        const delivering = yield* loadCheckoutStatus("cs_test")
        assert.equal(delivering, "delivering")
        const interruption = yield* fiber.pipe(
          Fiber.interrupt,
          Effect.forkChild
        )
        yield* Effect.yieldNow
        assertPending(fiber)
        yield* release.open
        yield* Fiber.join(interruption)
        const exit = yield* Fiber.await(fiber)
        assert.equal(Exit.isFailure(exit), true)
        assert.equal(commands, 1)
        const markers = yield* marker(event.id)
        assert.equal(markers.length, 1)
        const replay = yield* processStripeEvent(event)
        assert.deepEqual(replay, { received: true, replay: true })
        assert.equal(commands, 1)
      }),
    withFixture
  )

  it(
    "signature failures return 400 without claiming an event",
    () =>
      Effect.gen(function* () {
        const { db } = yield* ShopFixture
        const previousMarkers = yield* Effect.promise(() =>
          db.select().from(stripeEventTable)
        )
        const request = new Request("https://shop.example/api/stripe/webhook", {
          method: "POST",
          body: "{}",
          headers: { "stripe-signature": "invalid" },
        })
        const response = yield* handleStripeWebhook(request).pipe(
          Effect.provideServiceEffect(StripeGateway, makeStripeGateway())
        )
        assert.equal(response.status, 400)
        const body: unknown = yield* Effect.tryPromise({
          try: () => response.json(),
          catch: (cause) =>
            new Cause.UnknownError(cause, "Failed to read json in test"),
        })
        assert.equal(typeof body, "object")
        const markers = yield* Effect.promise(() =>
          db.select().from(stripeEventTable)
        )
        assert.deepEqual(markers, previousMarkers)
      }),
    withFixture
  )

  it(
    "unrelated and incomplete events are acknowledged and deduplicated",
    () =>
      Effect.gen(function* () {
        const events = yield* Effect.all(
          [
            stripeEvent("checkout.session.completed", { metadata: {} }),
            stripeEvent("customer.subscription.deleted", {
              ...subscription(),
              metadata: {
                productKind: "ultra_subscription",
                tier: "invalid",
                minecraftUuid: "uuid",
                minecraftUsername: "Player",
              },
            }),
            stripeEvent("customer.created", { id: "cus_ignored" }),
          ],
          { concurrency: "unbounded" }
        )
        for (const event of events) {
          const first = yield* processStripeEvent(event)
          const replay = yield* processStripeEvent(event)
          assert.deepEqual(first, { received: true })
          assert.deepEqual(replay, { received: true, replay: true })
        }
      }),
    withFixture
  )

  it(
    "failed claim release retains both the processing and cleanup failure",
    () =>
      Effect.gen(function* () {
        const fixture = yield* ShopFixture
        fixture.enderdash.execute = () =>
          Effect.fail(
            EnderdashError.make({
              operation: "execute",
              reason: "rejected",
              message: "offline",
            })
          )
        const database = {
          run: <TValue>(
            operation: string,
            execute: Parameters<typeof fixture.database.run<TValue>>[1]
          ) =>
            operation === "release-stripe-event"
              ? Effect.fail(
                  ShopStoreError.make({ operation, cause: "unavailable" })
                )
              : fixture.database.run(operation, execute),
        }
        const event = yield* checkoutEvent()
        const outcome = yield* processStripeEvent(event).pipe(
          Effect.provideService(ShopDatabase, database),
          Effect.result
        )
        assert.ok(Result.isFailure(outcome))
        assert.equal(outcome.failure._tag, "WebhookProcessingError")
        assert.ok(Schema.is(ShopStoreError)(outcome.failure.releaseFailure))
        const markers = yield* marker(event.id)
        assert.equal(markers.length, 1)
      }),
    withFixture
  )

  it(
    "missing webhook configuration is an operational failure rather than a signature rejection",
    () =>
      Effect.gen(function* () {
        const failure = yield* handleStripeWebhook(
          new Request("https://shop.example", { method: "POST", body: "{}" })
        ).pipe(
          Effect.provideServiceEffect(StripeGateway, makeStripeGateway()),
          Effect.provideService(ShopSettings, {
            require: (binding) =>
              Effect.fail(
                ShopConfigurationError.make({
                  binding,
                  cause: new Error("configuration unavailable"),
                })
              ),
          }),
          Effect.flip
        )
        expect(failure).toMatchObject({
          _tag: "ShopConfigurationError",
          binding: "STRIPE_SECRET_KEY",
        })
      }),
    withFixture
  )

  it(
    "subscription termination statuses revoke perks while active subscriptions retain them",
    () =>
      Effect.gen(function* () {
        const fixture = yield* ShopFixture
        const commands: Array<string> = []
        fixture.enderdash.execute = (input) =>
          Effect.sync(() => {
            commands.push(input.command)
            return command(input)
          })
        for (const status of [
          "canceled",
          "incomplete_expired",
          "past_due",
          "unpaid",
          "active",
        ]) {
          const event = yield* stripeEvent("customer.subscription.updated", {
            ...subscription(),
            status,
          })
          yield* processStripeEvent(event)
        }
        assert.deepEqual(
          commands,
          Array.from(
            { length: 4 },
            () => "lp user player-uuid parent remove prime_ultra"
          )
        )
      }),
    withFixture
  )
})

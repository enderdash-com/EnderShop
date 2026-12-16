import { expect } from "bun:test"
import assert from "node:assert/strict"

import { eq } from "drizzle-orm"
import { Cause, Effect, Exit, Fiber, Latch, Result, Schema } from "effect"

import { assertPending, effectDescribe } from "@/tests/effect-test"

import { EnderdashError } from "./enderdash"
import {
  ShopFixture,
  ShopWorker,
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
import { getCustomerProfile } from "./store"
import {
  handleStripeWebhook,
  processStripeEvent,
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
        fixture.enderdash.execute = original
        const replayed = yield* processStripeEvent(event)
        assert.deepEqual(replayed, { received: true })
        const claimed = yield* marker(event.id)
        assert.equal(claimed.length, 1)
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

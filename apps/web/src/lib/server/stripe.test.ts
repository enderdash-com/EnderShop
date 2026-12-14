import { expect } from "bun:test"
import assert from "node:assert/strict"
import { after, before } from "node:test"

import { eq } from "drizzle-orm"
import { Effect, Exit, Fiber, Layer, Result, Schema } from "effect"

import { effectTest } from "@/tests/effect-test"

import { EnderdashError } from "./enderdash"
import {
  checkoutEvent,
  shopFixture,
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
import { handleStripeWebhook, processStripeEvent } from "./stripe"
import { StripeGateway, stripeGateway } from "./stripe-gateway"

let fixture: Effect.Success<ReturnType<typeof shopFixture>>
before(async () => {
  fixture = await Effect.runPromise(shopFixture())
  await Effect.runPromise(fixture.addUser("customer"))
})
after(async () => fixture.worker.dispose())
// The fixture exists only after `before` runs, so build its layer per test.
const withFixture = { layer: Layer.suspend(() => fixture.layer()) }
const marker = (id: string) =>
  Effect.promise(() =>
    fixture.db
      .select()
      .from(stripeEventTable)
      .where(eq(stripeEventTable.id, id))
  )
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

effectTest(
  "checkout webhooks link the customer, cancel old subscriptions, revoke, then grant",
  () => {
    const calls: Array<string> = []
    const oldExecute = fixture.enderdash.execute
    const oldList = fixture.stripe.subscriptions
    const oldCancel = fixture.stripe.cancel
    return Effect.gen(function* () {
      fixture.stripe.subscriptions = () =>
        Effect.gen(function* () {
          const profile = yield* getCustomerProfile("customer").pipe(
            Effect.provide(fixture.layer()),
            Effect.orDie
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
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          fixture.enderdash.execute = oldExecute
          fixture.stripe.subscriptions = oldList
          fixture.stripe.cancel = oldCancel
        })
      )
    )
  },
  withFixture
)

effectTest(
  "failed fulfillment releases its marker so Stripe can replay the event",
  () => {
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
    return Effect.gen(function* () {
      const event = yield* checkoutEvent()
      const failed = yield* processStripeEvent(event).pipe(Effect.result)
      assert.ok(Result.isFailure(failed))
      assert.equal(failed.failure._tag, "WebhookProcessingError")
      const released = yield* marker(event.id)
      assert.equal(released.length, 0)
      fixture.enderdash.execute = original
      const replayed = yield* processStripeEvent(event)
      assert.deepEqual(replayed, { received: true })
      const claimed = yield* marker(event.id)
      assert.equal(claimed.length, 1)
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          fixture.enderdash.execute = original
        })
      )
    )
  },
  withFixture
)

effectTest(
  "cancellation after event claim waits for submitted fulfillment and retains its marker",
  () => {
    let start!: () => void
    let finish!: () => void
    const started = new Promise<void>((resolve) => {
      start = resolve
    })
    const pending = new Promise<void>((resolve) => {
      finish = resolve
    })
    const original = fixture.enderdash.execute
    let commands = 0
    fixture.enderdash.execute = (input) =>
      Effect.promise(async () => {
        commands++
        start()
        await pending
        return command(input)
      })
    return Effect.gen(function* () {
      const event = yield* checkoutEvent()
      const fiber = yield* Effect.forkChild(processStripeEvent(event))
      yield* Effect.promise(() => started)
      const interruption = yield* fiber.pipe(Fiber.interrupt, Effect.forkChild)
      yield* Effect.yieldNow
      assert.equal(fiber.pollUnsafe(), undefined)
      finish()
      yield* Fiber.join(interruption)
      const exit = yield* Fiber.await(fiber)
      assert.equal(Exit.isFailure(exit), true)
      assert.equal(commands, 1)
      const markers = yield* marker(event.id)
      assert.equal(markers.length, 1)
      const replay = yield* processStripeEvent(event)
      assert.deepEqual(replay, { received: true, replay: true })
      assert.equal(commands, 1)
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          finish()
          fixture.enderdash.execute = original
        })
      )
    )
  },
  withFixture
)

effectTest(
  "signature failures return 400 without claiming an event",
  () =>
    Effect.gen(function* () {
      const previousMarkers = yield* Effect.promise(() =>
        fixture.db.select().from(stripeEventTable)
      )
      const request = new Request("https://shop.example/api/stripe/webhook", {
        method: "POST",
        body: "{}",
        headers: { "stripe-signature": "invalid" },
      })
      const response = yield* handleStripeWebhook(request).pipe(
        Effect.provideService(StripeGateway, stripeGateway)
      )
      assert.equal(response.status, 400)
      const body: unknown = yield* Effect.promise(() => response.json())
      assert.equal(typeof body, "object")
      const markers = yield* Effect.promise(() =>
        fixture.db.select().from(stripeEventTable)
      )
      assert.deepEqual(markers, previousMarkers)
    }),
  withFixture
)

effectTest(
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

effectTest(
  "failed claim release retains both the processing and cleanup failure",
  () => {
    const original = fixture.enderdash.execute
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
    return Effect.gen(function* () {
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
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          fixture.enderdash.execute = original
        })
      )
    )
  },
  withFixture
)

effectTest(
  "missing webhook configuration is an operational failure rather than a signature rejection",
  () =>
    Effect.gen(function* () {
      const failure = yield* handleStripeWebhook(
        new Request("https://shop.example", { method: "POST", body: "{}" })
      ).pipe(
        Effect.provideService(StripeGateway, stripeGateway),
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

effectTest(
  "subscription termination statuses revoke perks while active subscriptions retain them",
  () => {
    const original = fixture.enderdash.execute
    const commands: Array<string> = []
    fixture.enderdash.execute = (input) =>
      Effect.sync(() => {
        commands.push(input.command)
        return command(input)
      })
    return Effect.gen(function* () {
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
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          fixture.enderdash.execute = original
        })
      )
    )
  },
  withFixture
)

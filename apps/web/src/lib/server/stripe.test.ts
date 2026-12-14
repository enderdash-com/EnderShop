import assert from "node:assert/strict"
import { after, before, test } from "node:test"

import { eq } from "drizzle-orm"
import { Effect, Exit, Result, Schema } from "effect"

import { EnderdashError } from "./enderdash"
import {
  checkoutEvent,
  shopFixture,
  stripeEvent,
} from "./fixtures/shop-fixture"
import { stripeEvent as stripeEventTable } from "./schema"
import type { ShopServices } from "./shop-runtime"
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
const run = <TValue, TError>(
  program: Effect.Effect<TValue, TError, ShopServices>
) => Effect.runPromise(program.pipe(Effect.provide(fixture.layer())))
const marker = (id: string) =>
  fixture.db.select().from(stripeEventTable).where(eq(stripeEventTable.id, id))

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

test("checkout webhooks link the customer, cancel old subscriptions, revoke, then grant", async () => {
  const calls: Array<string> = []
  const oldExecute = fixture.enderdash.execute
  const oldList = fixture.stripe.subscriptions
  const oldCancel = fixture.stripe.cancel
  fixture.stripe.subscriptions = () =>
    Effect.promise(async () => {
      assert.equal(
        (await run(getCustomerProfile("customer"))).stripeCustomerId,
        "cus_test"
      )
      return [subscription()]
    })
  fixture.stripe.cancel = (id) =>
    Effect.sync(() => {
      calls.push(`cancel:${id}`)
    })
  fixture.enderdash.execute = (input) =>
    Effect.sync(() => {
      calls.push(input.command)
      return {
        ...input,
        requestId: "request",
        commandResult: 1,
        error: null,
        success: true,
      }
    })
  const event = await Effect.runPromise(checkoutEvent())
  try {
    assert.deepEqual(await run(processStripeEvent(event)), { received: true })
    assert.deepEqual(calls, [
      "cancel:sub_ultra",
      "lp user player-uuid parent remove prime_ultra",
      "lp user player-uuid parent set elite",
    ])
    assert.deepEqual(await run(processStripeEvent(event)), {
      received: true,
      replay: true,
    })
    assert.equal(calls.length, 3)
    assert.equal((await marker(event.id)).length, 1)
  } finally {
    fixture.enderdash.execute = oldExecute
    fixture.stripe.subscriptions = oldList
    fixture.stripe.cancel = oldCancel
  }
})

test("failed fulfillment releases its marker so Stripe can replay the event", async () => {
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
  const event = await Effect.runPromise(checkoutEvent())
  try {
    const failed = await processStripeEvent(event).pipe(Effect.result, run)
    assert.ok(Result.isFailure(failed))
    assert.equal(failed.failure._tag, "WebhookProcessingError")
    assert.equal((await marker(event.id)).length, 0)
    fixture.enderdash.execute = original
    assert.deepEqual(await run(processStripeEvent(event)), { received: true })
    assert.equal((await marker(event.id)).length, 1)
  } finally {
    fixture.enderdash.execute = original
  }
})

test("cancellation after event claim waits for submitted fulfillment and retains its marker", async () => {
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
      return {
        ...input,
        requestId: "request",
        commandResult: 1,
        error: null,
        success: true,
      }
    })
  const event = await Effect.runPromise(checkoutEvent())
  const controller = new AbortController()
  let settled = false
  const result = (async () => {
    const exit = await Effect.runPromiseExit(
      processStripeEvent(event).pipe(Effect.provide(fixture.layer())),
      { signal: controller.signal }
    )
    settled = true
    return exit
  })()
  try {
    await started
    controller.abort()
    await Promise.resolve()
    assert.equal(settled, false)
    finish()
    assert.equal(Exit.isFailure(await result), true)
    assert.equal(commands, 1)
    assert.equal((await marker(event.id)).length, 1)
    assert.deepEqual(await run(processStripeEvent(event)), {
      received: true,
      replay: true,
    })
    assert.equal(commands, 1)
  } finally {
    finish()
    fixture.enderdash.execute = original
  }
})

test("signature failures return 400 without claiming an event", async () => {
  const previousMarkers = await fixture.db.select().from(stripeEventTable)
  const request = new Request("https://shop.example/api/stripe/webhook", {
    method: "POST",
    body: "{}",
    headers: { "stripe-signature": "invalid" },
  })
  const response = await run(
    handleStripeWebhook(request).pipe(
      Effect.provideService(StripeGateway, stripeGateway)
    )
  )
  assert.equal(response.status, 400)
  const body: unknown = await response.json()
  assert.equal(typeof body, "object")
  assert.deepEqual(
    await fixture.db.select().from(stripeEventTable),
    previousMarkers
  )
})

test("unrelated and incomplete events are acknowledged and deduplicated", async () => {
  for (const event of await Effect.runPromise(
    Effect.all(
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
  )) {
    assert.deepEqual(await run(processStripeEvent(event)), { received: true })
    assert.deepEqual(await run(processStripeEvent(event)), {
      received: true,
      replay: true,
    })
  }
})

test("failed claim release retains both the processing and cleanup failure", async () => {
  const original = fixture.enderdash.execute
  fixture.enderdash.execute = () =>
    Effect.fail(
      EnderdashError.make({
        operation: "execute",
        reason: "rejected",
        message: "offline",
      })
    )
  const event = await Effect.runPromise(checkoutEvent())
  const database = {
    run: <TValue>(
      operation: string,
      execute: Parameters<typeof fixture.database.run<TValue>>[1]
    ) =>
      operation === "release-stripe-event"
        ? Effect.fail(ShopStoreError.make({ operation, cause: "unavailable" }))
        : fixture.database.run(operation, execute),
  }
  try {
    const outcome = await processStripeEvent(event).pipe(
      Effect.provideService(ShopDatabase, database),
      Effect.result,
      run
    )
    assert.ok(Result.isFailure(outcome))
    assert.equal(outcome.failure._tag, "WebhookProcessingError")
    assert.ok(Schema.is(ShopStoreError)(outcome.failure.releaseFailure))
    assert.equal((await marker(event.id)).length, 1)
  } finally {
    fixture.enderdash.execute = original
  }
})

test("missing webhook configuration is an operational failure rather than a signature rejection", async () => {
  const result = handleStripeWebhook(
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
    })
  )
  await assert.rejects(
    Effect.runPromise(result.pipe(Effect.provide(fixture.layer()))),
    { _tag: "ShopConfigurationError", binding: "STRIPE_SECRET_KEY" }
  )
})

test("subscription termination statuses revoke perks while active subscriptions retain them", async () => {
  const original = fixture.enderdash.execute
  const commands: Array<string> = []
  fixture.enderdash.execute = (input) =>
    Effect.sync(() => {
      commands.push(input.command)
      return {
        ...input,
        requestId: "request",
        commandResult: 1,
        error: null,
        success: true,
      }
    })
  try {
    for (const status of [
      "canceled",
      "incomplete_expired",
      "past_due",
      "unpaid",
      "active",
    ]) {
      await run(
        processStripeEvent(
          await Effect.runPromise(
            stripeEvent("customer.subscription.updated", {
              ...subscription(),
              status,
            })
          )
        )
      )
    }
    assert.deepEqual(
      commands,
      Array.from(
        { length: 4 },
        () => "lp user player-uuid parent remove prime_ultra"
      )
    )
  } finally {
    fixture.enderdash.execute = original
  }
})

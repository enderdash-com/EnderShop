import { expect } from "bun:test"
import assert from "node:assert/strict"

import {
  Clock,
  Deferred,
  Effect,
  Exit,
  Fiber,
  FiberSet,
  Latch,
  Layer,
  Schema,
} from "effect"
import { Stripe } from "stripe"

import { effectTest, toPromise } from "@/tests/effect-test"

import { ShopSettings } from "./shop-services"
import { makeStripeGateway } from "./stripe-gateway"

const settings = Layer.succeed(ShopSettings, {
  require: () => Effect.succeed("sk_test"),
})

// Bun's fetch type adds `preconnect`, which the Stripe client never calls.
const gatewayWith = (
  handler: (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch>
) => makeStripeGateway(Object.assign(handler, { preconnect: fetch.preconnect }))

effectTest(
  "every Stripe operation retains the pinned API version with SDK 23",
  () =>
    Effect.gen(function* () {
      const calls: Array<{ method: string | undefined; path: string }> = []
      const gateway = yield* gatewayWith((url, init) => {
        assert.equal(
          new Headers(init?.headers).get("stripe-version"),
          "2026-03-25.dahlia"
        )
        const path = new URL(url instanceof Request ? url.url : url).pathname
        calls.push({ method: init?.method, path })
        return Promise.resolve(
          Response.json({
            id: "test",
            url: "https://checkout.example",
            data: [],
          })
        )
      })
      yield* gateway.checkout({ mode: "payment" })
      yield* gateway.portal({ customer: "cus_test" })
      yield* gateway.subscriptions({ customer: "cus_test" })
      yield* gateway.cancel("sub_test")
      yield* gateway.sessions({ customer: "cus_test" })
      assert.deepEqual(calls, [
        { method: "POST", path: "/v1/checkout/sessions" },
        { method: "POST", path: "/v1/billing_portal/sessions" },
        { method: "GET", path: "/v1/subscriptions" },
        { method: "DELETE", path: "/v1/subscriptions/sub_test" },
        { method: "GET", path: "/v1/checkout/sessions" },
      ])
    }),
  { layer: settings }
)

effectTest(
  "Stripe verifies signed events and rejects tampering and stale signatures",
  () => {
    const event = {
      id: "evt_test",
      type: "checkout.session.completed",
      api_version: "2026-03-25.dahlia",
      data: { object: { id: "cs_test" } },
    }
    return Effect.gen(function* () {
      const payload = yield* Schema.encodeEffect(
        Schema.fromJsonString(Schema.Unknown)
      )(event)
      const secret = "whsec_dependency_validation"
      const webhookSettings = {
        require: (name: string) =>
          Effect.succeed(name === "STRIPE_WEBHOOK_SECRET" ? secret : "sk_test"),
      }
      const gateway = yield* makeStripeGateway().pipe(
        Effect.provideService(ShopSettings, webhookSettings)
      )
      const signature = yield* Effect.promise(() =>
        Stripe.webhooks.generateTestHeaderStringAsync({ payload, secret })
      )
      const verify = (body: string, header: string) =>
        gateway.verify(body, header)
      const verified = yield* verify(payload, signature)
      assert.deepEqual(verified, event)
      const tampered = yield* Effect.flip(
        verify(payload.replace("cs_test", "cs_tampered"), signature)
      )
      expect(tampered).toMatchObject({ _tag: "WebhookSignatureError" })
      const now = yield* Clock.currentTimeMillis
      const stale = yield* Effect.promise(() =>
        Stripe.webhooks.generateTestHeaderStringAsync({
          payload,
          secret,
          timestamp: Math.floor(now / 1000) - 600,
        })
      )
      const staleFailure = yield* Effect.flip(verify(payload, stale))
      expect(staleFailure).toMatchObject({ _tag: "WebhookSignatureError" })
    })
  }
)

effectTest(
  "Stripe does not replay a mutation after a truncated response",
  () =>
    Effect.gen(function* () {
      let calls = 0
      const gateway = yield* gatewayWith(() => {
        calls++
        const response = new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('{"id":'))
              controller.error(new Error("synthetic lost acknowledgement"))
            },
          }),
          { headers: { "content-type": "application/json" } }
        )
        return Promise.resolve(response)
      })
      const failure = yield* Effect.flip(gateway.checkout({ mode: "payment" }))
      expect(failure).toMatchObject({
        _tag: "StripeOperationError",
        operation: "create-checkout",
      })
      assert.equal(calls, 1)
    }),
  { layer: settings }
)

effectTest(
  "Stripe does not retry a rejected mutation even when the server recommends retry",
  () =>
    Effect.gen(function* () {
      let calls = 0
      const gateway = yield* gatewayWith((_url, init) => {
        calls++
        assert.equal(init?.method, "POST")
        return Promise.resolve(
          Response.json(
            {
              error: { message: "temporarily unavailable", type: "api_error" },
            },
            { status: 500, headers: { "stripe-should-retry": "true" } }
          )
        )
      })
      const failure = yield* Effect.flip(gateway.checkout({ mode: "payment" }))
      expect(failure).toMatchObject({
        _tag: "StripeOperationError",
        operation: "create-checkout",
        message: "Stripe could not complete the request. Try again shortly.",
      })
      assert.equal(calls, 1)
    }),
  { layer: settings }
)

effectTest(
  "submitted Stripe mutations settle before cancellation returns",
  () =>
    Effect.gen(function* () {
      const started = yield* Latch.make()
      const submit = yield* FiberSet.makeRuntime()
      const response = yield* Deferred.make<Response>()
      let calls = 0
      // The Stripe client's fetch returns a Promise, so the fake runs the wait for the test's response here.
      const gateway = yield* gatewayWith(() => {
        calls++
        submit(started.open)
        return Deferred.await(response).pipe(toPromise)
      })
      const fiber = yield* Effect.forkChild(
        gateway.checkout({ mode: "payment" })
      )
      yield* started.await
      const interruption = yield* fiber.pipe(Fiber.interrupt, Effect.forkChild)
      yield* Effect.yieldNow
      assert.equal(fiber.pollUnsafe(), undefined)
      yield* Deferred.succeed(
        response,
        Response.json({ id: "cs_test", url: "https://checkout.example" })
      )
      yield* Fiber.join(interruption)
      const exit = yield* Fiber.await(fiber)
      assert.equal(Exit.isFailure(exit), true)
      assert.equal(calls, 1)
    }),
  { layer: settings }
)

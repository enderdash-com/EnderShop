import assert from "node:assert/strict"

import { Effect, Fiber, Schema } from "effect"

import { effectTest } from "@/tests/effect-test"

import { publicShopEffect } from "./shop-boundary"
import {
  ShopInputError,
  ShopStoreError,
  ShopConfigurationError,
} from "./shop-services"

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))

const exposes = (error: Error, text: string) =>
  encodeJson(Object.getOwnPropertyDescriptors(error)).pipe(
    Effect.map((json) => json.includes(text))
  )

effectTest(
  "framework errors preserve public messages without transporting typed causes",
  () =>
    Effect.gen(function* () {
      const internal = ShopStoreError.make({
        operation: "profile-write",
        cause: new Error("SQL parameters contain private credentials"),
      })
      const error = yield* internal.pipe(
        Effect.fail,
        publicShopEffect,
        Effect.flip
      )
      assert.equal(
        error.message,
        "Shop storage is unavailable. Try again shortly."
      )
      // TanStack's server function serializer only keeps the message of Error instances.
      assert.ok(error instanceof Error)
      assert.equal(structuredClone(error).cause, undefined)
      // TanStack's serializer reads non-enumerable own properties too.
      const exposed = yield* exposes(error, "private credentials")
      assert.equal(exposed, false)
      assert.equal(Reflect.has(error, "operation"), false)
      assert.equal(internal.operation, "profile-write")
      assert.ok(internal.cause instanceof Error)
    })
)

effectTest(
  "input failures retain their public text at the framework boundary",
  () =>
    Effect.gen(function* () {
      const error = yield* ShopInputError.make({
        message: "Create an account before purchasing.",
      }).pipe(Effect.fail, publicShopEffect, Effect.flip)
      assert.equal(error.message, "Create an account before purchasing.")
      const ready = yield* Effect.succeed("ready").pipe(publicShopEffect)
      assert.equal(ready, "ready")
    })
)

effectTest(
  "the public boundary preserves interruption and waits for cleanup",
  () =>
    Effect.gen(function* () {
      let cleaned = false
      const fiber = yield* publicShopEffect(
        Effect.never.pipe(
          Effect.ensuring(
            Effect.sync(() => {
              cleaned = true
            })
          )
        )
      ).pipe(Effect.forkChild)
      yield* Effect.yieldNow
      yield* Fiber.interrupt(fiber)
      assert.equal(cleaned, true)
    })
)

effectTest("unexpected errors cannot expose their message to the browser", () =>
  Effect.gen(function* () {
    const failure = yield* Effect.fail(
      ShopConfigurationError.make({
        binding: "secret token",
        cause: new Error("private"),
      })
    ).pipe(publicShopEffect, Effect.flip)
    assert.equal(failure.message, "Shop operation failed.")
  })
)

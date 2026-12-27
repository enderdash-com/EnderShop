import assert from "node:assert/strict"

import { Effect, Exit, Schema } from "effect"

import { effectTest } from "@/tests/effect-test"

import {
  checkoutSessionId,
  saveProfileSchema,
  startCheckoutSchema,
} from "./input-schemas"

effectTest("profile input trims usernames and rejects invalid names", () =>
  Effect.gen(function* () {
    const decode = Schema.decodeUnknownEffect(saveProfileSchema)
    const decoded = yield* decode({
      minecraftUsername: "  Player_123  ",
      extra: true,
    })
    assert.deepEqual(decoded, { minecraftUsername: "Player_123" })
    for (const minecraftUsername of [
      "ab",
      "a".repeat(17),
      "player-name",
      "",
      null,
    ]) {
      const exit = yield* Effect.exit(decode({ minecraftUsername }))
      assert.ok(Exit.isFailure(exit))
    }
  })
)

effectTest("checkout requires a product and the displayed player", () =>
  Effect.gen(function* () {
    const decode = Schema.decodeUnknownEffect(startCheckoutSchema)
    const valid = { productId: "rank-prime", expectedUuid: "player-uuid" }
    const decoded = yield* decode(valid)
    assert.deepEqual(decoded, valid)
    for (const input of [
      {},
      { ...valid, productId: "" },
      { ...valid, productId: 1 },
      { productId: "rank-prime" },
      { ...valid, expectedUuid: "" },
      { ...valid, expectedUuid: null },
    ]) {
      const exit = yield* Effect.exit(decode(input))
      assert.ok(Exit.isFailure(exit))
    }
  })
)

effectTest("checkout status accepts only bounded Stripe session IDs", () =>
  Effect.sync(() => {
    const valid = Schema.is(checkoutSessionId)
    assert.equal(valid("cs_test_order42"), true)
    assert.equal(valid("cs_live_order57"), true)
    for (const input of [
      "",
      "cs_",
      "other",
      "cs_user:name",
      "cs_x?y",
      `cs_${"x".repeat(256)}`,
      null,
      12,
    ]) {
      assert.equal(valid(input), false)
    }
  })
)

import assert from "node:assert/strict"

import { Effect, Exit, Schema } from "effect"

import { effectTest } from "@/tests/effect-test"

import { saveProfileSchema, startCheckoutSchema } from "./input-schemas"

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

effectTest("checkout requires a nonempty product identifier", () =>
  Effect.gen(function* () {
    const decode = Schema.decodeUnknownEffect(startCheckoutSchema)
    const decoded = yield* decode({ productId: "rank-prime" })
    assert.deepEqual(decoded, { productId: "rank-prime" })
    for (const input of [{}, { productId: "" }, { productId: 1 }]) {
      const exit = yield* Effect.exit(decode(input))
      assert.ok(Exit.isFailure(exit))
    }
  })
)

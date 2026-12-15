import { expect } from "bun:test"

import { Effect } from "effect"

import { effectTest } from "@/tests/effect-test"

import { ShopConfigurationError, makeShopDatabase } from "./shop-services"

effectTest(
  "a missing D1 binding prevents the query and keeps its cause private",
  () =>
    Effect.gen(function* () {
      const missing = ShopConfigurationError.make({
        binding: "DB",
        cause: undefined,
      })
      const database = Effect.fail(missing).pipe(makeShopDatabase)
      let queried = false
      const failure = yield* database
        .run("read profile", () => {
          queried = true
          return Promise.resolve(null)
        })
        .pipe(Effect.flip)
      expect(queried).toBe(false)
      expect(failure.cause).toBe(missing)
      expect(failure.operation).toBe("read profile")
      expect(failure.message).not.toContain("DB")
    })
)

import { expect } from "bun:test"
import { parseEnv } from "node:util"

import { BunServices } from "@effect/platform-bun"
import { Effect, FileSystem, Path, Struct } from "effect"

import { shopCatalog } from "@/lib/shop/catalog"
import { effectTest } from "@/tests/effect-test"

import config from "../../../cloudflare.config"
import { resolveProductConfig } from "./product-config"
import { ShopSettings } from "./shop-services"

effectTest(
  "the Worker and local setup provide a price binding for every store product",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const local = yield* fs.readFileString(
        path.resolve(import.meta.dirname, "../../../.dev.vars.example")
      )
      const prices = new Set<string>()
      for (const product of shopCatalog) {
        const { priceId } = yield* resolveProductConfig(product.id).pipe(
          Effect.provideService(ShopSettings, {
            require: (name) => Effect.succeed(name),
          })
        )
        prices.add(priceId)
      }
      expect(prices.size).toBe(shopCatalog.length)
      for (const keys of [
        Struct.keys(config.worker.env),
        Struct.keys(parseEnv(local)),
      ]) {
        const supplied = keys.filter((name) => name.startsWith("STRIPE_PRICE_"))
        expect(new Set<string>(supplied)).toEqual(prices)
      }
    }),
  { layer: BunServices.layer }
)

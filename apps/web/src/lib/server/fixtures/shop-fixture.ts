import assert from "node:assert/strict"

import { BunServices } from "@effect/platform-bun"
import { getTableName, sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/d1"
import {
  Clock,
  Context,
  Effect,
  FileSystem,
  Layer,
  Path,
  Random,
  Schema,
} from "effect"
import { SecureRandom } from "effect/crypto"
import { Miniflare } from "miniflare"
import { Stripe } from "stripe"

import { EnderdashError, EnderdashGateway } from "../enderdash"
import * as schema from "../schema"
import { ShopDatabase, ShopSettings, makeShopDatabase } from "../shop-services"
import { ShopSession } from "../shop-workflows"
import type { ShopUser } from "../shop-workflows"
import { StripeGateway } from "../stripe-gateway"

type Mutable<T> = { -readonly [P in keyof T]: T[P] }

const defaultUser: ShopUser = {
  id: "customer",
  email: "customer@example.test",
}

const userRow = (id: string) => ({ id, name: id, email: `${id}@example.test` })

/** Runs an Effect as another request user, keeping the test's other shop services. */
export const asUser = (user: ShopUser | null) =>
  Effect.provideService(ShopSession, { current: Effect.succeed(user) })

// Booting workerd takes about two seconds, so each test file shares one worker and its migrated D1.
export class ShopWorker extends Context.Service<
  ShopWorker,
  { readonly d1: D1Database; readonly tables: ReadonlyArray<string> }
>()("web/lib/server/fixtures/shop-fixture/ShopWorker") {
  public static readonly layer = Layer.effect(ShopWorker)(
    Effect.gen(function* () {
      const worker = yield* Effect.acquireRelease(
        Effect.sync(
          () =>
            new Miniflare({
              workers: [
                {
                  config: {
                    name: "shop-test",
                    compatibilityDate: "2026-09-26",
                    manifest: {
                      mainModule: "worker.js",
                      modules: {
                        "worker.js": {
                          type: "esm",
                          contents:
                            "export default { fetch() { return new Response('test') } }",
                        },
                      },
                    },
                    env: { DB: { type: "d1", id: "shop-test" } },
                  },
                },
              ],
            })
        ),
        (miniflare) => Effect.promise(() => miniflare.dispose())
      )
      const d1 = yield* Effect.promise(() => worker.getD1Database("DB"))
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const migration = yield* path
        .fromFileUrl(
          new URL(
            "../../../../drizzle/0000_opposite_lorna_dane.sql",
            import.meta.url
          )
        )
        .pipe(Effect.flatMap(fs.readFileString))
      for (const statement of migration.split("--> statement-breakpoint")) {
        if (statement.trim())
          yield* Effect.promise(() => d1.prepare(statement).run())
      }
      const tables = yield* Effect.promise(() =>
        d1
          .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'"
          )
          .all<{ name: string }>()
      )
      return { d1, tables: tables.results.map(({ name }) => name) }
    })
  ).pipe(Layer.provide(BunServices.layer))
}

const makeShopFixture = Effect.fn("makeShopFixture")(function* () {
  const { d1, tables } = yield* ShopWorker
  const db = drizzle(d1, { schema })
  // Empty every table and add the default customer in one round trip. Each D1 call is slow.
  // Deleting users first also deletes the rows that reference them.
  yield* Effect.promise(() =>
    db.batch([
      db.run(sql`DELETE FROM ${schema.user}`),
      ...tables
        .filter((name) => name !== getTableName(schema.user))
        .map((name) => db.run(sql`DELETE FROM ${sql.identifier(name)}`)),
      db.insert(schema.user).values(userRow(defaultUser.id)),
    ])
  )
  const database = makeShopDatabase(Effect.succeed(db))
  const settings: Context.Service.Shape<typeof ShopSettings> = {
    require: (name) =>
      Effect.succeed(
        name === "ENDERDASH_BASE_URL"
          ? "https://dashboard.example/"
          : name === "ENDERDASH_API_KEY"
            ? "test-api-key"
            : name === "STRIPE_WEBHOOK_SECRET"
              ? "whsec_test"
              : `test-${name}`
      ),
  }
  const enderdash: Mutable<Context.Service.Shape<typeof EnderdashGateway>> = {
    execute: (input) =>
      Effect.succeed({
        ...input,
        requestId: "request",
        commandResult: 1,
        error: null,
        success: true,
      }),
    resolve: (username) =>
      Effect.succeed({
        found: true,
        username,
        uuid: "player-uuid",
        groups: [],
      }),
    snapshot: () =>
      Effect.succeed({
        found: true,
        user: { uuid: "player-uuid", primary_group: "default", groups: [] },
      }),
  }
  const stripe: Mutable<Context.Service.Shape<typeof StripeGateway>> = {
    checkout: () => Effect.succeed({ url: "https://checkout.example/session" }),
    portal: () => Effect.succeed({ url: "https://billing.example/portal" }),
    subscriptions: () => Effect.succeed([]),
    cancel: () => Effect.void,
    sessions: () => Effect.succeed([]),
    verify: () => assert.fail("Unexpected signature verification"),
  }
  const layer = (user: ShopUser | null = defaultUser) =>
    Layer.mergeAll(
      Layer.succeed(ShopDatabase, database),
      Layer.succeed(ShopSettings, settings),
      Layer.succeed(EnderdashGateway, enderdash),
      Layer.succeed(StripeGateway, stripe),
      Layer.succeed(ShopSession, { current: Effect.succeed(user) }),
      SecureRandom.layerWebCrypto
    )
  const addUser = (id: string) =>
    Effect.promise(() => db.insert(schema.user).values(userRow(id)).run())
  return { db, database, enderdash, stripe, layer, addUser }
})

/**
 * One test's shop: an empty database with the default customer, and gateways that the test
 * may replace. Tests change the gateways in place, because the shop services hold them.
 */
export class ShopFixture extends Context.Service<
  ShopFixture,
  Effect.Success<ReturnType<typeof makeShopFixture>>
>()("web/lib/server/fixtures/shop-fixture/ShopFixture") {
  /** A fresh fixture and the shop services for the default customer. Build it for each test. */
  public static readonly layer = makeShopFixture().pipe(
    Effect.map((fixture) =>
      Layer.merge(Layer.succeed(ShopFixture, fixture), fixture.layer())
    ),
    Layer.unwrap
  )
}

// Use the SDK's verified event type just as the production signature boundary
// does, without asserting hand-written objects into a third-party event union.
const eventStripe = new Stripe("sk_test")
const encodeEventPayload = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Unknown)
)
export const stripeEvent = Effect.fn("stripeEvent")(function* (
  type: string,
  object: object,
  id?: string
) {
  const payload = yield* encodeEventPayload({
    id:
      id ??
      `evt_test_${yield* Random.nextIntBetween(0, Number.MAX_SAFE_INTEGER)}`,
    object: "event",
    created: Math.floor((yield* Clock.currentTimeMillis) / 1000),
    type,
    data: { object },
    livemode: false,
    pending_webhooks: 1,
    request: null,
    api_version: "2026-03-25.dahlia",
  })
  const signature = yield* Effect.promise(() =>
    eventStripe.webhooks.generateTestHeaderStringAsync({
      payload,
      secret: "whsec_test",
    })
  )
  return yield* Effect.promise(() =>
    eventStripe.webhooks.constructEventAsync(payload, signature, "whsec_test")
  )
})
export function checkoutEvent(
  id?: string,
  {
    type = "checkout.session.completed",
    payment = "paid",
    status = "complete",
    reference = "customer",
  }: {
    type?:
      | "checkout.session.completed"
      | "checkout.session.async_payment_succeeded"
      | "checkout.session.async_payment_failed"
    payment?: Stripe.Checkout.Session["payment_status"]
    status?: Stripe.Checkout.Session["status"]
    reference?: string
  } = {}
) {
  return stripeEvent(
    type,
    {
      id: "cs_test",
      customer: "cus_test",
      status,
      client_reference_id: reference,
      payment_status: payment,
      metadata: {
        productId: "elite",
        userId: "customer",
        minecraftUuid: "player-uuid",
        minecraftUsername: "Player",
      },
    },
    id
  )
}

export const unavailableEnderdash = Effect.fail(
  EnderdashError.make({
    operation: "rank-snapshot",
    reason: "transport",
    message: "Enderdash is unavailable. Try again shortly.",
  })
)

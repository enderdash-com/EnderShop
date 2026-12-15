import { drizzleAdapter } from "@better-auth/drizzle-adapter"
import { betterAuth } from "better-auth"
import { anonymous } from "better-auth/plugins"
import { tanstackStartCookies } from "better-auth/tanstack-start"
import { Effect, Result } from "effect"
import { SecureRandom } from "effect/crypto"

import { getDb } from "@/lib/server/db"
import { schema } from "@/lib/server/schema"
import { reassignAnonymousUserData } from "@/lib/server/store"
import { stringBinding } from "@/lib/server/worker-env"

import { runShopEffect } from "./shop-runtime"

const guestUuid = SecureRandom.SecureRandom.use((random) => random.uuidV4())

// Validate once per isolate. A missing binding must never start Better Auth
// with its development defaults or pass a secret to a client.
export const auth = Result.gen(function* () {
  const baseURL = yield* stringBinding("BETTER_AUTH_URL")
  const secret = yield* stringBinding("BETTER_AUTH_SECRET")
  const db = yield* getDb()
  return betterAuth({
    appName: "EnderShop",
    baseURL,
    secret,
    database: drizzleAdapter(db, {
      provider: "sqlite",
      schema,
      transaction: false,
    }),
    emailAndPassword: {
      enabled: true,
    },
    user: {
      deleteUser: {
        enabled: true,
      },
      changeEmail: {
        enabled: true,
      },
    },
    plugins: [
      anonymous({
        generateName: () =>
          runShopEffect(
            guestUuid.pipe(Effect.map((uuid) => `Guest ${uuid.slice(0, 8)}`))
          ),
        generateRandomEmail: () =>
          runShopEffect(
            guestUuid.pipe(
              Effect.map((uuid) => `guest-${uuid}@guest.endershop.local`)
            )
          ),
        onLinkAccount: ({ anonymousUser, newUser }) =>
          runShopEffect(
            reassignAnonymousUserData({
              newUserId: newUser.user.id,
              previousUserId: anonymousUser.user.id,
            })
          ),
      }),
      tanstackStartCookies(),
    ],
  })
})

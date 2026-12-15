import { drizzleAdapter } from "@better-auth/drizzle-adapter"
import { betterAuth } from "better-auth"
import { anonymous } from "better-auth/plugins"
import { tanstackStartCookies } from "better-auth/tanstack-start"
import { Effect } from "effect"
import { SecureRandom } from "effect/crypto"

import { getDb } from "@/lib/server/db"
import { schema } from "@/lib/server/schema"
import { reassignAnonymousUserData } from "@/lib/server/store"
import { requireStringEnvNow } from "@/lib/server/worker-env"

import { runShopEffect } from "./shop-runtime"

const guestUuid = SecureRandom.SecureRandom.use((random) => random.uuidV4())

function getBaseUrl() {
  return requireStringEnvNow("BETTER_AUTH_URL")
}

function getSecret() {
  return requireStringEnvNow("BETTER_AUTH_SECRET")
}

export const auth = betterAuth({
  appName: "EnderShop",
  baseURL: getBaseUrl(),
  secret: getSecret(),
  database: drizzleAdapter(getDb(), {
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

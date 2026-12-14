import { createServerFn } from "@tanstack/react-start"
import { getRequestUrl } from "@tanstack/react-start/server"

import { getOptionalStringEnv } from "@/lib/server/worker-env"

import { shopOrigin } from "./seo"

export const getShopSite = createServerFn({ method: "GET" }).handler(() => {
  const origin = shopOrigin(
    getOptionalStringEnv("BETTER_AUTH_URL"),
    getRequestUrl()
  )
  return {
    origin,
    name: getOptionalStringEnv("SHOP_COMPANY_NAME") ?? "EnderShop",
    image: new URL(
      getOptionalStringEnv("SHOP_SOCIAL_IMAGE_URL") ?? "/social-card.png",
      origin
    ).href,
  }
})

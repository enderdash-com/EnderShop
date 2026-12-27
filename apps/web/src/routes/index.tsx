import { createFileRoute } from "@tanstack/react-router"

import { App } from "@/components/pages/home-page"
import { shopPageHead } from "@/lib/shop/seo"
import { getShopSite } from "@/lib/shop/site"

export const Route = createFileRoute("/")({
  loader: () => getShopSite(),
  head: ({ loaderData }) =>
    shopPageHead(
      "/",
      "Minecraft ranks and perks",
      "Buy a Minecraft rank or upgrade your current one. Check payment and delivery after checkout.",
      loaderData
    ),
  component: App,
})

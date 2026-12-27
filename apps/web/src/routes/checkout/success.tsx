import { createFileRoute } from "@tanstack/react-router"
import { Schema } from "effect"

import { CheckoutSuccessPage } from "@/components/pages/checkout-success-page"
import { checkoutSessionId } from "@/lib/shop/input-schemas"

export const Route = createFileRoute("/checkout/success")({
  validateSearch: (input) => ({
    session_id: Schema.is(checkoutSessionId)(input["session_id"])
      ? input["session_id"]
      : undefined,
  }),
  head: () => ({
    meta: [
      { name: "robots", content: "noindex" },
      { name: "referrer", content: "no-referrer" },
    ],
  }),
  component: CheckoutSuccessPage,
})

import { viewPaths } from "@better-auth-ui/core"
import { useSession } from "@better-auth-ui/react"
import { skipToken, useQuery } from "@tanstack/react-query"
import { getRouteApi, Link } from "@tanstack/react-router"
import { Button } from "@workspace/ui/components/button"
import { Spinner } from "@workspace/ui/components/spinner"
import { CheckCircle, CircleAlert, Clock, UserRound } from "lucide-react"

import { SiteFooter } from "@/components/site-footer"
import { SiteHeader } from "@/components/site-header"
import { authClient } from "@/lib/auth-client"
import { getCheckoutStatus } from "@/lib/server/shop-functions"

const route = getRouteApi("/checkout/success")

const messages = {
  missing: {
    title: "Order link missing",
    detail:
      "Open the link from checkout or check your purchase history in the shop.",
    icon: CircleAlert,
  },
  signedOut: {
    title: "Sign in to check delivery",
    detail:
      "Use the same account you used at checkout. Return to this page after signing in.",
    icon: UserRound,
  },
  checking: {
    title: "Checking your order",
    detail: "This page will update when we hear back.",
    icon: Clock,
  },
  unavailable: {
    title: "We couldn’t check your order",
    detail:
      "Check again before starting another checkout. You may already have paid.",
    icon: CircleAlert,
  },
  unconfirmed: {
    title: "Waiting for confirmation",
    detail:
      "There’s no confirmation for this account yet. Make sure you’re signed in to the account you used at checkout. Don’t pay again while you wait.",
    icon: Clock,
  },
  payment_pending: {
    title: "Payment pending",
    detail:
      "Stripe is processing your payment. We’ll apply the rank once it clears. You don’t need to pay again.",
    icon: Clock,
  },
  payment_failed: {
    title: "Payment failed",
    detail:
      "Stripe couldn’t complete the payment. Return to the shop to try another payment method.",
    icon: CircleAlert,
  },
  delivering: {
    title: "Applying your rank",
    detail:
      "Checkout is complete. We’re waiting for the game server. If this takes more than a few minutes, contact the server team with your receipt.",
    icon: Clock,
  },
  delivery_failed: {
    title: "We couldn’t confirm your rank",
    detail:
      "Checkout is complete. Check your rank in game. If it’s missing, contact the server team with your receipt. Don’t pay again.",
    icon: CircleAlert,
  },
  delivered: {
    title: "Your rank is ready",
    detail:
      "The server confirmed the change. Return to the game to use your rank.",
    icon: CheckCircle,
  },
}

export function CheckoutSuccessPage() {
  const { session_id: sessionId } = route.useSearch()
  const session = useSession(authClient)
  const user = session.data?.user
  const account = user && !user.isAnonymous ? user.id : undefined
  const receipt = useQuery({
    queryKey: ["checkout-status", account, sessionId],
    queryFn:
      sessionId && account
        ? ({ signal }) => getCheckoutStatus({ data: sessionId, signal })
        : skipToken,
    retry: false,
    refetchOnWindowFocus: false,
    // Wait briefly for the webhook. Slower payments can take much longer.
    refetchInterval: ({ state }) =>
      state.status === "success" &&
      state.dataUpdateCount < 5 &&
      (state.data === "unconfirmed" ||
        state.data === "delivering" ||
        state.data === "payment_pending")
        ? 3000
        : false,
  })

  function getStatus() {
    if (!sessionId) return "missing"
    if (session.isPending) return "checking"
    if (session.error || receipt.isError) return "unavailable"
    if (!account) return "signedOut"
    return receipt.data ?? "checking"
  }
  const status = getStatus()
  const { title, detail, icon: Icon } = messages[status]
  const canCheck =
    status === "delivery_failed" ||
    status === "unavailable" ||
    status === "unconfirmed" ||
    status === "delivering" ||
    status === "payment_pending"

  return (
    <div className="flex min-h-svh flex-col bg-background">
      <SiteHeader />
      <main className="mx-auto flex w-full max-w-xl flex-1 flex-col items-center justify-center gap-6 px-6 py-16 text-center">
        <span
          className="flex size-14 items-center justify-center border border-border bg-card"
          aria-hidden="true"
        >
          {status === "checking" ? <Spinner /> : <Icon className="size-6" />}
        </span>
        <div
          className="flex flex-col gap-2"
          aria-live="polite"
          aria-atomic="true"
        >
          <h1 className="font-heading text-3xl font-semibold tracking-tight">
            {title}
          </h1>
          <p className="text-sm/relaxed text-balance text-muted-foreground">
            {detail}
          </p>
        </div>
        <div className="flex flex-wrap justify-center gap-3">
          {status === "signedOut" && (
            <Button
              render={
                <Link
                  to="/auth/$path"
                  params={{ path: viewPaths.auth.signIn }}
                />
              }
            >
              Sign in
            </Button>
          )}
          {canCheck && (
            <Button
              disabled={receipt.isFetching}
              onClick={() => {
                if (session.error) void session.refetch()
                else void receipt.refetch()
              }}
            >
              {receipt.isFetching ? "Checking…" : "Check again"}
            </Button>
          )}
          <Button
            variant={canCheck || status === "signedOut" ? "outline" : "default"}
            render={<Link to="/" />}
          >
            Back to shop
          </Button>
        </div>
      </main>
      <SiteFooter />
    </div>
  )
}

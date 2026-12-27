import { useSession } from "@better-auth-ui/react"
import { useSignInAnonymous } from "@better-auth-ui/react/plugins/anonymous"
import { useMutation, useQuery } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@workspace/ui/components/alert"
import { Badge } from "@workspace/ui/components/badge"
import { Button } from "@workspace/ui/components/button"
import { Field, FieldLabel } from "@workspace/ui/components/field"
import { Input } from "@workspace/ui/components/input"
import { Skeleton } from "@workspace/ui/components/skeleton"
import { cn } from "@workspace/ui/lib/utils"
import { Check, Crown, Gem, Lock, Shield, Sparkles } from "lucide-react"
import type { LucideIcon } from "lucide-react"
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react"
import type { SubmitEvent } from "react"
import { toast } from "sonner"

import { PurchaseHistory } from "@/components/purchase-history"
import { SiteFooter } from "@/components/site-footer"
import { SiteHeader } from "@/components/site-header"
import { authClient } from "@/lib/auth-client"
import {
  getShopState,
  openBillingPortal,
  saveProfile,
  startCheckout,
} from "@/lib/server/shop-functions"
import { shopCatalog } from "@/lib/shop/catalog"
import type { RankTier, ShopProduct } from "@/lib/shop/types"

const TIERS: Array<{ tier: RankTier; label: string; icon: LucideIcon }> = [
  { tier: "prime", label: "Prime", icon: Gem },
  { tier: "elite", label: "Elite", icon: Shield },
  { tier: "apex", label: "Apex", icon: Crown },
]

const TIER_LABELS: Record<RankTier, string> = {
  prime: "Prime",
  elite: "Elite",
  apex: "Apex",
}

function shortUuid(uuid: string | null | undefined) {
  if (!uuid) return null
  return `${uuid.slice(0, 8)}…${uuid.slice(-4)}`
}

export function App() {
  const session = useSession(authClient)
  const user = session.data?.user
  const isAnonymous = Boolean(user?.isAnonymous)

  const guestBootstrapRef = useRef(false)

  const anonymousSignIn = useSignInAnonymous(authClient, {
    onError: () => {
      guestBootstrapRef.current = false
    },
  })
  const ensureAnonymousSession = useEffectEvent(() => {
    if (guestBootstrapRef.current) return
    guestBootstrapRef.current = true
    anonymousSignIn.mutate({})
  })

  useEffect(() => {
    if (session.isPending || session.error || session.data?.user) return
    ensureAnonymousSession()
  }, [session.data?.user, session.error, session.isPending])

  const shopStateQuery = useQuery({
    queryKey: ["shop-state", session.data?.user.id ?? null],
    queryFn: ({ signal }) => getShopState({ signal }),
    retry: false,
    enabled: Boolean(session.data?.user),
    staleTime: 15_000,
  })

  const shopState = shopStateQuery.data ?? null

  const loadFailed =
    Boolean(session.error) ||
    (!user && anonymousSignIn.isError) ||
    shopStateQuery.isError
  const savedUsername = shopState?.profile.minecraftUsername ?? ""
  const [draft, setDraft] = useState<{ account: string; name: string } | null>(
    null
  )
  const profileDraft =
    draft && draft.account === user?.id ? draft.name : savedUsername
  const playerChanged = profileDraft.trim() !== savedUsername

  function retryAccount() {
    if (session.error) void session.refetch()
    else if (!user) anonymousSignIn.mutate({})
    else void shopStateQuery.refetch()
  }

  const saveProfileMutation = useMutation({
    mutationFn: (minecraftUsername: string) =>
      saveProfile({ data: { minecraftUsername } }),
    onSuccess: (profile) => {
      toast.success(
        profile.minecraftUsername
          ? `Linked to ${profile.minecraftUsername}`
          : "Profile saved."
      )
      setDraft(null)
      return shopStateQuery.refetch()
    },
    onError: (error) => {
      toast.error(
        error instanceof Error ? error.message : "Profile save failed."
      )
    },
  })

  const checkoutMutation = useMutation({
    mutationFn: (data: { productId: string; expectedUuid: string }) =>
      startCheckout({ data }),
    onSuccess: ({ url }) => {
      globalThis.location.assign(url)
    },
    onError: () => {
      toast.error(
        "Checkout couldn’t start. Check the linked player and rank before trying again."
      )
      void shopStateQuery.refetch()
    },
  })

  const portalMutation = useMutation({
    mutationFn: () => openBillingPortal({}),
    onSuccess: ({ url }) => {
      globalThis.location.assign(url)
    },
    onError: (error) => {
      toast.error(
        error instanceof Error
          ? error.message
          : "Billing portal could not be opened."
      )
    },
  })

  const playerUuid = shopState?.profile.minecraftUuid
  const usernameReady = Boolean(playerUuid)
  const busy =
    saveProfileMutation.isPending ||
    checkoutMutation.isPending ||
    portalMutation.isPending
  const canEdit = Boolean(user && shopState) && !loadFailed && !busy
  const canCheckout =
    canEdit &&
    !isAnonymous &&
    usernameReady &&
    !playerChanged &&
    !shopStateQuery.isFetching
  const currentTier = shopState?.rankState.currentTier ?? null
  const activeUltra = shopState?.rankState.activeUltra ?? null
  const eligibleIds = useMemo(
    () => new Set(shopState?.eligibleProductIds),
    [shopState?.eligibleProductIds]
  )

  function handleProfileSave(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!canEdit || !playerChanged) return
    const next = profileDraft.trim()
    if (!next) {
      toast.error("Enter a Minecraft username first.")
      return
    }
    saveProfileMutation.mutate(next)
  }

  function handleBuy(productId: string) {
    if (!canCheckout || !playerUuid || !eligibleIds.has(productId)) return
    checkoutMutation.mutate({ productId, expectedUuid: playerUuid })
  }

  return (
    <div className="flex min-h-svh flex-col bg-background">
      <SiteHeader />

      <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-10 px-6 pb-16">
        <section className="flex flex-col items-center gap-5 pt-14 text-center sm:pt-20">
          <span className="inline-flex items-center gap-2 border border-border bg-muted/60 px-3 py-1 text-2xs font-semibold tracking-eyebrow text-muted-foreground uppercase">
            <span className="size-1.5 bg-foreground/60" />
            Official server shop
          </span>
          <h1 className="max-w-3xl font-heading text-4xl font-semibold tracking-tight text-foreground sm:text-5xl">
            Choose your Minecraft rank
          </h1>
          <p className="max-w-xl text-sm/relaxed text-balance text-muted-foreground sm:text-base/relaxed">
            Buy a lifetime rank once. Add a monthly Ultra subscription if you
            want extra perks.
          </p>
        </section>

        {isAnonymous ? (
          <section className="flex flex-col items-center justify-between gap-3 border border-border bg-muted/30 px-5 py-4 sm:flex-row">
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Sparkles className="size-3.5" />
              Sign in or create an account to buy a rank.
            </p>
            <div className="flex items-center gap-2">
              <Button
                render={<Link params={{ path: "sign-up" }} to="/auth/$path" />}
                size="sm"
              >
                Sign up
              </Button>
              <Button
                render={<Link params={{ path: "sign-in" }} to="/auth/$path" />}
                size="sm"
                variant="outline"
              >
                Sign in
              </Button>
            </div>
          </section>
        ) : null}

        {loadFailed && (
          <Alert variant="destructive">
            <AlertTitle>We couldn’t load your account</AlertTitle>
            <AlertDescription>
              <p>Check your player, ranks and purchases before buying.</p>
              <Button
                variant="outline"
                size="sm"
                disabled={
                  shopStateQuery.isFetching ||
                  anonymousSignIn.isPending ||
                  session.isPending
                }
                onClick={retryAccount}
              >
                Try again
              </Button>
            </AlertDescription>
          </Alert>
        )}

        <section className="flex flex-col gap-3 border border-border bg-card p-5 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-col gap-1">
            <span className="text-2xs font-semibold tracking-eyebrow text-muted-foreground uppercase">
              {usernameReady ? "Delivering to" : "Link your player"}
            </span>
            {shopState ? (
              <span className="font-heading text-base tracking-wide">
                {savedUsername || "Enter your Minecraft username"}
              </span>
            ) : loadFailed ? (
              <span className="text-sm text-muted-foreground">
                Player unavailable
              </span>
            ) : (
              <Skeleton className="h-6 w-40" />
            )}
            {usernameReady && (
              <span className="font-mono text-2xs tracking-wider text-muted-foreground">
                UUID {shortUuid(playerUuid)}
              </span>
            )}
          </div>

          <form
            className="flex w-full items-center gap-2 sm:w-auto"
            onSubmit={handleProfileSave}
          >
            <Field className="min-w-0 flex-1 sm:w-60">
              <FieldLabel className="sr-only" htmlFor="minecraft-username">
                Minecraft username
              </FieldLabel>
              <Input
                className="h-10 w-full min-w-0"
                id="minecraft-username"
                disabled={!canEdit}
                onChange={(event) => {
                  if (user)
                    setDraft({ account: user.id, name: event.target.value })
                }}
                placeholder="SteveAdmin"
                value={
                  saveProfileMutation.isPending
                    ? saveProfileMutation.variables
                    : profileDraft
                }
              />
            </Field>
            <Button
              disabled={!canEdit || !playerChanged}
              type="submit"
              variant={usernameReady ? "outline" : "default"}
            >
              {saveProfileMutation.isPending
                ? "Saving…"
                : usernameReady
                  ? "Update"
                  : "Link"}
            </Button>
          </form>
        </section>

        <section className="flex flex-col gap-6">
          <div className="flex flex-col gap-1 border-b border-border pb-3">
            <h2 className="font-heading text-2xl font-semibold tracking-tight">
              Ranks
            </h2>
            <p className="text-sm text-muted-foreground">
              Upgrading your lifetime rank cancels your active Ultra
              subscription.
            </p>
          </div>

          {shopState && !loadFailed && (playerChanged || !usernameReady) && (
            <output className="text-sm text-muted-foreground">
              {usernameReady
                ? "Update the linked player or restore the saved name before buying."
                : "Link your Minecraft username above to enable checkout."}
            </output>
          )}
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {TIERS.map(({ tier, label, icon }) => (
              <TierColumn
                activeUltra={activeUltra}
                busyProductId={
                  checkoutMutation.isPending
                    ? checkoutMutation.variables.productId
                    : null
                }
                canCheckout={canCheckout}
                catalog={shopCatalog}
                currentTier={currentTier}
                eligibleIds={eligibleIds}
                icon={icon}
                key={tier}
                label={label}
                onBuy={handleBuy}
                onManage={() => {
                  portalMutation.mutate()
                }}
                portalPending={portalMutation.isPending}
                tier={tier}
              />
            ))}
          </div>
        </section>

        <section className="flex flex-col gap-4">
          <div className="flex items-end justify-between gap-4 border-b border-border pb-3">
            <div className="flex flex-col gap-1">
              <h2 className="font-heading text-2xl font-semibold tracking-tight">
                Your purchases
              </h2>
              <p className="text-sm text-muted-foreground">
                Orders and subscriptions for this account, including pending
                payments.
              </p>
            </div>
            {shopState?.purchases.length ? (
              <Badge variant="secondary">
                {shopState.purchases.length} record
                {shopState.purchases.length === 1 ? "" : "s"}
              </Badge>
            ) : null}
          </div>
          {loadFailed ? (
            <p className="text-sm text-muted-foreground">
              Purchase history unavailable
            </p>
          ) : shopState ? (
            <PurchaseHistory purchases={shopState.purchases} />
          ) : (
            <div>
              <output className="sr-only">Loading your purchases</output>
              <Skeleton className="h-20 w-full" />
            </div>
          )}
        </section>
      </main>

      <SiteFooter />
    </div>
  )
}

interface TierColumnProps {
  activeUltra: RankTier | null
  busyProductId: string | null
  canCheckout: boolean
  catalog: Array<ShopProduct>
  currentTier: RankTier | null
  eligibleIds: Set<string>
  icon: LucideIcon
  label: string
  onBuy: (productId: string) => void
  onManage: () => void
  portalPending: boolean
  tier: RankTier
}

const TIER_ORDER: Record<RankTier, number> = { prime: 1, elite: 2, apex: 3 }

function TierColumn({
  activeUltra,
  busyProductId,
  canCheckout,
  catalog,
  currentTier,
  eligibleIds,
  icon: Icon,
  label,
  onBuy,
  onManage,
  portalPending,
  tier,
}: TierColumnProps) {
  const base = catalog.find(
    (product) => product.kind === "base_rank" && product.tier === tier
  )
  const ultra = catalog.find(
    (product) => product.kind === "ultra_subscription" && product.tier === tier
  )
  const upgradesToHere = catalog.filter(
    (product) =>
      product.kind === "rank_upgrade" &&
      product.tier === tier &&
      eligibleIds.has(product.id)
  )

  const isCurrent = currentTier === tier
  const isBelowCurrent =
    currentTier && TIER_ORDER[currentTier] > TIER_ORDER[tier]
  const ultraIsActiveHere = activeUltra === tier

  return (
    <section
      className={cn(
        "flex flex-col border border-border bg-card",
        isCurrent && "ring-1 ring-foreground/30"
      )}
    >
      <header className="flex items-center justify-between gap-3 border-b border-border p-5">
        <div className="flex items-center gap-3">
          <span className="flex size-10 items-center justify-center border border-border bg-muted/60">
            <Icon className="size-4" />
          </span>
          <div className="flex flex-col">
            <span className="text-2xs font-semibold tracking-eyebrow text-muted-foreground uppercase">
              Tier
            </span>
            <h3 className="font-heading text-lg font-semibold tracking-wide">
              {label}
            </h3>
          </div>
        </div>
        {isCurrent ? (
          <Badge variant="secondary">Owned</Badge>
        ) : isBelowCurrent ? (
          <Badge variant="outline">Outgrown</Badge>
        ) : null}
      </header>

      <div className="flex flex-1 flex-col gap-5 p-5">
        {base ? (
          <BaseCard
            busy={busyProductId === base.id}
            disabled={!canCheckout}
            eligible={eligibleIds.has(base.id)}
            isCurrent={isCurrent}
            isBelowCurrent={Boolean(isBelowCurrent)}
            onBuy={onBuy}
            product={base}
            upgrades={upgradesToHere}
            busyUpgradeId={busyProductId}
          />
        ) : null}

        {ultra ? (
          <UltraCard
            activeHere={ultraIsActiveHere}
            busy={busyProductId === ultra.id}
            disabled={!canCheckout}
            eligible={eligibleIds.has(ultra.id)}
            onBuy={onBuy}
            onManage={onManage}
            portalPending={portalPending}
            product={ultra}
            requiresTier={!isCurrent && !isBelowCurrent}
          />
        ) : null}
      </div>
    </section>
  )
}

interface BaseCardProps {
  busy: boolean
  busyUpgradeId: string | null
  disabled: boolean
  eligible: boolean
  isCurrent: boolean
  isBelowCurrent: boolean
  onBuy: (productId: string) => void
  product: ShopProduct
  upgrades: Array<ShopProduct>
}

function BaseCard({
  busy,
  busyUpgradeId,
  disabled,
  eligible,
  isCurrent,
  isBelowCurrent,
  onBuy,
  product,
  upgrades,
}: BaseCardProps) {
  return (
    <article className="flex flex-col gap-4 border border-border/70 bg-background/60 p-4">
      <div className="flex items-baseline gap-1.5">
        <span className="font-heading text-3xl font-semibold tabular-nums">
          {product.priceLabel}
        </span>
        <span className="text-xs tracking-wider text-muted-foreground uppercase">
          Lifetime
        </span>
      </div>

      <p className="text-sm/relaxed text-muted-foreground">{product.summary}</p>

      <ul className="flex flex-col gap-2 text-sm">
        {product.highlights.map((highlight) => (
          <li className="flex items-start gap-2.5" key={highlight}>
            <Check className="mt-0.5 size-3.5 shrink-0 text-foreground" />
            <span className="text-foreground/90">{highlight}</span>
          </li>
        ))}
      </ul>

      {isCurrent ? (
        <div className="flex items-center gap-2 border-t border-border/60 pt-3 text-xs tracking-wider text-muted-foreground uppercase">
          <Check className="size-3.5" />
          Currently active
        </div>
      ) : upgrades.length > 0 ? (
        <div className="flex flex-col gap-2 border-t border-border/60 pt-3">
          {upgrades.map((upgrade) => (
            <Button
              className="w-full"
              disabled={disabled || busyUpgradeId === upgrade.id}
              key={upgrade.id}
              onClick={() => {
                onBuy(upgrade.id)
              }}
              variant="default"
            >
              {busyUpgradeId === upgrade.id
                ? "Redirecting…"
                : `Upgrade for ${upgrade.priceLabel}`}
            </Button>
          ))}
        </div>
      ) : isBelowCurrent ? (
        <div className="flex items-center gap-2 border-t border-border/60 pt-3 text-xs tracking-wider text-muted-foreground uppercase">
          <Lock className="size-3.5" />
          Outgrown by your current tier
        </div>
      ) : (
        <Button
          className="w-full"
          disabled={disabled || busy || !eligible}
          onClick={() => {
            onBuy(product.id)
          }}
        >
          {busy ? "Redirecting…" : `Buy for ${product.priceLabel}`}
        </Button>
      )}
    </article>
  )
}

interface UltraCardProps {
  activeHere: boolean
  busy: boolean
  disabled: boolean
  eligible: boolean
  onBuy: (productId: string) => void
  onManage: () => void
  portalPending: boolean
  product: ShopProduct
  requiresTier: boolean
}

function UltraCard({
  activeHere,
  busy,
  disabled,
  eligible,
  onBuy,
  onManage,
  portalPending,
  product,
  requiresTier,
}: UltraCardProps) {
  return (
    <article className="flex flex-col gap-3 border border-border/70 bg-muted/30 p-4">
      <div className="flex items-center justify-between gap-2">
        <div>
          <div className="text-2xs font-semibold tracking-eyebrow text-muted-foreground uppercase">
            Ultra subscription
          </div>
          <h4 className="font-heading text-base tracking-wide">
            {product.name}
          </h4>
        </div>
        <div className="text-right">
          <div className="font-heading text-xl font-semibold tabular-nums">
            {product.priceLabel.split(" / ")[0]}
          </div>
          <div className="text-2xs tracking-wider text-muted-foreground uppercase">
            / month
          </div>
        </div>
      </div>

      {activeHere ? (
        <Button
          className="w-full"
          disabled={disabled || portalPending}
          onClick={onManage}
          variant="outline"
        >
          {portalPending ? "Opening…" : "Manage subscription"}
        </Button>
      ) : requiresTier ? (
        <div className="flex items-center gap-2 text-xs tracking-wider text-muted-foreground uppercase">
          <Lock className="size-3.5" />
          Requires the {TIER_LABELS[product.tier]} rank
        </div>
      ) : !eligible ? (
        <div className="flex items-center gap-2 text-xs tracking-wider text-muted-foreground uppercase">
          <Lock className="size-3.5" />
          Unavailable with current state
        </div>
      ) : (
        <Button
          className="w-full"
          disabled={disabled || busy}
          onClick={() => {
            onBuy(product.id)
          }}
        >
          {busy ? "Redirecting…" : "Subscribe"}
        </Button>
      )}
    </article>
  )
}

# EnderShop

EnderShop sells Minecraft ranks with Stripe Checkout. It runs on Cloudflare Workers and uses Enderdash to apply LuckPerms commands. Customers can buy a lifetime rank, upgrade it or add a monthly subscription.

## Check a change before deployment

Run `bun run test` from the repository root. The web tests use local fixtures for checkout, Stripe webhook replay, account validation and Enderdash fulfillment. They require no live payments or game server. Pull requests and pushes run the same tests before building a preview or deploying to production.

The included payment flow supports Stripe Checkout. A different provider needs its own checkout, webhook verification and fulfillment tests.

## Workspace

- `apps/web`: the storefront, Worker config, auth routes, Stripe handlers, D1 access, and fulfillment code
- `packages/ui`: shared Base UI / shadcn components and global styles

## Quick start

From the repository root, install the pinned dependencies and create the local D1 tables.

```bash
bun install --frozen-lockfile
bun run --cwd apps/web cf-typegen
bun run --cwd apps/web db:apply:local
```

Copy `apps/web/.dev.vars.example` to `apps/web/.dev.vars`. Use a fresh Better Auth secret and set `BETTER_AUTH_URL` to your local origin. Run `bun run dev` and open the URL that Vite prints, usually `http://localhost:5173`.

For an integration test, use Stripe test prices and a separate Enderdash server. Even a test payment can run commands on the configured Minecraft server. Use `bun run test` instead to check the workflow without contacting either service.

## What is already wired

- `apps/web/src/routes/api/auth/$` mounts Better Auth for TanStack Start.
- `startCheckout` in `apps/web/src/lib/server/shop-functions.ts` creates a Stripe Checkout Session for a registered customer with a linked player.
- `apps/web/src/routes/api/stripe/webhook` handles Stripe webhooks and updates entitlements.
- `apps/web/src/lib/server/enderdash.ts` sends console execution requests to Enderdash through the Enderdash HTTP API.
- `apps/web/src/lib/server/product-config.ts` maps shop products to Stripe price IDs and command templates.
- `apps/web/src/lib/server/schema.ts` defines the Drizzle schema used on D1.
- `apps/web/cloudflare.config.ts` defines the Worker runtime and D1 binding.

## Important bindings and local vars

- `DB`: Cloudflare D1 database binding
- `BETTER_AUTH_URL`: public URL of EnderShop
- `BETTER_AUTH_SECRET`: Better Auth secret
- `STRIPE_SECRET_KEY`: Stripe secret key
- `STRIPE_WEBHOOK_SECRET`: Stripe webhook signing secret
- `STRIPE_PRICE_*`: Stripe price IDs for the sample products
- `ENDERDASH_BASE_URL`: Enderdash app base URL
- `ENDERDASH_API_KEY`: Enderdash API key sent as `x-api-key`
- `ENDERDASH_ORGANIZATION_ID`: Enderdash organization scope for fulfillment
- `ENDERDASH_SERVER_ID`: Enderdash server scope for fulfillment
- `SHOP_SOCIAL_IMAGE_URL`: absolute or site-relative social preview image URL (defaults to `/social-card.png`)
- `SHOP_COMPANY_*`: provider details used by the legal pages

## Product and fulfillment mapping

Set all nine `STRIPE_PRICE_*` bindings from the local example. Use one-time prices for Prime, Elite, Apex and the three upgrades. Use monthly prices for Prime Ultra, Elite Ultra and Legend. Match each Stripe price to the amount and billing interval displayed in [the catalog](apps/web/src/lib/shop/catalog.ts).

Check the [product mappings](apps/web/src/lib/server/product-config.ts) and [LuckPerms groups](apps/web/src/lib/server/shop-state.ts) against your server. An upgrade cancels the existing Ultra subscription before applying the new rank.

## Verify checkout and delivery

Configure Stripe to send signed events to `/api/stripe/webhook` on the shop origin. Use the signing secret for that destination. Subscribe to all five events.

| Event                                      | Shop behavior                                                                                                                                 |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `checkout.session.completed`               | Start delivery if the session is complete and the payment status is `paid` or `no_payment_required`. An unpaid checkout waits for the result. |
| `checkout.session.async_payment_succeeded` | Start delivery once the payment clears.                                                                                                       |
| `checkout.session.async_payment_failed`    | Show payment failure without sending rank commands.                                                                                           |
| `customer.subscription.updated`            | Revoke Ultra when its status changes to canceled, incomplete expired, past due or unpaid.                                                     |
| `customer.subscription.deleted`            | Remove the canceled subscription’s Ultra group.                                                                                               |

The return page checks the signed-in customer’s delivery status. Opening the page never grants a rank. See [Stripe’s fulfillment guide](https://docs.stripe.com/checkout/fulfillment?ui=full-page) for delayed payments and local event forwarding.

D1 stores each event ID and a separate `checkout:<user ID>:<session ID>` entry in `stripe_event`. Two events for the same checkout cannot start delivery at the same time. A successful delivery keeps its claim.

If delivery fails, the shop releases the event ID for replay. A replay can repeat commands that already ran. Check the Stripe event, the server log and the player’s actual groups before a manual replay. When a command succeeds but the final database write fails, the status can stay at `delivering`. Reconcile that order manually. Asking the customer to pay again can create a second order.

## Drizzle and D1

Edit [the schema](apps/web/src/lib/server/schema.ts) first. Run `bun run --cwd apps/web db:generate`, review the generated files, then run `bun run --cwd apps/web db:apply:local`. The Worker does not create tables at startup.

Before deploying to your own Cloudflare account, replace the example D1 ID in `apps/web/cloudflare.config.ts` and both migration scripts in `apps/web/package.json`. Confirm the target database before running `bun run --cwd apps/web db:apply:remote`. The deploy workflow does not apply migrations.

## Cloudflare deployment

The Deploy workflow builds the monorepo and deploys `apps/web` with the [`cf` CLI](https://developers.cloudflare.com/cf/).
Pushes to `main` deploy production. Pull requests from this repository can deploy previews.
It needs the `CLOUDFLARE_API_TOKEN` secret, an account API token that can edit Workers scripts and D1.

To deploy by hand, sign in with `bunx cf auth login` and run:

```bash
bun run --cwd apps/web deploy
```

Before production deployment, replace the placeholder values in `cloudflare.config.ts` and move sensitive values to Worker secrets with `bindings.secret()` where appropriate.

## Legal routes

The storefront includes:

- `/legal/terms`
- `/legal/privacy`
- `/legal/cookies`
- `/legal/imprint`

## Contributing and support

Read [the contribution guide](CONTRIBUTING.md) for development and review.
Use [the support guide](SUPPORT.md) for questions and issue routing.

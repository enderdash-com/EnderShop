# EnderShop

EnderShop is a TanStack Start monorepo configured for Cloudflare Workers.

It now uses:

- `@cloudflare/vite-plugin` for Workers-compatible local development and build output
- Cloudflare D1 for persistence
- Drizzle ORM for schema and query access
- Better Auth with anonymous guest sessions and email/password accounts
- Stripe Checkout for one-time and subscription rank products
- Enderdash console execution for fulfillment
- shadcn/ui on the Base UI primitive layer with Tailwind CSS v4 and RTL support

## Check a change before deployment

Run `bun run test` from the repository root. The web tests use local fixtures for checkout, Stripe webhook replay, account validation and Enderdash fulfillment. They require no live payments or game server. Pull requests and pushes run the same tests before building a preview or deploying to production.

The included payment flow supports Stripe Checkout. A different provider needs its own checkout, webhook verification and fulfillment tests.

## Workspace

- `apps/web`: the storefront, Worker config, auth routes, Stripe handlers, D1 access, and fulfillment code
- `packages/ui`: shared Base UI / shadcn components and global styles

## Quick start

1. Copy `apps/web/.dev.vars.example` to `apps/web/.dev.vars`.
2. Replace the placeholder Stripe, Enderdash, and legal/company values.
3. Install dependencies:

```bash
bun install
```

4. Generate Cloudflare Worker types:

```bash
bun run --cwd apps/web cf-typegen
```

5. Start local development:

```bash
bun run dev
```

The app runs through Vite in the Workers runtime via the Cloudflare Vite plugin.

## What is already wired

- `apps/web/src/routes/api/auth/$` mounts Better Auth for TanStack Start.
- `apps/web/src/routes/api/shop/checkout` creates Stripe Checkout Sessions.
- `apps/web/src/routes/api/stripe/webhook` handles Stripe webhooks and updates entitlements.
- `apps/web/src/lib/server/enderdash.ts` sends console execution requests to Enderdash over its tRPC HTTP API using an API key.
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

Public shop metadata lives in:

- `apps/web/src/lib/shop/catalog.ts`

Stripe and Enderdash fulfillment mapping lives in:

- `apps/web/src/lib/server/product-config.ts`

If you want different rank names or command templates, update that server config file.

## Drizzle and D1

The Drizzle schema lives in:

- `apps/web/src/lib/server/schema.ts`

The Drizzle config lives in:

- `apps/web/drizzle.config.ts`

Generate future migrations with:

```bash
bun run --cwd apps/web db:generate
```

The current scaffold also bootstraps its tables at runtime so a fresh D1 database can come up during early development without a separate migration step.

## Cloudflare deployment

The Deploy workflow builds the monorepo and deploys `apps/web` with the [`cf` CLI](https://developers.cloudflare.com/cf/).
Pushes to `main` deploy production, and other branch pushes upload a preview version.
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

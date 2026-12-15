# Repository instructions

## Required Lefthook setup

- Use Lefthook as the default Git hook manager for this repository.
- Before other project work, install the dependencies needed by the hooks.
- From the repository root, run `bunx --no-install lefthook install`.
- Run `bunx --no-install lefthook validate` and `bunx --no-install lefthook check-install` successfully.
- Make sure that Git's effective hook directory contains executable Lefthook hooks, including every configured commit hook.
- If hooks are missing, outdated, disabled, or fail installation checks, refuse all other project work.
- While blocked, only perform the setup and diagnostics needed to install and verify the hooks.
- Never bypass hooks with `--no-verify`, `-n`, environment variables, or configuration changes.
- Let the hooks finish and fix failures before committing or pushing.

## Server workflows and Effect

- Compose fallible shop workflows as native Effect v4 programs. Keep pure calculations and React rendering as ordinary functions.
- Supply dependencies through `ShopDatabase`, `ShopSettings`, `EnderdashGateway`, `StripeGateway`, and `ShopSession`.
- Use `runShopEffect` only at HTTP, TanStack, or Better Auth callbacks. Compose Effects directly inside services.
- Keep typed failures and their causes inside services. The runtime boundary exposes public messages without private provider or database details.
- Wait for submitted D1 statements before releasing their resources. Use atomic D1 batches for related writes.
- Preserve sequential fulfillment, Stripe event deduplication, and failed-event replay. Do not retry payment mutations or console commands automatically.
- Finish submitted mutations and their saved results before cancellation returns. Use scoped resources and the Effect clock for HTTP deadlines.
- Use Enderdash's `/api/http/servers/` endpoints with a user API key. Validate responses and preserve uncertain command outcomes.
- From `apps/web`, run `bun test src/lib/server/*.test.ts src/lib/shop/input-schemas.test.ts` for workflow behavior.
- From the repository root, run `bun run build` for the production build and type checking. Run `bun run lint` separately.
- `bun run lint:effect` runs the type-aware Effect pass from `.oxlint-effect.json`. It must report zero findings, including warnings. `bun run lint` includes it.
- The Effect pass also bans control flow that bypasses typed errors, in source and tests:
  - `effect-native/no-throw`: fail with a `Schema.TaggedError` through `Effect.fail` instead of `throw`.
  - `effect-native/no-try`: use `Effect.try`, `Effect.tryPromise`, `Result.try` or `Effect.ensuring` instead of `try`/`catch`/`finally`.
  - `promise/prefer-await-to-then`: compose Effects instead of `.then`, `.catch` and `.finally` chains. Ignore the rule's hint about `await`. The rule also flags `Effect.catch`; use `Effect.catchTag` or `Effect.catchIf`.

  The first two come from the oxlint JS plugin in `lint/effect-native.mjs`. Keep a `throw` or `try` only where an outside API requires it, with a line exception that gives the reason, such as `throw redirect()` in a TanStack Router `beforeLoad`.

## React conventions

- Use PascalCase for React component names. Match the existing component filename convention.
- Use kebab-case for new hook and utility filenames, unless this repository documents another convention.
- Use stable domain identities as React keys. Do not use array indexes as keys.
- Use an existing `generateN` helper or stable placeholder IDs for fixed skeleton slots.
- Keep page structure, headings, navigation, labels, and independent content mounted while data loads.
- Show skeletons only for unresolved values, rows, and permission-dependent actions. Do not block a page on its slowest query.

## Tailwind spacing

- Use `gap-*` utilities for spacing between elements. Do not use `space-*` utilities.

## shadcn/ui

- For shadcn/ui work, use the `shadcn` skill and component documentation.
- Compose existing shadcn/ui components before writing custom primitives. Use `Field`, `InputGroup`, and `Item` where appropriate.
- Edit `components/ui` freely. Turn a repeated pattern into a variant or prop instead of a call-site restyle. Change an existing default only on purpose, and check its other consumers.

## UI lint policy

`@shadcn/lint` runs through Oxlint with the rules in `.oxlintrc.json`.

- Prefer component variants and props over `className` restyles. Components accept layout classes only. Add a variant in `packages/ui/src/components` when a restyle repeats.
- Do not use arbitrary variants such as `[&>li]:border-b` or the important modifier such as `gap-0!`. They hide a fight with the component's own classes. Fix the conflict instead.
- Use theme tokens from `packages/ui/src/styles/globals.css` instead of raw colors, inline styles, or arbitrary values such as `text-[10px]`. Add a token when a value repeats.
- Every lint exception needs a reason comment: a per-file override, a contract allowance, a `no-arbitrary-values` allow entry, or a disable comment.
- `bun run lint:ui-exceptions` fails when the exceptions grow. The counts in `scripts/check-ui-lint-exceptions.ts` may only go down.
- The lint rules cannot see CSS `@apply`. The same check counts arbitrary values and raw palette colors inside `@apply` in package stylesheets. Use theme tokens there too.

## Design skills

- For visual design work, use `frontend-design`.

## Cloudflare tooling

- Use `cf` for direct Cloudflare CLI commands. Prefer existing package scripts for project workflows.
- For new Cloudflare configuration, prefer `cloudflare.config.ts`. Preserve existing configuration formats during unrelated work.

## Drizzle migrations

- Edit the schema referenced by `apps/web/drizzle.config.ts` first.
- From `apps/web/`, run `bunx --bun drizzle-kit generate --name <migration-name>`.
- Treat `apps/web/drizzle/` SQL and metadata as generated output. Do not hand-edit them.
- Commit generated migration artifacts together, exactly as Drizzle produces them.
- Check the deployment workflow before applying migrations. Do not assume a push applies them automatically.

## Effect server workflows

- Run app tests with `bun run --cwd apps/web test`. Run `typecheck`, `lint`, and `build` from the same package before committing server changes.
- Business operations in `src/lib/server` return native Effect programs. Use `Context.Service` capabilities for settings, D1, Stripe, Enderdash, and the current session. Keep pure catalog, rank, and command helpers direct.
- Call `runShopEffect` only at TanStack, HTTP, or Better Auth boundaries. Supply the session from the current request. Do not start nested runtimes inside services.
- Resolve Worker settings lazily so profile operations do not require payment or game-server secrets.
- D1 statements and submitted Stripe or game-server mutations must settle before cancellation returns. Keep webhook processing and claim release in one protected region. Never add transport retries to mutations.
- Preserve Stripe event deduplication and release the event marker after failed processing. A replay can repeat earlier completed fulfillment commands. Do not claim exactly-once fulfillment or add automatic reconciliation without durable checkpoints.
- Use the Enderdash HTTP API at `/api/http/servers/…` with `X-API-Key`. Decode responses with Effect Schema, bound body reads and deadlines, and close readers on interruption. Distinguish rejected and uncertain command outcomes.
- Use local Miniflare D1 tests with the committed migrations for persistence behavior. Test public outcomes, mutation order, replay, partial failure, cancellation, and request isolation.

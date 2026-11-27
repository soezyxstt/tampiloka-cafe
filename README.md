# Tampiloka Cafe

Option A pnpm monorepo where `@tampiloka/cafe-core` is the single source of truth for Menu, Ordering, POS, Kitchen, Tables, Attendance, DB, and APIs, while each client app owns its branding, landing page, and content.

## Structure

- `packages/cafe-core` (`@tampiloka/cafe-core`): Shared UI components, domain rules, DB/service layer, reusable Next.js page/API route handlers (`routes/pages/*`, `routes/api/*`), and `createCafeNextConfig`.
- `packages/ui-core` (`@tampiloka/ui-core`): Shared primitives and demo toolbar shell.
- `packages/storage` (`@tampiloka/storage`): Storage adapters (S3, UploadThing, Turso).
- `apps/demo` (`@tampiloka/cafe-demo`): Public interactive showcase built with Vite.
- `apps/starter` (`@tampiloka/cafe-starter`): Reference Next.js client app with a custom landing page and thin route wrappers delegating to `@tampiloka/cafe-core`.

## Common commands

```bash
pnpm install
pnpm dev:starter
pnpm build:starter
pnpm dev:demo
pnpm build:demo
pnpm typecheck
pnpm test:core
```

## Create a new cafe client app

Scaffold a new client app under `apps/<slug>` from `apps/starter`:

```bash
pnpm new-cafe --slug kopi-senja --name "Kopi Senja" --short-name KS --theme rounded --color "#8C3B24"
```

Then install workspace links and start the new app:

```bash
pnpm install
pnpm --filter @tampiloka/cafe-kopi-senja dev
```

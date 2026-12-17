# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

The user, the docs, the comments in UI code, and the commit messages all use Traditional Chinese (繁體中文). Reply in Traditional Chinese and keep new user-facing strings and docs in it.

## Two independent projects

| Directory | Stack | Status |
| --- | --- | --- |
| `/` (root: `src/`, `web/`, `tests/`) | Google Sheets + Google Apps Script (TypeScript → `dist/` via clasp) | Original version, rarely changed |
| `cloudflare-pwa/` | Offline-first PWA (Vite) + Cloudflare Workers (Hono) + D1 | **Where almost all work happens** |

They share no code or dependencies. Each has its own `package.json`, lockfile and CI job. Unless a task names the GAS project, assume `cloudflare-pwa/`.

## Commands

### cloudflare-pwa (run inside `cloudflare-pwa/`, Node 22+ required — tests use `node:sqlite`)

```bash
npm run typecheck                              # tsc --noEmit (covers worker, web, shared, tests)
npm test                                       # vitest run (all tests/**/*.test.ts)
npx vitest run tests/pin-verify.test.ts        # one file
npx vitest run tests/pin-verify.test.ts -t "H2" # one test by name
npm run build:web                              # Vite build → dist/web (also injects SW precache manifest)
npm run test:e2e:pwa                           # build + Playwright: offline open & update prompt
npm run test:e2e:ui                            # build + Playwright: click every entry in both UI variants
npm run dev:web / npm run dev:worker           # local dev
npm run db:migrate:local                       # apply D1 migrations locally
```

E2E scripts `require('playwright')`, which is not a dependency; CI installs it with `npm install --no-save playwright`.

Run the e2e scripts under a UTF-8 locale (e.g. `LANG=C.UTF-8 LC_ALL=C.UTF-8 npm run test:e2e:ui`). With `LANG` unset, Chromium falls back to the filename `download` for any non-ASCII download name, so `classic: download produces a 1080 × 1440 PNG` fails on the Chinese filename even though the PNG is correct. GitHub Actions already uses a UTF-8 locale.

CI (`.github/workflows/ci.yml`) runs typecheck → unit tests → build → both e2e scripts. Deploy (`deploy.yml`) runs only after CI passes on `main` plus manual approval; it applies D1 migrations, then runs `wrangler deploy`. `wrangler.toml` is gitignored; `wrangler.toml.example` is the template (crons, assets `run_worker_first`, bindings).

### Root GAS project

```bash
npm run typecheck
npm run build          # scripts/build.mjs → dist/ (tests read dist/, so build first)
npm test               # node --test tests/*.test.mjs
npm run push           # build + clasp push
```

## cloudflare-pwa architecture

- `worker/`: the Cloudflare Worker. `index.ts` builds the Hono app with `createApp()` (all `/api/*` routes) and exports `scheduled()` for the cron jobs (monthly recurring entries, daily FX and Taiwan stock quotes, US quotes, month-end net-worth snapshot). `sync.ts` is the server side of sync. `auth.ts` covers passwords (PBKDF2), sessions, invites, admin reset codes, PIN and WebAuthn. `automation.ts` is the cron logic and `market.ts` fetches quotes.
- `shared/`: pure, framework-free domain logic and types (`types.ts`) used by **both** worker and web. Put calculations here, not in UI modules.
- `web/src/`: the PWA.
  - `main.ts` bootstraps the app.
  - `db/localDb.ts` is the IndexedDB store (`LocalFinanceDB`), one database per user (`personal-finance-pwa-db:<userId>`).
  - `sync/syncEngine.ts` is the client sync engine: local state, the outbox, conflicts, and auth/PIN meta transactions.
  - `sync/crossTab.ts` handles multi-tab coordination.
  - `ui/*` holds the tab and modal modules.
  - `version.ts` holds the version constants and release notes.
- `migrations/NNNN_*.sql`: D1 schema, applied in order.
- `docs/`: design specs. Each feature has an `SDD_*.md` that is written and reviewed before implementation; `DATABASE_SCHEMA.md` describes the current schema. Read the relevant SDD before changing a feature. Work packages are named "Pkg X" (e.g. Pkg H1/H2) and referenced by section numbers (§3.3) in code comments.

### Sync model (spans worker/sync.ts, worker/entityRegistry.ts, web/src/sync/syncEngine.ts)

- Offline-first: every edit is applied to IndexedDB immediately and queued in an outbox. `POST /api/sync` sends the mutations and receives a delta.
- Optimistic locking: rows carry a server-assigned `version`, and mutations send the `baseVersion` they last saw. A mismatch makes the server return a conflict, which the client keeps and shows in the conflict UI. Other mutations in the same batch still apply. The server also sets `updated_at` (device clocks are never trusted).
- Per-user `change_seq` and `data_epoch` in `user_sync_state` drive incremental deltas and full resets.
- `worker/entityRegistry.ts` (`SYNC_ENTITY_METAS`) is the single source of truth for synced tables. Register a new synced entity there; don't hand-wire it into individual sync paths.
- Multi-tenant isolation: every finance table is keyed by `(user_id, ...)` and scoped to the session user. Shared ledgers (`worker/sharedLedgers.ts`) are the only cross-user exception.
- Auth and lock-screen meta (`AUTH_META_FIELDS` in `localDb.ts`) is written only through dedicated transactional engine methods, so a stale tab cannot revert a PIN or biometric change.

### Two UI variants (經典版 / 簡潔版)

Both variants share the same data, sync and logic; only the entry points differ (`ui/uiVariant.ts`). When adding a feature:
1. Implement the feature once.
2. Add an entry to `web/src/ui/featureEntries.ts` with both the classic and simple entry points. Also fill in its finder info (`area`, a one-line `summary`, `keywords`, and `help` if a help section covers it) so it shows up in 🔍 找功能; `tests/feature-entries.test.ts` checks the lengths and limits. If the simple entry is a row on the "更多" (More) page, `MORE_ACTIONS` in `moreTab.ts` must handle it, or TypeScript fails.
3. Secondary fields on the entry form get the `qa-advanced` class, so the simple variant hides them under "更多選項".
4. `tests/feature-entries.test.ts` and `tests/e2e/ui-variants.e2e.mjs` check that both entries exist and work.

### Tests

Worker API tests run the real Hono app (`createApp()`) against `tests/helpers/mockD1.ts`, an in-memory `node:sqlite` database that applies the real `migrations/`. Client tests use `fake-indexeddb` with the real `LocalFinanceDB` and `SyncEngine`.

## Conventions

- **Migrations must be backward compatible** (additive `ADD COLUMN ... NOT NULL DEFAULT ...`, new tables). Never drop or rename columns, because `npm run rollback` deploys an older Worker against the already-migrated D1.
- **Releases bump all of these together**:
  - `cloudflare-pwa/package.json` `version`
  - the `APP_VERSION` fallback in `web/src/version.ts`
  - a new first entry in `VERSION_HIGHLIGHTS` (Traditional Chinese, stating whether a DB migration is needed)
  - the header of `docs/DATABASE_SCHEMA.md`

  A new migration also bumps `DB_SCHEMA_VERSION`, which a test checks against the latest migration filename.
- The service worker cache name comes from a build hash (`vite.config.ts`); don't bump `SW_CACHE_VERSION` by hand.
- Commit style: `feat(pwa): ... (vX.Y.Z)`, `fix(pwa): ...`, `docs(pwa): ...`, with the summary often in Traditional Chinese.
- PRs follow `.github/pull_request_template.md`: whether a migration is needed, and whether both UI variants were checked.
- The repo is public: never commit `wrangler.toml`, `.clasp.json`, or secrets (`SETUP_SECRET`, VAPID/AI keys are Worker secrets).

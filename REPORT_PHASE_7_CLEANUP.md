# Phase 7 admin cleanup

## API changes

| Endpoint | New read and compatibility behavior |
| --- | --- |
| `GET /api/admin/users/:id` | `worker/accounts/admin-routes.ts` counts `user_plans` rows marked active in D1 mode, matching the former status-based binding count. Pending and expired rows with stored status active still contribute to this count. Paused and revoked rows do not. `getAdminSubscriptionPlanSummary` in `worker/plans/admin-summary.ts` joins instances to their definitions and reads group membership from `plan_node_groups`. It picks the most recently updated active candidate first, then the most recently updated assignment. The six states keep the previous precedence, including disabled before the time-window checks, inclusive starts, and exclusive expiry. `current` is populated only for active instances. Both assignment timestamps use ISO strings and permanent expiry is null. |
| `DELETE /api/admin/catalog/groups/:groupId` | The delete handler reads definitions and their group links once via `groupPlanReferences` in `worker/plans/service.ts`. Any reference blocks deletion, including a disabled or archived definition. The 409 `GROUP_IN_USE` response keeps the existing message format and detail fields. The `templates` and `activePlans` counters come from nonarchived template imports and enabled legacy-plan imports, respectively. All linked definitions appear in `plans`. An unreferenced group still returns 204. |
| `POST /api/admin/catalog/groups/preview` | The preview handler uses `plansUsingGroup` and counts nonarchived definitions with links to the group, including disabled definitions. This replaces the former nonarchived template count. A preview for a new group still reports zero. |

The detail DTO uses instance and definition IDs and the definition's name, description, group IDs, timestamps, and enabled status. Duration in seconds rounds up to whole days and a permanent definition has a zero-day display value. Imported limits come from migration metadata when present. Other definitions use zero for the unavailable legacy limit and sort fields. Explicit trial instances map to `trial`. Other instance sources map to `admin` to fit the existing two-value field. Imported bindings carry the source `migration`.

The user-facing entitlement route and legacy plan actions still share the legacy summary. Those actions write template bindings, so changing their summary to read plan instances would disconnect their responses from their writes. The purge guard explicitly called out in the brief now checks for retained instances, owned definitions, and subscription tokens. The existing independent archive guard is still required for the current purge policy because archived subscriptions were excluded from backfill. The user listing and expiry filter are outside the three endpoint changes.

## Verification

All verification ran from the repo root without `.dev.vars`. Temporary dependency-cache directories were placed inside the worktree.

- `XDG_CONFIG_HOME="$PWD/.wrangler/phase7-xdg" npm run check` passed with zero errors and lint warnings.
- `XDG_CONFIG_HOME="$PWD/.wrangler/phase7-xdg" npx vitest run --config development/vitest.config.ts development/tests/worker/{entitlements,unified-subscription,plan-migration,admin-accounts,d1-admin-users,catalog-api,plan-admin,account-security}.test.ts` started zero tests. All eight worker pools failed to start because the sandbox denied listening on `127.0.0.1` with `EPERM`.
- `CHROMIUM_PATH=/usr/bin/chromium npx playwright test --config development/playwright.config.ts admin-frontend.spec.ts phase4-business.spec.ts modal-p2.spec.ts` started zero tests. The configured dev-server command resolved Vite from the wrong directory. Launching Vite directly from the repo root with `node ./node_modules/vite/bin/vite.js --host 127.0.0.1 --port 4173 --strictPort` hit a sandbox denial at `uv_interface_addresses`.
- A Node SQLite smoke test used the migration schema and the bundled admin summary. It passed assertions for all six states, active-candidate selection, permanent expiry, trial source, and definition fields. `git diff --check` passed.

The worktree contains the changes. The brief requires passing integration verification before committing, and this sandbox also denies creation of `.git/index.lock`. The external completion log is outside the writable scope.

## Verification (coordinator re-run, 2026-11-29)

Codex sandbox could not start Vitest pools (EPERM on 127.0.0.1) or the Playwright dev server, so the coordinator re-ran verification outside that sandbox, from the repo root without .dev.vars:

- npm run check: 0 errors (78 pre-existing oxlint warnings).
- npx vitest run on 8 files (entitlements, unified-subscription, plan-migration, d1-admin-users, plan-admin, catalog-api, admin-accounts, account-security): 8 files passed, 59 tests passed, 0 failed.
- Playwright: not re-run. The change is worker read logic only, no frontend change; the three endpoints are covered by the Vitest files above.

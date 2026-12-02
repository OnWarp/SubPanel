# Home notices and service stats

Branch task/home-top-notices-split-stats, based on 7d92cfc.

## Change list

- src/features/user/HomePage.tsx renders the existing notices section first below the page header. The existing notices source, links, empty state and error state are preserved.
- src/styles/pages-user-d.css keeps the service stats in two equal-width columns at all viewport widths and allows long text to wrap. The mobile stacked-card divider applies only to the legacy stat grid.
- development/tests/browser/home-top-notices-split-stats.spec.ts covers the notice position, stat alignment and widths, both destination URLs, and the empty notices response. It also captures the homepage at 390px and 1440px in light and dark mode.
- development/screenshots/home-top-notices-split-stats/ holds the eight before and after captures.

## Validation (coordinator, outside the sandbox)

- npm run check: 0 errors, 74 pre-existing lint warnings in other files, exit 0.
- vitest full: 689 passed, 12 failed, 1 skipped. All 12 failures were beforeEach hook or test timeouts under box load 8-11. Re-running the 4 failing files: entitlements, plan-regression and unified-subscription pass; only spa-fallback still fails (8 timeouts). Clean-baseline stash run of spa-fallback alone: 4 failed, 31 passed, same timeout mode. Baseline flake confirmed, not a regression.
- Playwright new spec: 7 passed, exit 0, against a dedicated vite dev server on port 4174. Two earlier test-e2e runs on port 4173 were invalid: another parallel line held 4173, so the tests ran against that line server with the old layout. The dedicated-port run is the valid one.
- Before captures: taken with the two source files stashed (clean 7d92cfc), same spec, same mocks. The 390px light capture test hit its 30s budget, but its PNG was written and visually verified as the old layout.
- stage3 spec: 4 passed.
- stage4 captures: not fully green under current box load (13-20). 30s runs failed 4 of 4 on this branch at progressively later steps (overview skeleton, rename button), baseline failed 1 of 4 (scrollWidth poll timeout), and a 90s test timeout plus 15s expect timeout run passed 3 of 4 with the last one a pure 90s timeout and no assertion error. The spec is untouched by this line and the stage4 screenshots were restored to HEAD. Cause is load and the 30s test budget, not this change; re-run on a quiet box.
- Visual check: before and after PNGs compared by eye. After: notices on top, stats side by side at 390px and 1440px, light and dark. Before: stacked stats at 390px, notices below the reminder section.
- Port note: test-e2e hardcodes port 4173 and its fetch loop accepts any server already there, so parallel lines can silently validate against each other code. This line validated on a dedicated 4174 vite plus a temporary config; the temporary configs were deleted and not committed.

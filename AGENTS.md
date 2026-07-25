# AGENTS.md — powermaster / datatable

Shared context for AI coding agents. **Single source of truth.** Claude Code loads it via
`CLAUDE.md` (`@AGENTS.md`); point Antigravity's workspace rules/memory at this same file.
Edit here once and both tools follow it.

## What this is
`powermaster` is a Dataverse (Power Platform) solution that packages one React-based
**virtual PCF control** named `datatable`. All code lives under `powermaster/` — that folder
is the git repo. Workspace root (Claude Code cwd): `c:\Users\KR\Workspace\pcf`. The control:
`powermaster/controls/datatable`.

## Architecture (two layers)
- **Host adapter** — `controls/datatable/datatable/index.ts`: consumes the PCF `Context`,
  transforms datasets + scalar inputs into props, owns paging/search/sort/filter state, emits
  outputs and raises events.
- **Presentation** — `controls/datatable/datatable/datatable.tsx`: all UI. Uses
  `@tanstack/react-table` for row/cell modeling **only** (never for fetching). Handles
  drag-to-reorder, column resize, selection, skeletons, and action buttons.
- Sorting, searching, filtering and paging are **server-driven** through the PCF dataset
  APIs — do not reimplement them purely in React.
- Three datasets: `items` (rows), `actionConfig` (action-button columns), `columnConfig`
  (column order).
- Icons are string-driven via `@radix-ui/react-icons` (resolved by name; aliases supported).
- React is pinned to `16.14.0` (platform library) — do not change.

## Visual style (Radix Themes light)
Self-contained inline styles (`React.CSSProperties`) — no external CSS files. Design tokens
live in the `RX` object in `datatable.tsx`: a **slate** neutral scale + **blue** accent,
hardcoded (Radix Themes can't be bundled into a virtual control). Conventions to preserve:
- No vertical gridlines; rows separated by a single hairline. Header: white background,
  muted slate-11 text, 12px, weight 600. Footer: white.
- **Flat container:** the border sits on the outer `root`, while a separate inner `clip`
  layer owns `border-radius` + `overflow:hidden`. This split avoids the corner seam that
  border + radius + overflow render together on one element — keep them separate.
- Action-button `PALETTES` map to real Radix color scales (solid/soft/outline/surface/
  ghost/classic each read correctly).
- Column drag handle is `DragHandleDots2Icon`; skeletons use an animated shimmer; controls
  have accent focus rings.
- Makers can override per-section styles via the `tableStyles` JSON input (merged as `sx.*`).
  Keep those merge points intact.

## Build & deploy
- **Local build / typecheck:** `cd controls/datatable && npm run build`
- **Deploy:** from `powermaster/` run `node scripts/deploy.mjs`
  - Bumps the PCF manifest version and stamps the display name `datatable (vX.Y.Z)` (a
    freshness check), bumps the solution version, `dotnet build -c Release`, then imports the
    **managed** package with `--publish-changes`.
  - `node scripts/deploy.mjs --build` → build only, no environment contact.
    `--unmanaged` → import the unmanaged package instead.
  - Target environment = whatever `pac auth` currently has selected (set
    `PAC_ENVIRONMENT_URL` to pin one). Presently authenticated to **REDACTED-ENV**
    (`https://<your-org>.crm.dynamics.com/`).
- **Every deploy bumps the version** — intentional; PCF resources can appear stale after
  import, and the stamped display name makes the live build verifiable.

## Gotchas
- Shell is **Windows PowerShell 5.1** — no `&&` chaining; `deploy.mjs` orchestrates in Node
  for exactly that reason.
- `pac solution import` exits 0 even on failure — `deploy.mjs` parses its output for
  errors. Trust that check, not the raw exit code.
- Lookup cells: prefer the logical column's raw value, then extract the `name`; use
  `getFormattedValue` only as a fallback. Never use the GUID for display text.
- eslint `@typescript-eslint/no-unused-vars` is intentionally **off**.

## Current work in progress
- A schema-driven **filter panel** is being added using `@rjsf/core` + `@rjsf/validator-ajv8`
  — see `enableFilter` / `onFilterApply` / `onFilterClear` in `datatable.tsx` (and the
  matching wiring expected in `index.ts` / the manifest).

## Key files
- `controls/datatable/datatable/datatable.tsx` — UI + styling
- `controls/datatable/datatable/index.ts` — PCF adapter / state machine
- `controls/datatable/datatable/ControlManifest.Input.xml` — inputs, outputs, events, version
- `scripts/deploy.mjs`, `scripts/bump-pcf-manifest-version.mjs`, `scripts/bump-solution-version.mjs`
- `.claude/instruction.md` — exhaustive from-scratch rebuild brief (background, not day-to-day)

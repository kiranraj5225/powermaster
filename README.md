# powermaster

Dataverse solution packaging the **datatable** PCF control — a React-based, dataset-backed
table with server-driven paging, sorting, search and filtering, configurable action-button
columns, per-column widths and visibility, row selection, drag-and-drop reordering, theming,
and Excel export.

## Features at a glance

| Area | What you get |
| --- | --- |
| **Data** | Server-driven paging, multi-column sort, type-aware search, a rule-builder filter. Lookup columns display, sort, filter and search by the related record's name. |
| **Columns** | `columnConfig` drives order, labels, visibility, export, fixed/min widths and resizability. Drag to reorder, drag to resize, `onColumnExpand` reports the result. |
| **Actions** | `actionConfig` builds button columns — any Radix icon, six variants, theme-aware colours, icon-only buttons, click-once with a spinner, `visibleWhen`/`enabledWhen` expressions. |
| **Appearance** | Four density presets, accent/primary/secondary colours, per-section typography, toolbar alignment, half-weight gridlines, transparent scrollbars, plus a `tableStyles` JSON escape hatch with a [HeroUI preset](controls/datatable/styles/heroui.json). |
| **Output** | `SelectedActionRow` gives every column of the clicked row as an object — `Self.SelectedActionRow.field`, no parsing, no row selection side effect. |
| **Feedback** | Row skeletons and a progress bar on every re-query, with a minimum display time so fast actions still register. |

Full documentation, every property, and copy-paste Power Fx samples are in
**[controls/datatable/README.md](controls/datatable/README.md)**.

## Download

Prebuilt packages live in [`dist/`](dist).

| Package | Use it for |
|---|---|
| [powermaster_1.0.32-unmanaged.zip](https://github.com/kiranraj5225/powermaster/raw/main/dist/powermaster_1.0.32-unmanaged.zip) | Development environments, where you still want to edit the solution. |
| [powermaster_1.0.32-managed.zip](https://github.com/kiranraj5225/powermaster/raw/main/dist/powermaster_1.0.32-managed.zip) | Test, UAT and production, where the solution should be locked. |

> **Pick one mode per environment and stay with it.** Dataverse refuses to import a package
> whose mode differs from the solution already installed:
> *"The solution is already installed on this system as a managed solution and the package
> supplied is attempting to install it in unmanaged mode."* Switching means uninstalling the
> existing solution first, which removes its components until the new import completes.

### Install

**Maker portal** — Power Apps → **Solutions** → **Import solution** → browse to the zip →
**Next** → **Import**.

**CLI**

```bash
pac auth create --environment https://<your-org>.crm.dynamics.com/
pac solution import --path powermaster_1.0.32-unmanaged.zip --publish-changes
```

Then in a canvas app: **Insert** → **Get more components** → **Code** → **datatable**.

## Repository layout

```
powermaster/
  .vscode/tasks.json                  # build / deploy tasks
  controls/datatable/                 # the PCF control (React + TanStack + Radix icons)
    datatable/                        # source: index.ts (adapter) + datatable.tsx (UI)
    datatable/__tests__/              # jest unit tests (npm test)
    styles/heroui.json                # ready-made tableStyles presets
    sample-data/                      # CSVs for the local PCF harness
  PROGRESS.md                         # changelog, newest first, with rationale
  dist/                               # published solution packages
  scripts/
    deploy.mjs                        # bump → build → import
    bump-pcf-manifest-version.mjs     # control version + display name
    bump-solution-version.mjs         # solution <Version> in Solution.xml
    name-solution-artifacts.mjs       # stamps zips with name + version
  src/Other/                          # solution metadata
  powermaster.cdsproj                 # Dataverse solution project (builds Both modes)
```

## Contributing safely

This repo is public. Before your first commit:

```bash
node scripts/install-hooks.mjs      # installs a pre-commit secret scan
node scripts/check-secrets.mjs --all
```

The hook blocks any commit containing a Dataverse org URL, a tenant account, a client secret
or a bearer token. Environment targeting belongs in `PAC_ENVIRONMENT_URL` or `pac auth`, never
in a tracked file — use `https://<your-org>.crm.dynamics.com/` in documentation.

## Prerequisites

- Node.js + npm
- .NET SDK with MSBuild support for Dataverse solution projects
- Power Platform CLI (`pac`), with an authenticated profile for the target environment

## Local development

```bash
cd controls/datatable
npm install
npm run build      # one-shot build
npm test           # unit tests
npm run start      # PCF test harness — load the CSVs in sample-data/
```

## Build and deploy

```bash
node scripts/deploy.mjs --build       # build both packages, touch no environment
node scripts/deploy.mjs               # build, then import the managed package
node scripts/deploy.mjs --unmanaged   # import the unmanaged package instead
```

Or use the VS Code tasks in `.vscode/tasks.json`. Each run bumps the control version and the
solution build number, writes `powermaster_<version>-{unmanaged,managed}.zip` to both
`bin/Release/` and `dist/`, and imports one of them.

**Managed is the default** because that is how the solution is installed in the target
environment. `--unmanaged` will fail there until the managed solution is uninstalled.

The orchestration is a Node script rather than a chain of shell commands because `&&` is not
a valid statement separator in Windows PowerShell 5.1, so a single task line cannot work
across the shells VS Code might choose.

## Two CLI traps this project works around

### `pac solution import` exits 0 on failure

It reports the failure on stdout and returns success anyway. `deploy.mjs` therefore reads
the output and exits non-zero itself — worth knowing before trusting `pac`'s exit code in
any other automation.

### `pac solution version` crashes inside a git repository

Once the project is under source control, `pac solution version --strategy Solution` dies
with a `LibGit2SharpException`: it probes for git metadata whatever strategy it is given.
The failure is quiet in a build chain — pac terminates, the version stays put, and every
later package is emitted under a version that no longer moves. `scripts/bump-solution-version.mjs`
edits `<Version>` in `Solution.xml` directly instead, so no git probing is involved.

## Why the version bump

Dataverse caches PCF resources aggressively after import; a successful upgrade can still
render stale code in maker and runtime hosts. Every deploy increments the last segment of
`<control version="...">` and rewrites `display-name-key` to `datatable (vX.Y.Z)`.

After deploying, the control name shown in the maker should match the version just built. If
it doesn't, the host is not rendering the new build.

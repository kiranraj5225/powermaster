# Progress log — powermaster / datatable

Running record of what shipped and, where it matters, why. Newest first. Version numbers are
the PCF control version stamped into the manifest display name, so the live build is always
identifiable in the studio.

---

## v0.0.122 — Skeleton and progress never appeared on sort, search or paging

Every action follows `beginSkeletonAction(...)` then `countRequest(...)`, but
`beginSkeletonAction` calls `notifyOutputChanged()`, which re-enters `updateView`
**synchronously** — before `countRequest` has stamped `requestIssuedAt`. `updateView` then
evaluated `quietSinceRequest` against the *previous* request's timestamp, typically seconds
old, concluded the host had gone quiet, and called `settleLoad()` — clearing
`pendingSkeletonAction` on the very render that was supposed to draw the skeleton.

Fixed by stamping `requestIssuedAt` inside `beginSkeletonAction`, so an action always gets its
full `SETTLE_IDLE_MS` before any quiet-based settle can apply. One line, and it covers sort,
search, filter, refresh, page size and next/previous alike, since they all share that entry
point.

Also added `search` to `PROGRESS_ACTIONS`: like sort and filter it re-queries the whole set.
Paging stays skeleton-only — it fetches one known page, and its record counts remain true
throughout.

---

## v0.0.121 — Action buttons: one click at a time, icon-only, theme colours

**Click-once with a spinner.** Clicking an action disables every button on that row and swaps
the clicked button's icon for a spinner. A second click on a busy row is ignored in the
handler as well as blocked by `disabled` — a double-click can land before React repaints, and
a duplicated delete is unrecoverable.

PCF has **no completion callback for an event**: `raiseEvent` is fire-and-forget and the Power
Fx handler may be async. The busy state is therefore released on whichever comes first —
(1) the items dataset settling, which is the normal end of a `Patch`/`Remove`/`Refresh`, or
(2) an 8s backstop, so a handler that changes no data (`Navigate`, a notification) can never
strand the button. Zero configuration.

**Theme colours for buttons.** `color` now also accepts `primary`, `secondary` and `accent`,
resolving to `primaryColor` / `secondaryColor` / `accentColor`. Soft, outline and surface
tints are derived with `color-mix`, so any CSS colour format works, not just hex.

**Icon-only buttons.** A button with an `icon` and no `label` renders square rather than as a
padded pill. Every icon on radix-ui.com/icons already resolved — the index is built from all
`*Icon` exports at build time — so this is documented rather than newly added.

---

## v0.0.119 — Appearance, column widths, and a batch of behaviour fixes

### Added

**Appearance controls**

| Property | Values | Effect |
| --- | --- | --- |
| `tableDensity` | `Compact`, `Default`, `Comfortable`, `Spacious` | Row and header padding |
| `accentColor` | CSS colour | Focus rings, sort indicators, progress bar |
| `primaryColor` | CSS colour | Body text |
| `secondaryColor` | CSS colour | Header, footer, muted text |
| `fontFamily` | CSS font stack | Whole table |
| `headerFontSize` / `bodyFontSize` / `footerFontSize` | CSS length | Per-section size |
| `headerFontWeight` / `bodyFontWeight` / `footerFontWeight` | `Normal`…`Bold` | Per-section weight |

These compose as **defaults under `tableStyles`**: the theme is built first and the maker's
JSON is merged on top, section by section, so an existing `tableStyles` keeps winning.
`progressBarColor` now defaults to `accentColor`, so one value themes the control; set it
only when the bar should differ.

**`SearchableLogicalNames`** — comma-separated logical names that search filters on. Empty
keeps the old behaviour (every `SingleLine.*` column). A lookup listed here is searched
through its `_x_value` primitive, so typing a person's name matches rows by **Created By**.

**Column width rules in `columnConfig`** — `width`, `minWidth`, `expandable`:

| `width` | `minWidth` | `expandable` | Behaviour |
| --- | --- | --- | --- |
| — | — | — | Expandable, no floor (the default) |
| — | `120` | — | Expandable, never narrower than 120px |
| `90` | — | — | Fixed 90px, no resize handle |
| — | — | `false` | Pinned, no resize handle |

A fixed `width` beats `expandable: true` — an explicit width is a decision, not a starting
point.

**`onColumnExpand`** with `ExpandedColumnLogicalName` / `ExpandedColumnWidth` outputs, raised
once on mouse-up rather than per pixel of the drag (each event costs an output round trip).

**`SelectedActionRow`** — every column of the action-clicked row as an **object**, published
*without* selecting the row, so it works with `selectionMode = None` and never disturbs
`Selected` / `SelectedItems`. Read directly: `Self.SelectedActionRow.cr8fd_firstname`.

Declared `of-type="Object"` with `usage="output"` — Object is the framework's only non-scalar
property type and is output-only, which is what makes dot access possible without the
`setSelectedRecordIds` trick that would have hijacked row selection.
`SelectedActionRowJson` carries the same row as a string for `ParseJSON` users.

**Sort and filter feedback** — both now run the progress bar as well as the row skeleton, and
the footer shows `Updating…` in place of Total/Loaded/Showing while the query is in flight.
Those counts describe the result set being replaced; printing them mid-query states a number
that is about to be wrong.

### Fixed

**Action-button events fired one click late.** The first click appeared to do nothing (and
errored reading `ClickedActionLabel`), then the *next* click fired the *previous* click's
event. Cause: `handleActionButtonClick` called `notifyOutputChanged()` and then
`raiseEvent()` synchronously, so the host ran the handler before it had pulled the new
outputs — the handler saw the previous values, blank on the first click. Events are now
queued and drained in `getOutputs()`, which is the point at which the platform has taken the
current values; they fire on the next tick. Applies to `onRowAction`, `onColumnOrderChange`
and `onColumnExpand` alike.

### Removed

**`entityLogicalName`** and everything it gated: `entityMetadata.ts`, runtime column
discovery via `getEntityMetadata`, and the link-entity join for lookup filtering. All of it
existed to work around lookups, which are now solved properly — display by adding the related
table as an app data source, sort and filter through the `_x_value` primitive. Lookup filter
conditions now use `_x_value` directly, which needs no metadata and works on canvas.

---

## v0.0.118 — Lookup sorting

`$orderby=modifiedby desc` failed with `0x80060888 "The $orderby expression must evaluate to
a single value of primitive type."` — the bare logical name is the single-valued *navigation*
property (what `$expand` returns), not a primitive. Sorting a lookup now targets
`_<name>_value`, which Dataverse documents as ordering by the related table's **primary name
field** — a real alphabetical sort, not a GUID sort. `syncActiveSortsFromDataset` maps that
name back to the column so the header keeps its arrow and priority badge.

## v0.0.110–v0.0.117 — Lookup investigation

Lookup cells rendered blank in canvas. Established by successive diagnostics that the
platform described the columns (`dataType: "Lookup.Simple"`, `inItemsBinding: true`) while
both accessors returned `null` — every non-lookup column on the same record read fine.

**Resolution** (powercat-creator-kit#197, from the DetailsList author): a lookup resolves only
when the **related table is added to the app's data sources** and the app is refreshed. The
recipe the control already satisfied: related table as a data source, the field present in
the dataset's **Fields** list, and the **logical name with no dot** in `columnConfig`.

Play mode stayed blank after the studio worked because Power Apps prunes data sources no
formula references — pin the table with a hidden `CountRows(Users)` and republish. Sorting
kept working throughout because it resolves server-side, which is what isolated the cause.

Cell reads follow DetailsList's `getCellValue` exactly: `getValue` first, an array is a
multi-value cell joined from each entry's `.Value`, anything else displays
`getFormattedValue`. Retained beyond DetailsList: a GUID is never displayed, and an empty
formatted value falls back to the reference's name rather than blanking the cell.

## v0.0.106 — Row cache was dead

`settleLoad` ran on every idle `updateView` (the host looks idle on every quiet pass) and
unconditionally bumped `rowsRevision`, part of the `buildRows` cache key. The cache was
therefore invalidated on every pass and all 500×11 cells were reprojected continuously.
Fixed with an early return when there is genuinely nothing to settle.

## v0.0.101 — Canvas `addColumn`

`addColumn` is documented **"Available for: Model-driven apps"**. A dynamically added lookup
wedges the canvas player's query — the dataset sticks at `loading=true` with zero records, so
the skeleton never clears. DetailsList never calls `addColumn` for this reason.

## v0.0.95 — columnConfig parity with actionConfig

`parseActionConfig` probed canonical field names directly against the record;
`parseColumnConfig` required `dataset.columns` to resolve them first. On an environment where
`columnConfig`'s `dataset.columns` came back empty, action columns rendered and data columns
silently did not, from bindings that looked identical. Both parsers now probe directly.

---

## Conventions

- **Logical names only.** Every `logicalName`, `addColumn` request and cell read uses the
  Dataverse logical name — lowercase, no `.` path. Column *matching* stays case-insensitive
  so a maker's casing slip resolves, but the read key is always the host's own column name.
- **Every deploy bumps the version** and stamps `datatable (vX.Y.Z)` as the display name, so
  the live build is verifiable in the studio.
- **Server-driven.** Sorting, searching, filtering and paging all go through the PCF dataset
  APIs; none of it is reimplemented in React.

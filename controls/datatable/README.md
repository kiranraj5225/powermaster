# datatable

A React-based, dataset-backed virtual PCF control. Renders rows from an `items` dataset, with server-driven paging, sorting, and search, configurable action columns from a second dataset, and configurable rendered column order from a third dataset.

![Datatable Preview](image.png)

## Download

Prebuilt packages live in [`dist/`](../../dist).

| Package                                                                                                                        | Use it for                                                           |
| ------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------- |
| [powermaster_1.0.31-unmanaged.zip](https://github.com/kiranraj5225/powermaster/raw/main/dist/powermaster_1.0.31-unmanaged.zip) | Development environments, where you still want to edit the solution. |
| [powermaster_1.0.31-managed.zip](https://github.com/kiranraj5225/powermaster/raw/main/dist/powermaster_1.0.31-managed.zip)     | Test, UAT and production, where the solution should be locked.       |

Pick one and stay with it per environment. Dataverse refuses to import a package whose mode
differs from the solution already installed — you have to uninstall the existing solution
before switching a given environment between managed and unmanaged.

### Install

1. **Power Apps** → **Solutions** → **Import solution** → browse to the zip → **Next** →
   **Import**. Or from the CLI:
   ```bash
   pac auth create --environment https://<your-org>.crm.dynamics.com/
   pac solution import --path powermaster_1.0.31-unmanaged.zip --publish-changes
   ```
2. In your canvas app: **Insert** → **Get more components** → **Code** tab → **datatable**.
3. Bind `items` to your table, then set the properties below. Only `items` is required;
   everything else has a working default.

### Build from source

```bash
cd controls/datatable && npm install     # once
node scripts/deploy.mjs --build          # builds both packages into bin/Release
node scripts/deploy.mjs                  # builds, then imports the managed package
node scripts/deploy.mjs --unmanaged      # imports the unmanaged package instead
```

The import goes to whichever environment `pac auth` currently has selected. To pin a
specific one without editing the script, set `PAC_ENVIRONMENT_URL`:

```bash
# PowerShell
$env:PAC_ENVIRONMENT_URL = "https://<your-org>.crm.dynamics.com/"; node scripts/deploy.mjs
# bash
PAC_ENVIRONMENT_URL="https://<your-org>.crm.dynamics.com/" node scripts/deploy.mjs
```

Each run bumps the control version and the solution build number, so a fresh import is
always distinguishable from the one before it. The control's display name carries its
version (`datatable (v0.0.34)`), which is the quickest way to confirm in the maker that an
import actually landed.

## Quick start

Bind `items`, then paste these into two collections and bind them to `columnConfig` and
`actionConfig`. Replace `cr8fd_` with your own column prefix.

```powerapps
// App.OnStart — which columns to show, in what order, and what to export
ClearCollect(
    columnConfig_Items,
    Table(
        { logicalName: "cr8fd_firstname", index: 0, visible: true,  exportable: true  },
        { logicalName: "cr8fd_lastname",  index: 1, visible: true,  exportable: true  },
        { logicalName: "cr8fd_email",     index: 2, visible: true,  exportable: true  },
        { logicalName: "cr8fd_city",      index: 3, visible: true,  exportable: false },
        { logicalName: "cr8fd_company",   index: 4, visible: false, exportable: true  }
    )
);

// One row per button; rows sharing groupId collapse into a single Actions column
ClearCollect(
    actionConfig_Items,
    Table(
        {
            groupId: "rowActions", groupLabel: "Actions", overflow: "end",
            key: "view", label: "View", icon: "EyeOpenIcon",
            variant: "ghost", color: "blue", actionOrder: 1, tooltip: "View customer"
        },
        {
            groupId: "rowActions", groupLabel: "Actions", overflow: "end",
            key: "edit", label: "Edit", icon: "Pencil1Icon",
            variant: "ghost", color: "gray", actionOrder: 2, tooltip: "Edit customer"
        },
        {
            groupId: "rowActions", groupLabel: "Actions", overflow: "end",
            key: "delete", label: "Delete", icon: "TrashIcon",
            variant: "ghost", color: "red", actionOrder: 3, tooltip: "Delete customer",
            enabledWhen: "cr8fd_balance = 0"
        }
    )
)
```

Then handle a click, and read the selection:

```powerapps
// datatable.OnRowAction
Switch(
    Self.ClickedActionKey,
    "view",   Navigate(ViewScreen, ScreenTransition.Cover),
    "edit",   Navigate(EditScreen, ScreenTransition.Cover),
    "delete", Remove(BankCustomerss, LookUp(BankCustomerss, cr8fd_bankcustomersid = Self.SelectedRecordId))
);

// Anywhere — Selected and SelectedItems come from the platform, no parsing needed
datatable1.Selected.cr8fd_firstname
ForAll(datatable1.SelectedItems, ThisRecord.cr8fd_email)
```

## Datasets

| Dataset        | Purpose                                                                  |
| -------------- | ------------------------------------------------------------------------ |
| `items`        | Row data. Drives columns, paging, sorting, and filtering.                |
| `actionConfig` | One row per action button. Rows with the same `groupId` form one column. |
| `columnConfig` | One row per pinned column. Sparse rules merge into the rendered order.   |

Host-injected bookkeeping columns in the `items` dataset (`RowKey`, `ParentKey`) are excluded automatically — only the columns of the bound table are rendered.

## Scalar inputs

| Property                                  | Type            | Purpose                                                                                          |
| ----------------------------------------- | --------------- | ------------------------------------------------------------------------------------------------ |
| `enableSearch`                            | TwoOptions      | Show the toolbar search box.                                                                     |
| `enableRefreshButton`                     | TwoOptions      | Show the toolbar refresh button.                                                                 |
| `enableColumnResize`                      | TwoOptions      | Allow the user to resize columns.                                                                |
| `entityUniqueIdentifierLogicalColumnName` | SingleLine.Text | Logical column to use as the row unique identifier.                                              |
| `SortByDefaultColumnLogicalName`          | SingleLine.Text | Logical column to sort by on load. Empty means no imposed sort.                                  |
| `SortByDefaultColumnDirection`            | Enum            | `ASC` (default) or `DESC`. Ignored when the column above is empty.                               |
| `progressBarColor`                        | SingleLine.Text | Any CSS colour for the loading bar above the header. Defaults to `#2563eb`.                      |
| `tableStyles`                             | Multiple        | JSON of CSS overrides per table section. See below.                                              |
| `selectionMode`                           | Enum            | `None` (default), `Single`, or `Multiple`.                                                       |
| `enableExport`                            | TwoOptions      | Show the toolbar Excel export button.                                                            |
| `exportFileName`                          | SingleLine.Text | File name for the workbook, without extension. Defaults to `export`.                             |
| `enableDiagnostics`                       | TwoOptions      | Log every dataset request and result to the console, with a running API call count.              |
| `dataSourceType`                          | Enum            | `Standard` (default), `Elastic`, or `Other`. Controls whether the total record count is trusted. |

## tableStyles

One JSON object keyed by table section. Each block is merged **over** the built-in styles,
so the default look is preserved and an override only names what it changes. Property names
accept either `camelCase` or `kebab-case`.

| Section       | Applies to                                    |
| ------------- | --------------------------------------------- |
| `root`        | The outer card (border, radius, shadow, font) |
| `toolbar`     | The search/refresh bar                        |
| `header`      | Every header cell (`th`)                      |
| `row`         | Every body row (`tr`)                         |
| `body`        | Every body cell (`td`)                        |
| `footer`      | The paging bar                                |
| `rowHover`    | A row under the cursor — default `#f1f5f9`    |
| `rowSelected` | A selected row — default `#dbeafe`            |

`rowHover` and `rowSelected` are pseudo-states, so they are emitted as real CSS rules rather
than inline styles. Setting `rowSelected` also pins the selected-row hover colour, so a
selected row keeps your colour under the cursor instead of a guessed shade.

```powerapps
"{
  ""header"": { ""background"": ""#0f172a"", ""color"": ""#f8fafc"", ""font-size"": ""14px"" },
  ""body"":   { ""padding"": ""14px 12px"" },
  ""footer"": { ""background"": ""#f8fafc"" }
}"
```

### Modern look preset

Softer borders, a light tinted header, roomier rows and a quiet footer:

```powerapps
"{
  ""root"": {
    ""border"": ""1px solid #e2e8f0"",
    ""borderRadius"": ""12px"",
    ""boxShadow"": ""0 1px 3px rgba(15,23,42,0.06), 0 8px 24px -12px rgba(15,23,42,0.12)"",
    ""fontFamily"": ""Inter, Segoe UI, system-ui, sans-serif"",
    ""color"": ""#0f172a""
  },
  ""toolbar"": {
    ""background"": ""#ffffff"",
    ""borderBottom"": ""1px solid #f1f5f9"",
    ""padding"": ""12px 16px""
  },
  ""header"": {
    ""background"": ""#f8fafc"",
    ""color"": ""#475569"",
    ""fontSize"": ""11px"",
    ""fontWeight"": ""600"",
    ""letterSpacing"": ""0.06em"",
    ""textTransform"": ""uppercase"",
    ""padding"": ""12px 16px"",
    ""borderRight"": ""none"",
    ""borderBottom"": ""1px solid #e2e8f0""
  },
  ""body"": {
    ""padding"": ""14px 16px"",
    ""borderBottom"": ""1px solid #f1f5f9"",
    ""color"": ""#1e293b""
  },
  ""rowHover"":    { ""background"": ""#f8fafc"" },
  ""rowSelected"": { ""background"": ""#eef2ff"", ""color"": ""#3730a3"" },
  ""footer"": {
    ""background"": ""#ffffff"",
    ""borderTop"": ""1px solid #f1f5f9"",
    ""color"": ""#64748b"",
    ""padding"": ""12px 16px""
  }
}"
```

Overrides apply to the loading skeleton as well, so the table does not change appearance as
it settles. Transient state — drag-reorder highlighting and resized column widths — is
applied after the overrides and always wins, so restyling cannot break either behaviour.
Malformed JSON is ignored rather than thrown: the table keeps its default look.

## enableDiagnostics

Set to true to trace paging against the host. Every dataset request is counted and logged
with a running total, followed by what came back:

```
[datatable] request: next → loadNextPage  { apiCallCount: 3, fromPage: 1, toPage: 2, pageSize: 500, recordsOnScreen: 500 }
[datatable] settled: next                 { apiCallCount: 3, page: 2, recordsReturned: 500, hostHasNextPage: true, totalResultCount: -1 }
```

One `request:` line per user action is the expected pattern — more than one per page click
means the host is re-querying. Leave it off in production.

`settled:` carries `elapsedMs`, the wall time from issuing the request to the skeleton
coming down. Compare it against the network timing for the same call: a large gap is
client-side work, not the fetch. `projected rows` reports the cost of turning records into
rows, and only appears on a cache miss.

A mechanical reset+refresh (`refresh → reset + refresh`, `pageSize → reset + refresh`,
`sort → reset + refresh`, and both of export's) increments the request count but prints
nothing — it carries no information beyond "a reset happened", and one per action was most
of the console noise on a large table.

### Export logging

An export can walk hundreds of pages, so its logging is deliberately sparse:

```
[datatable] export: started    { columns: ["cr8fd_firstname", "cr8fd_email"], fromPage: 1 }
[datatable] export: progress   { page: 20, rows: 10000 }
[datatable] export: progress   { page: 40, rows: 20000 }
...
[datatable] export: complete   { rows: 100000, columns: 2, pages: 201, requests: 203, elapsedMs: 41822, stoppedBecause: { reason: "no-new-records (...)", recordsOnPage: 0, pageSize: 500, shortPage: false, hostHasNextPage: undefined } }
```

`export: progress` prints every 20th page rather than every page. The generic `settled:` and
`projected rows` logs are suppressed for the duration of an export — they would otherwise
fire once per page, which is most of the volume on a large export and not information the
export's own logs don't already carry. `stoppedBecause` on the final line is the one place
the stop decision is explained, rather than repeating it on every page.

## Performance notes

`updateView` fires for container resizes and output changes as well as for new data, so the
expensive work is cached rather than repeated:

- **Row projection** is cached on the record ids, column set and a revision counter bumped
  whenever a load settles. Each cell costs two host calls (`getFormattedValue` +
  `getValue`), so a 500-row page over 20 columns is ~20,000 calls — worth doing once per
  result rather than once per render. The per-cell column lookup is a `Map`, not a linear
  scan; it was previously quadratic in the column count.
- **Column metadata and config datasets** are cached on their record ids. Parsing
  `actionConfig` compiles `visibleWhen`/`enabledWhen` through `new Function`, which must not
  be repeated per render.
- **Callback props are bound once** on the control instance. Fresh arrow functions per pass
  would change identity every render and defeat the memoisation in the React component,
  rebuilding the whole column model each time.

## Outputs and events

| Output                   | Description                                           |
| ------------------------ | ----------------------------------------------------- |
| `SelectedRecordId`       | UID of the most recently action-clicked row.          |
| `ClickedActionKey`       | Key of the most recently clicked action button.       |
| `ClickedActionLabel`     | Label of the most recently clicked action button.     |
| `ClickedActionPayload`   | JSON payload describing the most recent action click. |
| `MovedColumnLogicalName` | Logical name of the most recently reordered column.   |
| `MovedColumnIndex`       | Zero-based new index of the moved column.             |

| Event                 | Raised when                                 |
| --------------------- | ------------------------------------------- |
| `onRowAction`         | An action button on a row is clicked.       |
| `onColumnOrderChange` | The column order changes via drag-and-drop. |
| `onSelectionChange`   | The row selection changes.                  |

## actionConfig schema

Each row represents one button. The control accepts several aliases for each canonical field.

Fields are matched against the column's **logical name and its display name**, so a
Dataverse-backed config table (`cr8fd_actionkey` with display name `actionKey`) resolves on
the display name. An exact field-name match is claimed first and each column is used at most
once, so a broad alias cannot steal a column from the field that names it exactly — notably
`key` accepts `name`, which would otherwise capture a table's primary Name column.

> **Map every field in the studio.** A canvas app only forwards the columns you add to the
> dataset's **Fields** list, not every field in the collection. Select the control → the
> `actionConfig` dataset → **Fields** → **Add field**, and add each field you set in the
> collection — `key`, `label`, `icon`, `variant`, `color`, `size`, `actionOrder`, `tooltip`,
> `groupId`, `groupLabel`, `overflow`. A classic symptom of a partial mapping is buttons that
> show their icon (that field was mapped) but have no label and all share the default blue
> colour (`label` and `color` were not).

If a field comes out blank at runtime, switch on `enableDiagnostics`: the control logs every
available config column alongside what each canonical field resolved to (`actionConfig: field
mapping`), and a `actionConfig: fields not mapped` line naming any expected field that never
reached the control.

| Canonical field | Accepted aliases (case/space/punct insensitive)                             |
| --------------- | --------------------------------------------------------------------------- |
| `groupId`       | `groupId`, `actionGroupId`, `columnId`, `groupKey`                          |
| `groupOrder`    | `groupOrder`, `columnOrder`                                                 |
| `groupLabel`    | `groupLabel`, `columnLabel`, `headerLabel`                                  |
| `insertIndex`   | `insertIndex`, `placement`, `columnIndex`                                   |
| `overflow`      | `overflow` (use `end` to force placement at the end)                        |
| `key`           | `key`, `actionKey`, `buttonKey`, `name`                                     |
| `label`         | `label`, `buttonLabel`, `text`                                              |
| `icon`          | `icon`, `iconName` — see Radix icons section                                |
| `variant`       | `solid`, `soft`, `classic`, `surface`, `outline`, `ghost`                   |
| `size`          | `1` to `4`                                                                  |
| `radius`        | `none`, `small`, `medium`, `large`, `full`                                  |
| `color`         | `blue`, `green`/`grass`, `red`/`crimson`, `gray`/`slate`, `amber`, `violet` |
| `tooltip`       | `tooltip`, `title`                                                          |
| `visibleWhen`   | Boolean expression evaluated against row values                             |
| `enabledWhen`   | Boolean expression evaluated against row values                             |
| `actionOrder`   | Button order inside its group                                               |
| `widthPx`       | Optional fixed width on the action column                                   |

### Placement

- `groupOrder` controls the relative order of action columns.
- `insertIndex` controls preferred insertion point relative to data columns.
- `overflow = end` forces placement at the end (after all data columns).
- `actionOrder` controls button order inside a group.

### `visibleWhen` / `enabledWhen`

Both fields accept a JavaScript boolean expression where row column logical names are bound as variables. Examples:

- `status === 'Approved'`
- `amount > 1000 && approver != null`
- `true`

## columnConfig schema

Each row maps one logical column to a target zero-based index.

| Canonical field | Accepted aliases                                                 |
| --------------- | ---------------------------------------------------------------- |
| `logicalName`   | `logicalName`, `columnKey`, `columnId`, `key`, `name`, `groupId` |
| `index`         | `index`, `targetIndex`, `position`, `order`                      |

Sparse rules are supported: unspecified columns keep their relative order. For action columns, use the exact `groupId` as the logical identifier.

### `visible` and `exportable`

Two further optional fields control what is rendered and what is exported.

| Canonical field | Accepted aliases                                          |
| --------------- | --------------------------------------------------------- |
| `visible`       | `visible`, `isVisible`, `show`, `display`, `showInColumn` |
| `exportable`    | `exportable`, `isExportable`, `export`, `includeInExport` |

Both are genuinely optional, and it is the **presence of the column** that arms the filter —
so a config written before these existed keeps behaving exactly as it did:

- **No `visible` column** — every data column is rendered, and `columnConfig` only positions
  them (the original sparse-ordering behaviour).
- **`visible` column present** — `columnConfig` becomes the source of truth for visibility:
  only rows where it is truthy are rendered, and any data column not listed at all is
  hidden. Action columns are configured through `actionConfig` and are never hidden by a
  `columnConfig` omission.
- **No `exportable` column** — the export mirrors the screen, so a hidden column is also
  absent from the workbook.
- **`exportable` column present** — it overrides visibility for the workbook alone, letting
  you export a column that is not displayed, or omit one that is.

`true`, `"true"`, `"yes"`, `"y"` and `1` all count as truthy; blank or missing does not.

Both lists follow the same `index` order as the display, so the workbook matches the table.
Rows with no `index` still count, ordered after the positioned ones.

> **Map the fields in the studio.** A canvas app only forwards the columns you add to the
> dataset's **Fields** list, not every field in the collection. Select the control → the
> `columnConfig` dataset → **Fields** → **Add field**, and add `logicalName`, `index`,
> `visible` and `exportable`. If `logicalName` is not mapped the control receives an empty
> config and falls back to showing every column; if `visible` is not mapped, `visible: false`
> is silently ignored. Set `enableDiagnostics = true` and check the console for
> `columnConfig: field mapping` to see exactly which fields reached the control — a
> `columnConfig: NOT USABLE` line names the missing field.

## Selection

`selectionMode` controls the behaviour:

| Mode       | Behaviour                                                           |
| ---------- | ------------------------------------------------------------------- |
| `None`     | Default. No selection gutter, rows are not clickable.               |
| `Single`   | Radio gutter. Clicking the selected row again clears it.            |
| `Multiple` | Checkbox gutter plus a header checkbox that toggles the whole page. |

Clicking anywhere on a row toggles it; the gutter control is there for affordance. On each
change the control calls the dataset's `setSelectedRecordIds` and raises `onSelectionChange`.

### Reading the selection

There are **no** selection output properties, and there deliberately must not be. A
dataset-bound code component already exposes `Selected` and `SelectedItems` in Power Fx —
the platform provides them, populated by `setSelectedRecordIds`. They are real records and
tables, so the fields are the dataset's own columns with no parsing:

```powerapps
// The most recently selected row
Table1.Selected.cr8fd_firstname

// Every selected row
ForAll(Table1.SelectedItems, ThisRecord.cr8fd_email)
CountRows(Table1.SelectedItems)
```

Declaring properties of those names on the control collides with the platform's own and
makes the canvas designer fail every component update with "Updating the code components
failed", naming the control but giving no reason. Nothing catches it earlier —
`pcf-scripts build` passes and so does `pac solution import`; only the designer rejects it.

Selection is tracked by dataset record id and is **not** cleared when paging, so a
multi-page selection accumulates.

## Excel export

With `enableExport` on, a download button appears in the toolbar and produces a real `.xlsx`
workbook — written directly, with no spreadsheet library and so no bundle cost beyond ~10 KB.

- **Columns** come from `columnConfig` in its defined order, filtered by `exportable` as
  described above. With no `columnConfig` rows, the visible data columns are used instead.
  Action columns never export.
- **Rows** cover the whole dataset, not just the current page. The export walks every page
  from the first, accumulating as it goes, then returns the table to page one. On a large
  table this is one request per page — watch it with `enableDiagnostics`.
- **Types**: numeric values stay numeric so Excel can sum them. Everything else exports as
  the formatted text shown in the table, which keeps identifiers such as `000123` intact
  rather than letting Excel round or strip them.
- **No row or page cap**: the walk runs until the data genuinely ends, so the whole dataset
  is exported however large it is. A short page (fewer records than the page size) is
  *not* treated as the end — some hosts hand back a partial batch mid-walk without the
  query actually being exhausted, which previously cut exports short well before the real
  end. The only things that stop the walk are a page that adds no new record (the seen-set
  dedup catches a host repeating a page) or, on Elastic sources only, an explicit
  `hasNextPage=false`.
- **Paced, not a tight loop**: there is a short pause (~300ms) before every page request.
  Firing requests back-to-back was tripping a host throttle after ~30k records, which then
  returned stale, already-seen pages while still reporting more existed — the export would
  end early at a point that varied run to run. Pacing keeps the burst under that threshold.
  The trade is time: a large export is many paced round trips, so a 100k-row table takes a
  few minutes, not seconds. Watch progress live via the footer's `Loaded:` count, or the
  console with `enableDiagnostics` on. A page that still comes back with nothing new is
  retried a few times with a longer pause before the walk trusts it as the real end.
- `exportFileName` sets the name (default `export`); the `.xlsx` extension is added if
  missing, and the same name becomes the sheet name, sanitised to Excel's rules.

## Output payload examples

`ClickedActionPayload`:

```json
{
  "actionGroupId": "rowActions",
  "actionKey": "approve",
  "actionLabel": "Approve",
  "sourceColumnKey": "__action__:rowActions",
  "rowId": "abc-123",
  "dataSetRecordId": "abc-123",
  "entityUniqueIdentifierLogicalColumnName": "kp_orderid",
  "entityUniqueIdentifierValue": "ORD-9001",
  "rowValues": { "kp_name": "Order 9001", "kp_status": "Pending" },
  "recordValues": { "kp_name": "Order 9001", "kp_amount": 12500 }
}
```

## Sort behavior on load

`SortByDefaultColumnLogicalName` seeds the initial sort:

- Set to a column's logical name: the table loads sorted ascending by that column.
- Left empty: any sort the host supplies (Dataverse view default, Power Fx binding) is
  discarded so the table starts unsorted.
- A name that matches no column is ignored, leaving the host's sort untouched rather than
  sending an invalid sort to the server.

The default is seeded once. As soon as the user toggles a header their choice owns the
sort and the default is not reapplied.

## Radix icon support

All `*Icon` exports from `@radix-ui/react-icons` are available by name. Matching is case-insensitive, ignores non-alphanumeric characters, and accepts the name with or without the `Icon` suffix — so `Pencil1Icon`, `Pencil1`, `pencil1` and `pencil-1` all resolve to the same icon.

Backward-compatible aliases:

| Alias     | Resolves to          |
| --------- | -------------------- |
| `approve` | `CheckIcon`          |
| `reject`  | `Cross2Icon`         |
| `more`    | `DotsHorizontalIcon` |
| `edit`    | `Pencil1Icon`        |
| `delete`  | `TrashIcon`          |
| `view`    | `EyeOpenIcon`        |
| `upload`  | `UploadIcon`         |
| `info`    | `InfoCircledIcon`    |

## Search behavior

- Only columns whose `dataType` starts with `SingleLine.` are searchable.
- The search box builds a `FilterExpression` with one `Like` condition per searchable column, OR'd together.
- The dataset's pre-existing filter is captured once and AND'd with the search filter; clearing the search restores the original.

## Sort behavior

- `SortByDefaultColumnLogicalName` seeds the initial sort, in the direction given by
  `SortByDefaultColumnDirection` (`ASC` by default). The name is matched against both the
  column's logical name and its dataset alias; an unrecognised name is left alone rather
  than sent to the server as an invalid sort.
- Leaving `SortByDefaultColumnLogicalName` blank imposes nothing. The records keep whatever
  order the source returned them in, including a Dataverse view's own default sort — no
  clearing request is issued, so an unsorted load costs one round trip rather than two.
- Either way the default is applied once. Clicking a header takes over from then on and
  cycles `asc -> desc -> none`.
- Multi-column sort is supported; the UI shows a small index badge for non-primary sorts.

## Paging

- Page sizes: `50, 100, 500, 1000, 2000`.
- Default page size: `500` (forced once on first load).
- Paging is server-driven and loads one page at a time.

### `loadExactPage` experiment

Every paging call site requests an absolute page number via `dataset.paging.loadExactPage(n)`
— Next, Previous, and the export walk alike — rather than asking the host to advance its own
internal cursor via `loadNextPage(true)`/`loadPreviousPage(true)`. Prompted by Microsoft's own
reference sample, [powercat-code-components/DetailsList](https://github.com/microsoft/powercat-code-components/tree/main/DetailsList),
which uses `loadExactPage` exclusively and never calls `loadNextPage`/`loadPreviousPage` at
all. The hypothesis: a rapid, unpaused burst of `loadNextPage` calls (exactly what the export
walk does) is a plausible way for a host's internal "current page" cursor to lose track under
load — which would surface as sporadic empty pages at inconsistent points between runs, which
is what was observed here before this change. `loadExactPage` does not depend on any such
cursor.

The previous `loadNextPage`/`loadPreviousPage(true)` calls are left in the source, commented
out immediately next to their `loadExactPage` replacement, so this can be compared or rolled
back without reconstructing it. The last-page detection logic itself — short pages don't end
an export, `hasNextPage` is only trusted on Elastic, an empty page gets retried before being
trusted as the real end — is unchanged; only which API call requests the page has changed.
- The page cursor is tracked by the control, because canvas does not report a reliable
  `firstPageNumber`. It resets to page 1 on search, sort, refresh, and page-size change.
- `totalResultCount` is only reliable on **Elastic** tables. Set `dataSourceType` to match
  the bound source: on `Standard` and `Other` the total is ignored entirely and the footer
  omits it and the page count rather than rendering `-1` or a capped value.
- The footer shows two counts, since `loadNextPage(true)` keeps only the current page in
  the dataset rather than accumulating:
  - **Showing** — the current page's record count (`dataset.sortedRecordIds.length`).
  - **Loaded** — unique records pulled into memory for the whole current query so far.
    On plain browsing this stays close to Showing; during an export it climbs page by page
    as a live progress indicator, since the export walk drives the same `items` dataset.
    It resets to 0 whenever a fresh query starts (search, sort, refresh, page size, export).
- `hasNextPage` is also only reliable on **Elastic** tables — canvas leaves it `true` past
  the end of the data — so Next is decided without it elsewhere:
  - Records returned **equal** the page size: a further page may exist, Next is enabled.
  - Records returned are **fewer** than the page size: that is the last page, Next off.
  - A next-page request that comes back **empty**, or holding the **same record ids** as
    the page already on screen, means the host had nothing left to give. The cursor rolls
    back, Next latches off, and an empty result steps back to the last good page so the
    table is never left blank.
- The latch clears on anything that re-runs the query (search, sort, refresh, page size)
  and on deliberately paging backwards.
- Search, sort, refresh, and page-size changes all reset the cursor to page 1 and call
  `paging.reset()`, so paging stays correct after filtering or re-sorting.
- Page buttons are ignored while a load is in flight, so rapid clicks cannot queue
  overlapping requests.
- Skeleton rows are rendered during search, refresh, paging, and page-size transitions, and
  on first load until rows arrive.
- Only actual records end the first-load skeleton. A completed loading cycle is not treated
  as proof, because canvas reports `loading` true then false over an empty set before it
  delivers anything — trusting that flashed "No records" over a load still in progress.
- A genuinely empty binding is resolved by a grace timer instead (3s). The wait restarts
  while the host is still fetching, up to 8 times, so a slow first load keeps its skeleton
  while an empty table still settles promptly.
- A load is considered settled once the host has gone quiet for 600ms after the request was
  issued, regardless of what its `loading` flag reports. Some hosts (observed on a plain
  refresh) never flip `loading` back to `false` at all; without this override the skeleton
  could only come down via the 2s hard safety timer, or not at all if that path had its own
  issue.
- The progress bar above the header is active during an export, which walks every page and
  so outlasts any single load. Ordinary loading uses the skeleton alone.

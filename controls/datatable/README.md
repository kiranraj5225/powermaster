# datatable

A React-based, dataset-backed virtual PCF control. Rows come from an `items` dataset with
server-driven paging, sorting, search and filtering; action-button columns come from
`actionConfig`; and the rendered columns, their order, widths and visibility come from
`columnConfig`.

![Datatable Preview](image-1.png)

---

## Contents

1. [Install](#1-install) · [Build from source](#11-build-from-source)
2. [Quick start](#2-quick-start)
3. [Datasets](#3-datasets)
4. [Property reference](#4-property-reference)
5. [Appearance](#5-appearance) — [density](#51-tabledensity) · [colours](#52-colours) · [typography](#53-typography) · [toolbar placement](#54-toolbar-placement) · [gridlines & scrollbars](#55-gridlines-and-scrollbars)
6. [tableStyles](#6-tablestyles) — [HeroUI preset](#61-heroui-preset)
7. [columnConfig](#7-columnconfig) — [widths](#71-column-widths-and-expanding) · [visibility & export](#72-visible-and-exportable)
8. [actionConfig](#8-actionconfig) — [colours](#81-theme-colours) · [icon-only](#82-icon-only-buttons) · [click-once](#83-one-click-at-a-time) · [placement](#84-placement) · [expressions](#85-visiblewhen--enabledwhen)
9. [Search](#9-search)
10. [Sorting](#10-sorting)
11. [Filtering](#11-filtering)
12. [Paging](#12-paging)
13. [Selection](#13-selection)
14. [Excel export](#14-excel-export)
15. [Outputs and events](#15-outputs-and-events) — [SelectedActionRow](#151-selectedactionrow) · [column resize](#152-column-resize)
16. [Lookup columns](#16-lookup-columns)
17. [Loading feedback](#17-loading-feedback)
18. [Radix icons](#18-radix-icons)
19. [Diagnostics](#19-diagnostics)
20. [Performance notes](#20-performance-notes)
21. [Troubleshooting](#21-troubleshooting)

---

## 1. Install

Prebuilt packages live in [`dist/`](../../dist).

| Package                               | Use it for                                       |
| ------------------------------------- | ------------------------------------------------ |
| `powermaster_<version>-unmanaged.zip` | Development environments you still want to edit. |
| `powermaster_<version>-managed.zip`   | Test, UAT and production.                        |

Pick one mode per environment and stay with it — Dataverse refuses to import a package whose
mode differs from the solution already installed.

1. **Power Apps** → **Solutions** → **Import solution** → browse to the zip → **Import**, or:
   ```bash
   pac auth create --environment https://<your-org>.crm.dynamics.com/
   pac solution import --path powermaster_1.0.32-unmanaged.zip --publish-changes
   ```
2. In your canvas app: **Insert** → **Get more components** → **Code** → **datatable**.
3. Bind `items`, then `columnConfig`. Only `items` is required, but **`columnConfig` decides
   which columns render** — with no rows in it the table shows no data columns.

### 1.1 Build from source

```bash
cd controls/datatable && npm install   # once
npm test                               # unit tests
node ../../scripts/deploy.mjs --build  # build both packages into bin/Release
node ../../scripts/deploy.mjs          # build, then import the managed package
node ../../scripts/deploy.mjs --unmanaged
```

The import targets whichever environment `pac auth` has selected; set `PAC_ENVIRONMENT_URL`
to pin one. Every run bumps the control version and stamps it into the display name
(`datatable (v0.0.130)`), which is the quickest way to confirm in the maker that an import
actually landed.

---

## 2. Quick start

Bind `items` to your table, then paste these into two collections and bind them to
`columnConfig` and `actionConfig`. Replace `cr8fd_` with your own publisher prefix.

```powerapps
// App.OnStart — which columns show, in what order, how wide, and what exports
ClearCollect(
    columnConfig_Items,
    Table(
        // Fixed 90px: rendered at exactly that width, and not resizable.
        { logicalName: "cr8fd_index",     index: 0, visible: true,  exportable: true,  displayName: "#",          width: 90 },
        // Resizable, but never narrower than 140px.
        { logicalName: "cr8fd_firstname", index: 1, visible: true,  exportable: true,  displayName: "First Name", minWidth: 140 },
        { logicalName: "cr8fd_lastname",  index: 2, visible: true,  exportable: true,  displayName: "Last Name",  minWidth: 140 },
        // Nothing specified: freely expandable.
        { logicalName: "cr8fd_email",     index: 3, visible: true,  exportable: true,  displayName: "Email" },
        // Pinned at its natural width.
        { logicalName: "cr8fd_city",      index: 4, visible: true,  exportable: false, displayName: "City",       expandable: false },
        // Exported but not shown.
        { logicalName: "cr8fd_company",   index: 5, visible: false, exportable: true,  displayName: "Company" },
        // A lookup — shows the related record's name once Users is an app data source.
        { logicalName: "createdby",       index: 6, visible: true,  exportable: true,  displayName: "Created By" }
    )
);

// One row per button; rows sharing groupId collapse into a single Actions column
ClearCollect(
    actionConfig_Items,
    Table(
        { groupId: "rowActions", groupLabel: "Actions", overflow: "end",
          key: "view",   label: "View",   icon: "EyeOpenIcon",  variant: "solid", color: "accent",
          actionOrder: 1, tooltip: "View customer" },
        { groupId: "rowActions", groupLabel: "Actions", overflow: "end",
          key: "edit",   label: "Edit",   icon: "Pencil1Icon",  variant: "soft",  color: "primary",
          actionOrder: 2, tooltip: "Edit customer" },
        { groupId: "rowActions", groupLabel: "Actions", overflow: "end",
          key: "delete", label: "Delete", icon: "TrashIcon",    variant: "solid", color: "red",
          actionOrder: 3, tooltip: "Delete customer", enabledWhen: "cr8fd_balance = 0" }
    )
)
```

Then handle a click and read the selection:

```powerapps
// datatable1.OnRowAction — every column of the clicked row, without selecting it
Switch(
    Self.ClickedActionKey,
    "view",   Navigate(ViewScreen, ScreenTransition.Cover),
    "edit",   Navigate(EditScreen, ScreenTransition.Cover),
    "delete", Remove(BankCustomers,
                  LookUp(BankCustomers, cr8fd_bankcustomersid = Self.SelectedRecordId))
);

// Anywhere — a field of the action-clicked row, read directly
datatable1.SelectedActionRow.cr8fd_firstname

// Row selection is separate and comes from the platform
datatable1.Selected.cr8fd_firstname
ForAll(datatable1.SelectedItems, ThisRecord.cr8fd_email)
```

---

## 3. Datasets

| Dataset        | Purpose                                                               |
| -------------- | --------------------------------------------------------------------- |
| `items`        | Row data. Drives paging, sorting, search and filtering.               |
| `actionConfig` | One row per action button. Rows sharing a `groupId` form one column.  |
| `columnConfig` | One row per rendered column: order, label, width, visibility, export. |

> **Map every field in the studio.** A canvas app only forwards the columns you add to a
> dataset's **Fields** list, not every field in the collection. Select the control → the
> dataset → **Fields** → **Add field**. A partial mapping is the usual cause of buttons with
> icons but no labels, or a table with no columns at all. Turn on
> [`enableDiagnostics`](#19-diagnostics) and check for `columnConfig: NOT USABLE`.

---

## 4. Property reference

### Inputs

| Property                                                   | Type       | Purpose                                                                                                   |
| ---------------------------------------------------------- | ---------- | --------------------------------------------------------------------------------------------------------- |
| `enableSearch`                                             | TwoOptions | Show the toolbar search box.                                                                              |
| `SearchableLogicalNames`                                   | Text       | Comma-separated logical names search filters on. Empty searches every text column. [§9](#9-search)        |
| `enableRefreshButton`                                      | TwoOptions | Show the toolbar refresh button.                                                                          |
| `enableFilter`                                             | TwoOptions | Show the toolbar filter button. [§11](#11-filtering)                                                      |
| `enableExport`                                             | TwoOptions | Show the Excel export button. [§14](#14-excel-export)                                                     |
| `exportFileName`                                           | Text       | Workbook name, without extension. Defaults to `export`.                                                   |
| `enableColumnResize`                                       | TwoOptions | Master switch for resizing; `columnConfig` decides it per column. [§7.1](#71-column-widths-and-expanding) |
| `selectionMode`                                            | Enum       | `None` (default), `Single`, `Multiple`. [§13](#13-selection)                                              |
| `entityUniqueIdentifierLogicalColumnName`                  | Text       | Column supplying the row unique identifier.                                                               |
| `SortByDefaultColumnLogicalName`                           | Text       | Column to sort by on load. Empty imposes nothing. [§10](#10-sorting)                                      |
| `SortByDefaultColumnDirection`                             | Enum       | `ASC` (default), `DESC`, or `None` to open unsorted.                                                      |
| `dataSourceType`                                           | Enum       | `Standard` (default), `Elastic`, `Other`. Controls whether the total count is trusted.                    |
| `tableDensity`                                             | Enum       | `Compact`, `Default`, `Comfortable`, `Spacious`. [§5.1](#51-tabledensity)                                 |
| `toolbarAlignment`                                         | Enum       | `Left`, `Center`, `Right` (default). [§5.4](#54-toolbar-placement)                                        |
| `accentColor`                                              | Text       | Focus rings, sort indicators, active filter state, progress bar.                                          |
| `primaryColor`                                             | Text       | Body text colour.                                                                                         |
| `secondaryColor`                                           | Text       | Header, footer and muted text.                                                                            |
| `fontFamily`                                               | Text       | CSS font stack for the whole table.                                                                       |
| `headerFontSize` / `bodyFontSize` / `footerFontSize`       | Text       | CSS length, e.g. `12px`.                                                                                  |
| `headerFontWeight` / `bodyFontWeight` / `footerFontWeight` | Enum       | `Normal`, `Medium`, `SemiBold`, `Bold`.                                                                   |
| `progressBarColor`                                         | Text       | Overrides `accentColor` for the loading bar only.                                                         |
| `tableStyles`                                              | Multiple   | JSON of CSS overrides per section. Wins over every property above. [§6](#6-tablestyles)                   |
| `enableDiagnostics`                                        | TwoOptions | Trace every dataset request to the console. [§19](#19-diagnostics)                                        |

### Outputs

| Output                      | Type       | Description                                                                                       |
| --------------------------- | ---------- | ------------------------------------------------------------------------------------------------- |
| `SelectedRecordId`          | Text       | UID of the most recently action-clicked row.                                                      |
| `ClickedActionKey`          | Text       | Key of the clicked action button.                                                                 |
| `ClickedActionLabel`        | Text       | Label of the clicked action button.                                                               |
| `ClickedActionPayload`      | Text       | JSON describing the click. [§15](#15-outputs-and-events)                                          |
| `SelectedActionRow`         | **Object** | Every column of the clicked row — `Self.SelectedActionRow.field`. [§15.1](#151-selectedactionrow) |
| `SelectedActionRowJson`     | Text       | The same row as a JSON string, for `ParseJSON`.                                                   |
| `MovedColumnLogicalName`    | Text       | Logical name of the last reordered column.                                                        |
| `MovedColumnIndex`          | Number     | Its new zero-based index.                                                                         |
| `ExpandedColumnLogicalName` | Text       | Logical name of the last resized column. [§15.2](#152-column-resize)                              |
| `ExpandedColumnWidth`       | Number     | Its new width in pixels.                                                                          |

Plus `Selected` and `SelectedItems`, which the platform provides for any dataset control.

### Events

| Event                 | Raised when                                        |
| --------------------- | -------------------------------------------------- |
| `onRowAction`         | An action button is clicked.                       |
| `onColumnOrderChange` | The column order changes via drag-and-drop.        |
| `onSelectionChange`   | The row selection changes.                         |
| `onColumnExpand`      | The user finishes resizing a column (on mouse-up). |

Every event fires **after** the platform has read the outputs it belongs to, so a handler
always sees the values for the click that triggered it — including the very first click.

---

## 5. Appearance

Every property in this section is a **default that `tableStyles` overrides**, section by
section. Set the properties for a coherent theme; reach for `tableStyles` for the specifics.

### 5.1 tableDensity

| Value         | Header | Rows         | Use it for                        |
| ------------- | ------ | ------------ | --------------------------------- |
| `Compact`     | 38px   | 4px padding  | Dense grids, most rows on screen. |
| `Default`     | 46px   | 11px padding | The standard look.                |
| `Comfortable` | 54px   | 16px padding | Easier scanning, touch targets.   |
| `Spacious`    | 62px   | 22px padding | Few rows, presentation screens.   |

The header and footer are always given the **same height** so the table reads as a balanced
block; the density sets both at once.

### 5.2 Colours

```powerappsfx
accentColor:    "#7c3aed"   // focus rings, sort arrows, active filter, progress bar
primaryColor:   "#111827"   // body text
secondaryColor: "#6b7280"   // header, footer, muted text
```

`accentColor` also drives the progress bar, so one value themes the control. Set
`progressBarColor` only when the bar should differ. Any CSS colour format works — tints are
derived with `color-mix`, not hex arithmetic.

### 5.3 Typography

```powerappsfx
fontFamily:       "Segoe UI, system-ui, sans-serif"
headerFontSize:   "12px"
headerFontWeight: Bold
bodyFontSize:     "13px"
bodyFontWeight:   Normal
footerFontSize:   "12px"
footerFontWeight: Normal
```

### 5.4 Toolbar placement

`toolbarAlignment` moves the whole toolbar group — search box **and** the filter, clear-sort,
export and refresh buttons — as one unit.

| Value    | Result                       |
| -------- | ---------------------------- |
| `Left`   | Group flush left.            |
| `Center` | Group centred.               |
| `Right`  | Group flush right (default). |

### 5.5 Gridlines and scrollbars

Rows are separated by a hairline; columns by a **half-weight** vertical rule (0.5px against
the row's 1px), enough to guide the eye down a column without turning the grid into a
spreadsheet. The trailing column has no rule. Remove them entirely with `tableStyles`:

```json
{ "header": { "borderRight": "none" }, "body": { "borderRight": "none" } }
```

Scrollbars draw the **thumb only** — the track is transparent on both axes, so a scrollable
area carries no permanent grey gutter. This applies to the table body, the filter dialog and
the applied-filters strip.

---

## 6. tableStyles

A JSON object of CSS overrides, merged **over** everything in [§5](#5-appearance). Property
names are camelCase React CSS; values are plain CSS strings.

| Section       | Applies to                                               |
| ------------- | -------------------------------------------------------- |
| `root`        | The outer container — border, radius, shadow, padding.   |
| `toolbar`     | The search/buttons bar.                                  |
| `header`      | Every `<th>`.                                            |
| `row`         | Every `<tr>`.                                            |
| `body`        | Every `<td>` — cell text, padding, the row hairline.     |
| `footer`      | The paging bar.                                          |
| `rowHover`    | `tr:hover` — emitted as a CSS rule, not an inline style. |
| `rowSelected` | Selected rows — also a CSS rule.                         |

Include only the keys you want to change:

```powerappsfx
tableStyles: "{""header"":{""background"":""#0f172a"",""color"":""#e2e8f0""},""rowHover"":{""background"":""#f1f5f9""}}"
```

### 6.1 HeroUI preset

Two ready-made presets ship in [`styles/`](styles) that restyle the control to match the
[HeroUI](https://www.heroui.com/docs/components/table) table — soft shadow instead of a
border, a pill-shaped muted header band, and borderless rows separated by hover alone:

| File                                                 | Look  |
| ---------------------------------------------------- | ----- |
| [`styles/heroui.json`](styles/heroui.json)           | Light |
| [`styles/heroui-dark.json`](styles/heroui-dark.json) | Dark  |

```json
{
  "root": {
    "background": "#ffffff",
    "border": "none",
    "borderRadius": "14px",
    "boxShadow": "0px 0px 5px 0px rgba(0,0,0,0.02), 0px 2px 10px 0px rgba(0,0,0,0.06)",
    "padding": "8px"
  },
  "header": {
    "background": "#f4f4f5",
    "color": "#71717a",
    "fontSize": "12px",
    "fontWeight": 600,
    "padding": "0 12px",
    "borderBottom": "none",
    "borderRight": "none"
  },
  "body": {
    "color": "#11181c",
    "fontSize": "14px",
    "padding": "12px",
    "borderBottom": "none",
    "borderRight": "none"
  },
  "footer": {
    "background": "#ffffff",
    "borderTop": "none",
    "color": "#71717a",
    "fontSize": "13px"
  },
  "rowHover": { "background": "#f4f4f5" },
  "rowSelected": { "background": "#e4e4e7" }
}
```

To use it, paste the file's contents into `tableStyles` with the quotes doubled (Power Fx
escaping). The `borderRight: none` entries are what remove the vertical gridlines, which
HeroUI does not use.

---

## 7. columnConfig

`columnConfig` is the **sole source of data columns**: each row declares one column, and a
table with no rows renders none. Always use the Dataverse **logical name** — lowercase, with
no `.` path.

| Field         | Type    | Purpose                                                                  |
| ------------- | ------- | ------------------------------------------------------------------------ |
| `logicalName` | Text    | **Required.** The column to render, e.g. `cr8fd_firstname`, `createdby`. |
| `index`       | Number  | Zero-based position. Rows without one sort after the positioned ones.    |
| `visible`     | Boolean | Whether the column renders. [§7.2](#72-visible-and-exportable)           |
| `exportable`  | Boolean | Whether the column reaches the workbook.                                 |
| `displayName` | Text    | Header text, overriding the dataset's own label.                         |
| `width`       | Number  | Fixed pixel width. **Also locks the column** — no resize handle.         |
| `minWidth`    | Number  | Pixel floor for resizing.                                                |
| `expandable`  | Boolean | `false` pins the width. Omitted, a column with no `width` is resizable.  |
| `entityAlias` | Text    | Linked-entity alias for `addColumn`. Model-driven only; rarely needed.   |

For action columns, use the exact `groupId` as the logical identifier.

### 7.1 Column widths and expanding

| `width` | `minWidth` | `expandable` | Behaviour                                      |
| ------- | ---------- | ------------ | ---------------------------------------------- |
| —       | —          | —            | **Expandable, no floor** (the default).        |
| —       | `120`      | —            | Expandable, never dragged narrower than 120px. |
| `90`    | —          | —            | Fixed 90px, no resize handle at all.           |
| —       | —          | `false`      | Pinned at its natural width, no handle.        |

A fixed `width` beats `expandable: true` — an explicit width is a decision, not a starting
point. Resizing also needs `enableColumnResize = true`; that switch turns the feature on,
`columnConfig` decides it per column.

> **Resizing pins every column.** The first resize switches the table to a fixed layout, so
> the control measures and pins each column's current width at that moment. Without it, every
> column that had no explicit width would be handed an equal share of the remaining space and
> collapse to narrow stubs. After a resize the table scrolls horizontally rather than
> squeezing columns.

### 7.2 `visible` and `exportable`

Both are optional, and it is the **presence of the field** that arms the behaviour:

- **No `visible` field** — every listed column renders; `columnConfig` only positions them.
- **`visible` present** — only rows where it is truthy render.
- **No `exportable` field** — the export mirrors the screen.
- **`exportable` present** — it overrides visibility for the workbook alone, letting you
  export a column that is not displayed, or omit one that is.

`true`, `"true"`, `"yes"`, `"y"` and `1` all count as truthy.

---

## 8. actionConfig

Each row is one button. Rows sharing a `groupId` collapse into a single column.

| Field                                     | Accepted aliases / values                                                                                          |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `groupId`                                 | `groupId`, `actionGroupId`, `columnId`, `groupKey`                                                                 |
| `groupOrder`                              | `groupOrder`, `columnOrder`                                                                                        |
| `groupLabel`                              | `groupLabel`, `columnLabel`, `headerLabel`                                                                         |
| `insertIndex`                             | `insertIndex`, `placement`, `columnIndex`                                                                          |
| `overflow`                                | `overflow` — `end` forces placement after all data columns                                                         |
| `key`                                     | `key`, `actionKey`, `buttonKey`, `name`                                                                            |
| `label`                                   | `label`, `buttonLabel`, `text` — omit for an icon-only button                                                      |
| `icon`                                    | `icon`, `iconName` — any Radix icon, [§18](#18-radix-icons)                                                        |
| `variant`                                 | `solid`, `soft`, `classic`, `surface`, `outline`, `ghost`                                                          |
| `size`                                    | `1` to `4`                                                                                                         |
| `radius`                                  | `none`, `small`, `medium`, `large`, `full`                                                                         |
| `color`                                   | `blue`, `green`/`grass`, `red`/`crimson`, `gray`/`slate`, `amber`, `violet`, plus `primary`, `secondary`, `accent` |
| `tooltip`                                 | `tooltip`, `title`                                                                                                 |
| `visibleWhen` / `enabledWhen`             | Boolean expression over row values                                                                                 |
| `actionOrder`                             | Button order inside its group                                                                                      |
| `widthPx`                                 | Fixed width on the action column                                                                                   |
| `iconSize`, `buttonWidth`, `buttonHeight` | Per-button pixel overrides                                                                                         |

### 8.1 Theme colours

`color` also accepts three names that follow the control's own inputs, so buttons restyle
with the table instead of being hardcoded:

| `color`     | Follows          |
| ----------- | ---------------- |
| `primary`   | `primaryColor`   |
| `secondary` | `secondaryColor` |
| `accent`    | `accentColor`    |

Every variant works with them; the soft/outline/surface tints are derived from the base
colour, so any CSS colour format is accepted. If the matching input is empty the button falls
back to the default blue.

### 8.2 Icon-only buttons

Leave `label` blank and set `icon`: the button renders **square** rather than as a padded
pill. Set `tooltip` so it still says what it does.

```powerappsfx
{ groupId: "rowActions", key: "view",   icon: "EyeOpenIcon", tooltip: "View",   color: "accent",    variant: "ghost", actionOrder: 1 },
{ groupId: "rowActions", key: "edit",   icon: "Pencil1Icon", tooltip: "Edit",   color: "primary",   variant: "ghost", actionOrder: 2 },
{ groupId: "rowActions", key: "delete", icon: "TrashIcon",   tooltip: "Delete", color: "secondary", variant: "ghost", actionOrder: 3 }
```

### 8.3 One click at a time

Clicking an action disables **every button on that row** and swaps the clicked button's icon
for a spinner. A second click on a row already working is ignored outright — a double-click
can land before React repaints, and a duplicated delete is unrecoverable.

The busy state clears on whichever comes first:

1. **The items dataset settles** — the normal end of a `Patch`, `Remove` or `Refresh`.
2. **8 seconds elapse.** PCF gives no completion callback for an event (`raiseEvent` is
   fire-and-forget and the Power Fx handler may be async), so this backstop stops a handler
   that changes no data — `Navigate`, a notification — from stranding the button.

Nothing to configure. The spinner honours `prefers-reduced-motion`.

### 8.4 Placement

- `groupOrder` orders action columns relative to each other.
- `insertIndex` sets the preferred insertion point among data columns.
- `overflow = end` forces placement after all data columns.
- `actionOrder` orders buttons inside a group.

### 8.5 `visibleWhen` / `enabledWhen`

A JavaScript boolean expression with row column logical names bound as variables:

- `status === 'Approved'`
- `amount > 1000 && approver != null`
- `true`

---

## 9. Search

With `SearchableLogicalNames` empty, search covers every text (`SingleLine.*`) column. Set it
to take control — to narrow a wide table, or to include a column the type sniff skips:

```powerappsfx
SearchableLogicalNames: "cr8fd_firstname,cr8fd_lastname,cr8fd_email,createdby"
```

Search is server-driven: the names become one `Or` group, and each column contributes the
condition its **type** allows.

| Column type                 | Condition                                       |
| --------------------------- | ----------------------------------------------- |
| Text, multiline, **lookup** | `contains(field, term)`                         |
| Number, decimal, currency   | `Equal` — only when the term parses as a number |
| Number, non-numeric term    | **Skipped**                                     |
| Date, choice, boolean       | **Skipped**                                     |

Two details worth knowing, both learned from server errors:

- **No `%` wildcards.** The host renders the condition as OData `contains()`, which already
  means "contains". A SQL-style `%term%` arrives as literal text and the server rejects it
  with `Syntax error: character '%' is not valid at position …`.
- **Numeric columns are skipped for text terms.** `contains()` on a number is a hard error,
  and because every clause shares one `Or` group, a single bad column used to fail the whole
  search rather than simply not matching.

A lookup is searched through its `_x_value` primitive, which Dataverse resolves against the
related record's name — so searching "Kiran" matches rows whose **Created By** is Kiran.

The dataset's pre-existing filter is captured once and `And`-ed with the search; clearing the
search restores it.

---

## 10. Sorting

- `SortByDefaultColumnLogicalName` seeds the initial sort in `SortByDefaultColumnDirection`.
  An unrecognised name is left alone rather than sent to the server as an invalid sort.
- Left empty, nothing is imposed — the records keep the source's own order, so an unsorted
  load costs one round trip rather than two. `None` actively strips the source's sort.
- **Plain header click** sorts by that column alone, cycling `asc → desc → none`.
- **Shift+click** folds a column in as an additional level. A numbered badge shows priority.
- **Clear sort button** appears in the toolbar (before the export button) whenever a sort is
  active, and drops every level at once.
- **Lookup columns sort by the related record's name.** The request targets `_<name>_value`
  rather than the bare logical name — ordering by the navigation property itself fails with
  _"The $orderby expression must evaluate to a single value of primitive type"_, while
  Dataverse resolves the `_value` form to the related table's primary name field.

> Ordering by a name alone is a paging anti-pattern: non-unique sort keys let a record appear
> on two pages. Expect occasional boundary duplicates when sorting a large table by a name.

---

## 11. Filtering

`enableFilter` adds a filter button that opens a rule builder. Rules combine with `And` or
`Or`, and operators are offered per column type — text columns get Contains/BeginsWith/
EndsWith, numbers and dates get comparisons, lookups get the text set (they match the related
record's name).

Applied filters appear as **chips in a strip under the toolbar**, each reading as one line:

```
Filters   [ First Name  CONTAINS  kiran ×]  and  [ City  EQUAL  Chennai ×]      Clear all
```

The field, operator and value are typed differently rather than merely coloured — the field
is the strong label, the operator small uppercase and muted, the value a tinted pill — so the
eye separates them without a legend. Remove one with its `×`, or all with **Clear all**. The
toolbar's panel-toggle button shows and hides the strip, and both it and the filter button
take an accent tint while filters are applied.

Filter values go across **bare**, for the same reason as search: `Contains`, `BeginsWith` and
`EndsWith` map to the OData functions `contains()`, `startswith()` and `endswith()`, each
taking the substring itself.

---

## 12. Paging

- Page sizes: `50, 100, 500, 1000, 2000`.
- The footer shows the page number, total pages where the count is known, and
  Total/Loaded/Showing counts.
- **Total counts are only trusted on Elastic sources.** Set `dataSourceType` accordingly;
  canvas cannot count an arbitrary result set, so the footer omits what it cannot know.
- Paging is server-driven via `loadNextPage(true)`. `loadExactPage(n)` was tried and
  reverted: in canvas it re-pages 1..n internally, so every Next click re-fetched everything
  up to the target — slower the deeper you went, and on export it multiplied requests enough
  to trip the host throttle.

---

## 13. Selection

| `selectionMode` | Behaviour                                                  |
| --------------- | ---------------------------------------------------------- |
| `None`          | Default. No gutter, rows not clickable.                    |
| `Single`        | Radio gutter. Clicking the selected row again clears it.   |
| `Multiple`      | Checkbox gutter plus a header checkbox for the whole page. |

Clicking anywhere on a row toggles it — except in an **action cell**, whose clicks operate
the buttons only. On each change the control calls `setSelectedRecordIds` and raises
`onSelectionChange`. Selection is tracked by record id and is **not** cleared when paging, so
a multi-page selection accumulates.

### Reading the selection

There are deliberately **no** selection output properties. A dataset-bound code component
already exposes `Selected` and `SelectedItems`, provided by the platform:

```powerapps
datatable1.Selected.cr8fd_firstname
ForAll(datatable1.SelectedItems, ThisRecord.cr8fd_email)
CountRows(datatable1.SelectedItems)
```

Declaring properties of those names collides with the platform's own and makes the designer
fail every component update with _"Updating the code components failed"_, naming the control
but giving no reason — `pcf-scripts build` and `pac solution import` both pass first.

---

## 14. Excel export

`enableExport` adds a download button that produces a real `.xlsx` — written directly, with
no spreadsheet library and so no bundle cost beyond ~10 KB.

- **Columns** come from `columnConfig` in its order, filtered by `exportable`. Action columns
  never export.
- **Rows** cover the whole dataset, not just the current page: the export walks every page
  from the first, then returns the table to page one.
- **Types**: numbers stay numeric so Excel can sum them. Everything else exports as the
  formatted text shown in the table, keeping identifiers such as `000123` intact.
- **No row or page cap.** A short page is _not_ treated as the end — some hosts hand back a
  partial batch mid-walk. The walk stops on a page that adds no new record, or on Elastic
  sources an explicit `hasNextPage=false`.
- **Paced, not a tight loop**: ~300ms before every page request. Back-to-back requests tripped
  a host throttle after ~30k records, which then returned stale pages while still reporting
  more existed. The trade is time — a 100k-row export takes minutes, not seconds. Watch the
  footer's `Loaded:` count.
- `exportFileName` sets the name (default `export`); `.xlsx` is added if missing and the same
  name becomes the sheet name, sanitised to Excel's rules.

---

## 15. Outputs and events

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

### 15.1 `SelectedActionRow`

Clicking an action publishes every column of that row as an **object**, **without selecting
the row** — so it works with `selectionMode = None` and never disturbs `Selected`. Read a
field directly, exactly like `Selected`:

```powerappsfx
// No ParseJSON
datatable1.SelectedActionRow.cr8fd_firstname
datatable1.SelectedActionRow.createdby          // the related record's name
Value(datatable1.SelectedActionRow.cr8fd_index) // numbers stay numbers

// datatable1.OnRowAction
Switch(
    Self.ClickedActionKey,
    "view",   Navigate(scrDetail, ScreenTransition.Cover),
    "delete", Remove(BankCustomers,
                  LookUp(BankCustomers,
                      cr8fd_bankcustomersid = GUID(Self.SelectedActionRow.dataSetRecordId)))
)
```

This uses `of-type="Object"`, the framework's only non-scalar property type — which is why it
is `usage="output"` rather than `bound`. Alongside your columns it always carries
`dataSetRecordId`, plus `entityUniqueIdentifierValue` when that input is set. Values stay raw
where the platform gives a primitive and fall back to displayed text otherwise, notably for
lookups. **`SelectedActionRowJson`** carries the same row as a string for `ParseJSON` users.

### 15.2 Column resize

Releasing a resize raises `onColumnExpand` and sets `ExpandedColumnLogicalName` /
`ExpandedColumnWidth` — once on mouse-up, not per pixel of the drag:

```powerappsfx
// datatable1.OnColumnExpand — remember the user's widths
Patch(colWidths,
    LookUp(colWidths, logicalName = Self.ExpandedColumnLogicalName),
    { logicalName: Self.ExpandedColumnLogicalName,
      width:       Self.ExpandedColumnWidth })
```

---

## 16. Lookup columns

Lookups work in canvas, but only with the app configured correctly. All three are required:

1. **Add the related table as an app data source** and refresh — `createdby` and `modifiedby`
   point at **Users** (`systemuser`). Without it the platform hands the control `null` for
   both accessors even though the column's metadata arrives intact.
2. **Add the lookup field to the dataset's Fields** list in the studio.
3. **Reference the logical name with no dot** in `columnConfig` — `createdby`, not
   `CreatedBy` or `account.primarycontactid`.

When it works the cell shows the related table's **primary name** column (`systemuser` →
`fullname`). Showing a _different_ column of the related table has no direct route — use a
formula column on the table, since `AddColumns` in Power Fx is non-delegable and breaks
paging.

Sorting, filtering and search all target the `_x_value` primitive, which needs no metadata
and works on canvas. If a lookup renders blank across a whole page, the control logs a
warning naming the column and drops it from the filter picker, since a condition on it could
only match nothing.

---

## 17. Loading feedback

| Action                       | Row skeleton | Progress bar | Footer counts |
| ---------------------------- | ------------ | ------------ | ------------- |
| First load                   | ✅           | —            | shown         |
| Refresh, paging, page size   | ✅           | —            | shown         |
| **Sort**                     | ✅           | ✅           | `Updating…`   |
| **Filter** (apply and clear) | ✅           | ✅           | `Updating…`   |
| **Search**                   | ✅           | ✅           | `Updating…`   |
| Excel export                 | ✅           | ✅           | shown         |

Sort, filter and search re-query the whole set, so they run the progress bar as well as the
skeleton, and the footer shows `Updating…` — the counts describe the result set being
replaced, and printing them would state a number about to be wrong. The bar uses
`accentColor` unless `progressBarColor` overrides it.

The skeleton stays up for a **minimum of 320ms** once raised. A cached page settles within a
frame, so without it the skeleton mounted and unmounted before the browser painted and the
click looked inert. A genuinely slow load is unaffected.

---

## 18. Radix icons

**Every** icon on [radix-ui.com/icons](https://www.radix-ui.com/icons) is available by name —
the control indexes all `*Icon` exports at build time, so there is no allow-list to extend.
Copy the name from the Radix site into `icon`.

Matching is case-insensitive, ignores non-alphanumerics, and accepts the name with or without
the `Icon` suffix — `Pencil1Icon`, `Pencil1`, `pencil1` and `pencil-1` all resolve. An
unrecognised name renders no icon (the label still shows).

Convenience aliases: `approve` → `CheckIcon`, `reject` → `Cross2Icon`, `more` →
`DotsHorizontalIcon`, `edit` → `Pencil1Icon`, `delete` → `TrashIcon`, `view` → `EyeOpenIcon`,
`upload` → `UploadIcon`, `info` → `InfoCircledIcon`.

---

## 19. Diagnostics

`enableDiagnostics` traces every dataset request with a running count, then what came back:

```
[datatable] request: next → loadNextPage  { apiCallCount: 3, fromPage: 1, toPage: 2, pageSize: 500 }
[datatable] settled: next                 { apiCallCount: 3, page: 2, recordsReturned: 500, elapsedMs: 412 }
```

One `request:` line per user action is the expected pattern — more than one per click means
the host is re-querying. `settled:` carries `elapsedMs`, the wall time from request to
skeleton down; compare it against the network timing, because a large gap is client-side
work, not the fetch. `projected rows` reports the cost of turning records into rows and only
appears on a cache miss.

Useful specifics:

- `columnConfig: NOT USABLE` / `fields not mapped` — names the field that never reached the
  control, the usual cause of an empty table.
- `search: columns skipped for this term` — which columns the term could not match.
- `getFormattedValue — raw, first record, every column` — what the host actually returns per
  column, the definitive check for a blank lookup.

Export logging is deliberately sparse — `export: progress` every 20th page, and a final
`export: complete` carrying `stoppedBecause`, the one place the stop decision is explained.

Leave it off in production.

---

## 20. Performance notes

`updateView` fires for container resizes and output changes as well as new data, so the
expensive work is cached rather than repeated:

- **Row projection** is cached on the record ids, column set and a revision counter bumped
  when a load settles. Each cell costs two host calls, so a 500-row page over 20 columns is
  ~20,000 calls — worth doing once per result, not once per render. The per-cell column
  lookup is a `Map`, not a linear scan.
- **`settleLoad` returns early when there is nothing to settle.** It is called whenever the
  host looks idle, which is every quiet pass; without the guard it bumped the revision
  counter each time and reprojected the entire table continuously.
- **Config datasets** are cached on their record ids. Parsing `actionConfig` compiles
  `visibleWhen`/`enabledWhen` through `new Function`, which must not repeat per render.
- **Callback props are bound once** on the control instance; fresh arrows per pass would
  defeat the memoisation in the React component.

---

## 21. Troubleshooting

| Symptom                                                                     | Cause and fix                                                                                                                     |
| --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Table renders no data columns                                               | `columnConfig` is empty or its fields are unmapped. Check **Fields** in the studio and the `columnConfig: NOT USABLE` diagnostic. |
| Buttons show icons but no labels                                            | `actionConfig` is partially mapped — add `label`, `color` and the rest to its **Fields**.                                         |
| Lookup cell is blank                                                        | The related table is not an app data source, or the field is not in **Fields**. [§16](#16-lookup-columns)                         |
| `The $orderby expression must evaluate to a single value of primitive type` | An older build sorting a lookup by its bare name. Fixed in v0.0.118+.                                                             |
| `Syntax error: character '%' is not valid`                                  | An older build sending SQL wildcards to `contains()`. Fixed in v0.0.128+.                                                         |
| Columns collapse to narrow stubs after resizing                             | Fixed in v0.0.127+, which pins every column's width at the first resize.                                                          |
| First action click does nothing, second fires the previous event            | Fixed in v0.0.119+, which raises events only after the platform reads the outputs.                                                |
| Skeleton never appears on a fast action                                     | Fixed in v0.0.129+ with a 320ms minimum display time.                                                                             |
| Component update fails with no reason                                       | A property name colliding with a platform-provided one, such as `Selected`. [§13](#13-selection)                                  |

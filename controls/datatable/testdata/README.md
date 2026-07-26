# Local test data for `npm start` (pcf-start harness)

Three CSVs, one per dataset the control binds. Load all three — `columnConfig` is the sole
source of data columns, so with it unbound the table renders empty by design.

## How the harness reads these

The CSV carries **only names and values**. The data *type* of each column is chosen in the
harness UI after the file is loaded, and that choice is what makes a column behave as a
lookup. Verified against `pcf-start/harness.js`:

```js
getValue:          (col) => convert(raw[col], selectedType)
getFormattedValue: (col) => format(convert(raw[col], selectedType), selectedType)
```

`convert`/`format` only special-case Decimal, FP, Currency, OptionSet, Whole.None,
DateAndTime and TwoOptions. **Every `Lookup.*` type falls through to the default branch**, so
for a lookup column the harness returns the plain CSV string from both accessors.

## Steps

1. `cd controls/datatable && npm start`
2. In the harness's Data Inputs panel, pick a file for each dataset:
   - `items` → `items.csv`
   - `columnConfig` → `columnConfig.csv`
   - `actionConfig` → `actionConfig.csv`
3. For `items`, set the column types in the dropdown next to each column:

   | Column | Type |
   | --- | --- |
   | `createdby`, `modifiedby` | `Lookup.Simple` |
   | `ownerid` | `Lookup.Owner` |
   | `cr8fd_to` | `Lookup.PartyList` |
   | `createdon` | `DateAndTime.DateAndTime` |
   | `cr8fd_index` | `Whole.None` |
   | everything else | `SingleLine.Text` |

4. Turn on `enableDiagnostics` to see the `getFormattedValue — raw, first record, every column`
   line in the console.

## Getting real EntityReference objects locally (optional)

Out of the box the harness hands a `Lookup.*` column the plain CSV string, so the object shape
Dataverse actually sends — `{ id, name, entityType }` — never appears locally. To simulate it:

```sh
node scripts/patch-harness-lookups.mjs      # from powermaster/ ; --restore to undo
```

That rewrites the two default branches in the harness bundle so a `Lookup.*` column behaves
like Dataverse:

| CSV cell | `getValue()` | `getFormattedValue()` |
| --- | --- | --- |
| `Kiran Raj` | `{ id, name: "Kiran Raj", entityType }` | `"Kiran Raj"` |
| `Tony Reichert;Zoey Lang` | array of two such objects | `"Tony Reichert, Zoey Lang"` |
| *(empty)* | `""` | `""` |

Non-lookup types are untouched. Restart `npm start` after patching. It edits `node_modules`,
so `npm install` reverts it — just run it again. It is idempotent, keeps a `.orig` backup, and
aborts rather than guessing if a future pcf-start changes the bundle's shape.

## What this does and does not reproduce

**Reproduces** — the rendering path end to end: the lookup branch of `getDisplayValue`
(`getValue` → array? → else `getFormattedValue`), multi-value joining, and the empty-cell case
(row 5 leaves `createdby` blank). With the patch above, the EntityReference and PartyList
array shapes are exercised too.

**Does not reproduce — the canvas null.** In a canvas app both accessors return `null` for a
lookup even when the column is bound in Fields; that is the failure being investigated. The
harness always echoes the CSV value back, patched or not. **Do not read a green local run as
evidence that lookups work in canvas** — only the deployed app can confirm that.

// ============================================================================
// Configuration-dataset parsing — pure functions, no React/PCF-runtime deps, so they can be
// unit-tested in isolation (index.ts, the control entry, may export only the control class).
// Consumed by index.ts for both columnConfig and actionConfig field resolution.
// ============================================================================

import type { TableColumn } from "./datatable";

type DataSet = ComponentFramework.PropertyTypes.DataSet;
type EntityRecord = ComponentFramework.PropertyHelper.DataSetApi.EntityRecord;

// columnConfig columns are fixed to these exact names — no alternative field-name aliases
// (they only add confusion). Names are normalised (lowercased, non-alphanumerics stripped),
// so case/spacing differences and a Canvas-obfuscated column's real name — carried on
// col.alias — still resolve to the right field. `entityAlias` is optional: when a row sets
// it, the column is requested with the two-argument addColumn(name, entityAlias) form so it
// comes from a linked entity (e.g. addColumn("industry", "account_alias")); left blank the
// column is requested with the one-argument form (a column on the primary table).
export const ORDER_FIELD_ALIASES: Record<string, string[]> = {
  logicalName: ["logicalname"],
  index: ["index"],
  visible: ["visible"],
  exportable: ["exportable"],
  displayName: ["displayname"],
  entityAlias: ["entityalias"],
  minWidth: ["minwidth"],
  width: ["width"],
  expandable: ["expandable"],
};

export function normalizeFieldName(value: string | undefined): string {
  return (value ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * True when a config `logicalName` refers to a column identified by any of `identifiers`,
 * compared case- and separator-insensitively. A column can be known by several names — its
 * key, the underlying dataset source name, and the Canvas alias — and a maker's columnConfig
 * may use whichever they see. Matching against all of them is what lets a config written with
 * the Dataverse logical name (`cr8fd_firstname`) still resolve a column the host surfaced
 * under a Canvas alias (`firstname`) or an obfuscated name (`Column1`).
 */
export function logicalMatchesIdentifiers(
  logical: string | undefined,
  ...identifiers: (string | undefined)[]
): boolean {
  const n = normalizeFieldName(logical);
  if (!n) return false;
  return identifiers.some((id) => id != null && normalizeFieldName(id) === n);
}

/** `logicalMatchesIdentifiers` specialised to the identifiers a built TableColumn carries. */
export function columnMatchesLogical(col: TableColumn, logical: string): boolean {
  return logicalMatchesIdentifiers(logical, col.key, col.sourceKey, col.dataSetColumnAlias);
}

/**
 * Maps each canonical config field onto a column of the dataset, matching on the column's
 * logical name, its Canvas-collection alias, or its display name. Three binding surfaces have
 * to be covered:
 *  - A Dataverse-backed config table has names like `cr8fd_actionkey`, so the display name
 *    (or an alias) carries the maker's intent.
 *  - A **Canvas collection** bound to the dataset obfuscates every column name to a generic
 *    `Column1`, `Column2`, … and pushes the real property name (`logicalName`, `index`,
 *    `visible`) onto the undocumented `col.alias`. Reading only `col.name`/`col.displayName`
 *    finds nothing there, the parser returns empty rules, and the table silently falls back
 *    to the default view — so `alias` MUST be one of the candidates below. The value for such
 *    a column is still read through `col.name` (the `Column1` handle) via
 *    getValue → getFormattedValue; see `readField`.
 *
 * Every candidate is normalised and registered against the real `col.name`, so whichever
 * surface carries the intent, the field resolves to the handle used to read it.
 *
 * Resolution runs in two passes, and the order matters. An exact canonical-name match is
 * claimed for every field first; only then are the looser aliases considered. Matching
 * column-by-column instead let a broad alias win purely by column order — `key` accepts
 * `name`, so a table's primary Name column was claimed as the action key, leaving the real
 * `label` and `key` columns unmapped. A column is also claimed at most once, so two fields
 * can never resolve to the same value.
 */
export function buildAliasIndex(dataset: DataSet, aliases: Record<string, string[]>): Record<string, string> {
  const index: Record<string, string> = {};
  const byNormalized = new Map<string, string>();
  for (const col of dataset.columns ?? []) {
    // `alias` is where a Canvas collection puts the real property name when it obfuscates
    // `col.name` to `ColumnN`; on a Dataverse binding it is usually absent. First write wins,
    // so a genuine logical name is never displaced by a later coincidental alias.
    const alias = (col as unknown as { alias?: string }).alias;
    for (const candidate of [
      normalizeFieldName(col.name),
      normalizeFieldName(alias),
      normalizeFieldName(col.displayName),
    ]) {
      if (candidate && !byNormalized.has(candidate)) byNormalized.set(candidate, col.name);
    }
  }

  const claimed = new Set<string>();
  const claim = (canonical: string, options: string[]): void => {
    if (index[canonical]) return;
    for (const option of options) {
      const column = byNormalized.get(option);
      if (column && !claimed.has(column)) {
        index[canonical] = column;
        claimed.add(column);
        return;
      }
    }
  };

  // Pass 1: the field's own name, which is always unambiguous.
  for (const canonical of Object.keys(aliases)) claim(canonical, [normalizeFieldName(canonical)]);
  // Pass 2: the declared aliases, in the order they are listed.
  for (const [canonical, options] of Object.entries(aliases)) claim(canonical, options);

  return index;
}

export function readField(record: EntityRecord, fieldLogical: string | undefined): unknown {
  if (!fieldLogical) return undefined;
  const raw = record.getValue(fieldLogical);
  // A canvas collection surfaces its column values through getFormattedValue; getValue
  // returns null there. The data-cell path already falls back this way, which is why data
  // columns render while config datasets (read only through here) came back empty. A real
  // false or 0 is kept — only null/blank falls through.
  if (raw != null && raw !== "") return raw;
  const formatted = record.getFormattedValue?.(fieldLogical);
  return formatted != null && formatted !== "" ? formatted : raw;
}

/**
 * Column names to try when reading one canonical field, most specific first: the column the
 * alias index resolved, then the field's own canonical name (and lowercased), then its
 * declared aliases. Trying the canonical name directly — not only the column the alias index
 * resolved — lets a record be read even when the field never made it into `dataset.columns`
 * at all, which is the fallback actionConfig's parsing already relies on (`actionFieldCandidates`
 * / `probeField` in index.ts). Without it, a config whose columns are absent from
 * `dataset.columns` (a Canvas quirk seen on this dataset, not on actionConfig) reads as
 * completely empty even though every record actually carries the values.
 */
function fieldCandidates(canonical: string, resolved: string | undefined, aliasesForField: string[]): string[] {
  const names: string[] = [];
  if (resolved) names.push(resolved);
  names.push(canonical, canonical.toLowerCase());
  for (const alias of aliasesForField) names.push(alias);
  return Array.from(new Set(names));
}

/**
 * First non-empty value across the candidate names, read through getValue and then
 * getFormattedValue — same accessor order as `readField`, just tried across several candidate
 * names instead of only one. A name absent from the record throws on some hosts; both
 * accessors are guarded so probing a name that does not exist never aborts the read.
 */
function probeField(record: EntityRecord, candidates: string[]): unknown {
  for (const name of candidates) {
    let raw: unknown = null;
    try {
      raw = record.getValue(name);
    } catch {
      // Not a property on this record — try the next candidate.
    }
    if (raw != null && raw !== "") return raw;
    let formatted: string | null | undefined;
    try {
      formatted = record.getFormattedValue?.(name);
    } catch {
      // Ditto.
    }
    if (formatted != null && formatted !== "") return formatted;
  }
  return undefined;
}

function probeString(record: EntityRecord, candidates: string[]): string | undefined {
  const raw = probeField(record, candidates);
  if (raw == null) return undefined;
  if (typeof raw === "string") return raw;
  if (typeof raw === "number" || typeof raw === "boolean") return String(raw);
  return undefined;
}

function probeNumber(record: EntityRecord, candidates: string[]): number | undefined {
  const raw = probeField(record, candidates);
  if (raw == null || raw === "") return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

/** `undefined` when the field produced nothing on this record, so the caller can fall back
 * to a default instead of misreading absence as false. */
function probeBooleanOrUndefined(record: EntityRecord, candidates: string[]): boolean | undefined {
  const raw = probeField(record, candidates);
  if (raw == null || raw === "") return undefined;
  if (typeof raw === "boolean") return raw;
  if (typeof raw === "number") return raw !== 0;
  if (typeof raw === "string") return /^(true|yes|y|1)$/i.test(raw.trim());
  return undefined;
}

export function readFieldAsString(record: EntityRecord, fieldLogical: string | undefined): string | undefined {
  const raw = readField(record, fieldLogical);
  if (raw == null) return undefined;
  if (typeof raw === "string") return raw;
  if (typeof raw === "number" || typeof raw === "boolean") return String(raw);
  return undefined;
}

export function readFieldAsNumber(record: EntityRecord, fieldLogical: string | undefined): number | undefined {
  const raw = readField(record, fieldLogical);
  if (raw == null || raw === "") return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

/**
 * Tolerant truthiness for maker-entered flags: Power Fx booleans arrive as real booleans,
 * but the same column typed by hand can be "true", "yes", "1" or "Y".
 */
export function readFieldAsBoolean(record: EntityRecord, fieldLogical: string | undefined): boolean {
  const raw = readField(record, fieldLogical);
  if (raw == null || raw === "") return false;
  if (typeof raw === "boolean") return raw;
  if (typeof raw === "number") return raw !== 0;
  if (typeof raw === "string") return /^(true|yes|y|1)$/i.test(raw.trim());
  return false;
}

export interface ColumnConfigRules {
  /** Column key to target position, driving the rendered order. */
  order: Map<string, number>;
  /**
   * Every logical name the config lists, whatever its visible flag. columnConfig is the sole
   * source of data columns, so each listed name becomes a column.
   */
  listed: string[];
  /** Listed columns that should render, in index order (i.e. not marked visible=false). */
  visibleOrder: string[];
  /** Columns to export, in index order. */
  exportOrder: string[];
  labels: Map<string, string>;
  /**
   * Logical name → linked-entity alias, for the rows that set the optional `entityAlias`
   * field. Present names are requested with addColumn(logicalName, entityAlias) so the column
   * is pulled from that linked entity; absent names use the one-argument form.
   */
  entityAliases: Map<string, string>;
  /**
   * Column width rules, all optional and all in pixels.
   *  - `width` fixes the column: it renders at exactly this width and the user cannot resize
   *    it at all (an explicit width is a decision, not a starting point).
   *  - `minWidth` sets a floor: the column can be widened freely but never dragged narrower.
   *  - `expandable` false blocks resizing outright; omitted, a column with no fixed `width`
   *    is expandable by default.
   */
  widths: Map<string, number>;
  minWidths: Map<string, number>;
  expandable: Map<string, boolean>;
  hasVisibleField: boolean;
  hasExportableField: boolean;
}

export function parseColumnConfig(dataset: DataSet): ColumnConfigRules {
  const rules: ColumnConfigRules = {
    order: new Map<string, number>(),
    listed: [],
    visibleOrder: [],
    exportOrder: [],
    labels: new Map<string, string>(),
    entityAliases: new Map<string, string>(),
    widths: new Map<string, number>(),
    minWidths: new Map<string, number>(),
    expandable: new Map<string, boolean>(),
    hasVisibleField: false,
    hasExportableField: false,
  };
  if (!dataset?.sortedRecordIds || dataset.sortedRecordIds.length === 0) return rules;

  // Resolve column names once from dataset.columns (for a Dataverse table or a mapped canvas
  // column), then build a per-field candidate list that also tries the canonical name
  // directly — mirroring parseActionConfig's actionFieldCandidates/probeField in index.ts.
  // That direct try is what lets a record still be read when `dataset.columns` does not
  // enumerate the field at all, which is the gap that left columnConfig empty while
  // actionConfig, reading the same kind of binding, came through fine.
  const fieldIndex = buildAliasIndex(dataset, ORDER_FIELD_ALIASES);
  const cand: Record<string, string[]> = {};
  for (const canonical of Object.keys(ORDER_FIELD_ALIASES)) {
    cand[canonical] = fieldCandidates(canonical, fieldIndex[canonical], ORDER_FIELD_ALIASES[canonical]);
  }

  const listed: { logical: string; index: number }[] = [];
  const visible: { logical: string; index: number }[] = [];
  const exportable: { logical: string; index: number }[] = [];

  for (const recordId of dataset.sortedRecordIds) {
    const record = dataset.records[recordId];
    if (!record) continue;
    const logical = probeString(record, cand.logicalName);
    if (!logical) continue;

    const index = probeNumber(record, cand.index);
    if (index != null && index >= 0) rules.order.set(logical, index);
    // Rows with no index still count; they simply sort after the positioned ones.
    const sortAt = index ?? Number.MAX_SAFE_INTEGER;

    listed.push({ logical, index: sortAt });

    const displayName = probeString(record, cand.displayName);
    if (displayName) rules.labels.set(logical, displayName);

    // Optional: pull this column from a linked entity via the two-argument addColumn form.
    const entityAlias = probeString(record, cand.entityAlias);
    if (entityAlias) rules.entityAliases.set(logical, entityAlias);

    // Width rules. Zero and negatives are ignored rather than pinning a column shut.
    const width = probeNumber(record, cand.width);
    if (width != null && width > 0) rules.widths.set(logical, width);
    const minWidth = probeNumber(record, cand.minWidth);
    if (minWidth != null && minWidth > 0) rules.minWidths.set(logical, minWidth);
    const expandableRaw = probeBooleanOrUndefined(record, cand.expandable);
    if (expandableRaw != null) rules.expandable.set(logical, expandableRaw);

    // A column shows only when it is listed AND its `visible` flag is truthy. `visible` is
    // mandatory: a listed row without visible=true stays hidden, which is how a column is
    // exported without being displayed. The one concession is a config that carries no
    // `visible` field at all (on any row) — there the maker is not using visibility, so
    // listing alone shows the column rather than blanking the table. Detected per record
    // rather than gated on dataset.columns, so a field absent from that metadata but present
    // on the record is still honoured.
    const visibleRaw = probeBooleanOrUndefined(record, cand.visible);
    if (visibleRaw != null) rules.hasVisibleField = true;
    const isVisible = visibleRaw ?? true;
    if (isVisible) visible.push({ logical, index: sortAt });

    // `exportable` overrides visibility for the workbook; without it, export mirrors what
    // is on screen, so hiding a column also drops it from the file.
    const exportableRaw = probeBooleanOrUndefined(record, cand.exportable);
    if (exportableRaw != null) rules.hasExportableField = true;
    const isExportable = exportableRaw ?? isVisible;
    if (isExportable) exportable.push({ logical, index: sortAt });
  }

  listed.sort((a, b) => a.index - b.index);
  visible.sort((a, b) => a.index - b.index);
  exportable.sort((a, b) => a.index - b.index);
  rules.listed = listed.map((e) => e.logical);
  rules.visibleOrder = visible.map((e) => e.logical);
  rules.exportOrder = exportable.map((e) => e.logical);
  return rules;
}

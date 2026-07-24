import * as React from "react";
import { IInputs, IOutputs } from "./generated/ManifestTypes";
import {
  Datatable,
  type DatatableProps,
  type TableColumn,
  type TableRow,
  type ActionButtonConfig,
  type ActiveSort,
  type SortDirection,
  type RowActionPayload,
  type ColumnOrderChangePayload,
  type SkeletonAction,
  type SectionStyles,
  type SelectionMode,
  STYLE_SECTIONS,
} from "./datatable";
import { buildXlsx, downloadBlob, type XlsxCell, type XlsxColumn } from "./xlsx";

type DataSet = ComponentFramework.PropertyTypes.DataSet;
type EntityRecord = ComponentFramework.PropertyHelper.DataSetApi.EntityRecord;
type FilterExpression = ComponentFramework.PropertyHelper.DataSetApi.FilterExpression;

// Canvas streams one page at a time — the control never asks for the whole set.
const PAGE_SIZE_OPTIONS = [50, 100, 500, 1000, 2000];
const DEFAULT_PAGE_SIZE = 500;

// Ceiling on how long the skeleton may stay up when the host reports nothing back. Firing
// early is cheap — the records are already on screen and a later arrival re-renders — so
// this is kept close to a realistic fetch rather than to a worst case.
const SKELETON_SAFETY_MS = 2000;

// How long the host may be quiet after a request before an idle dataset counts as finished.
const SETTLE_IDLE_MS = 600;

// How long the first-load skeleton waits before concluding the binding is genuinely empty.
// The wait restarts while the host is still fetching, so this only has to cover the gap
// before a fetch begins, not the fetch itself.
const FIRST_LOAD_GRACE_MS = 3000;
// Ceiling on those restarts, so a host stuck reporting `loading` cannot hold the skeleton
// for ever.
const FIRST_LOAD_MAX_WAITS = 8;

// How often the export walk prints a progress line — every Nth page rather than every page,
// which was most of the console noise on a large export.
const EXPORT_PROGRESS_EVERY_PAGES = 20;

// A page that adds no new record is retried this many times, with a pause between attempts,
// before the walk trusts it as the real end rather than a transient host hiccup.
const EXPORT_EMPTY_RETRY_LIMIT = 4;
const EXPORT_EMPTY_RETRY_DELAY_MS = 1200;

// Pause before EVERY export page request (not just retries). Firing requests back-to-back
// with no gap tripped a host throttle around ~30k records that then returned stale, already-
// seen pages while still claiming more existed; pacing keeps the burst under that threshold.
// The trade is speed: a large export becomes many paced round trips rather than a tight loop.
const EXPORT_PAGE_PACING_MS = 2000;

// Aliases accepted in the actionConfig dataset, mapped to canonical field names.
const ACTION_FIELD_ALIASES: Record<string, string[]> = {
  groupId:       ["groupid", "actiongroupid", "columnid", "groupkey"],
  groupOrder:    ["grouporder", "columnorder"],
  groupLabel:    ["grouplabel", "columnlabel", "headerlabel"],
  insertIndex:   ["insertindex", "placement", "columnindex"],
  overflow:      ["overflow"],
  key:           ["key", "actionkey", "buttonkey", "name"],
  label:         ["label", "buttonlabel", "text"],
  icon:          ["icon", "iconname"],
  variant:       ["variant", "buttonvariant"],
  size:          ["size", "buttonsize"],
  radius:        ["radius", "buttonradius"],
  color:         ["color", "buttoncolor"],
  tooltip:       ["tooltip", "title"],
  visibleWhen:   ["visiblewhen", "visibleexpression", "showwhen"],
  enabledWhen:   ["enabledwhen", "enabledexpression"],
  actionOrder:   ["actionorder", "buttonorder", "order"],
  widthPx:       ["widthpx", "columnwidth"],
  iconSize:      ["iconsize", "iconwidth"],
  buttonWidth:   ["buttonwidth", "btnwidth", "width"],
  buttonHeight:  ["buttonheight", "btnheight", "height"],
};

// Aliases accepted in the columnConfig dataset.
const ORDER_FIELD_ALIASES: Record<string, string[]> = {
  logicalName: ["logicalname", "columnkey", "columnid", "key", "name", "groupid"],
  index:       ["index", "targetindex", "position", "order"],
  visible:     ["visible", "isvisible", "show", "display", "showincolumn"],
  exportable:  ["exportable", "isexportable", "export", "includeinexport"],
};

// Host-injected bookkeeping columns (e.g. canvas collections) that must never render.
const SYSTEM_COLUMN_NAMES = new Set(["rowkey", "parentkey"]);

// ============================================================================
// tableStyles parser — per-section CSS overrides merged over the built-in look.
// ============================================================================

/** `background-color` -> `backgroundColor`, so either casing works in the JSON. */
function toCamelCase(property: string): string {
  return property.trim().replace(/-+([a-z0-9])/gi, (_, chr: string) => chr.toUpperCase());
}

function normalizeStyleBlock(value: unknown): React.CSSProperties | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (val == null || typeof val === "object") continue;
    out[toCamelCase(key)] = val;
  }
  return Object.keys(out).length > 0 ? (out as React.CSSProperties) : undefined;
}

/**
 * Reads the tableStyles JSON. Anything malformed is ignored rather than thrown, so a
 * half-typed value in the maker never breaks the table — it just styles nothing.
 */
function parseTableStyles(raw: string | null): SectionStyles {
  if (!raw?.trim()) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};

  const source = parsed as Record<string, unknown>;
  const out: SectionStyles = {};
  for (const section of STYLE_SECTIONS) {
    const block = normalizeStyleBlock(source[section]);
    if (block) out[section] = block;
  }
  return out;
}

// ============================================================================
// Lookup helper — defensive against EntityReference / LookupValue shapes.
// ============================================================================

function extractLookupName(raw: unknown): string | null {
  if (raw == null) return null;
  if (Array.isArray(raw)) {
    if (raw.length === 0) return null;
    const names = raw.map((item) => extractLookupName(item)).filter((n): n is string => !!n);
    return names.length ? names.join(", ") : null;
  }
  if (typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    if (typeof obj.name === "string" && obj.name) return obj.name;
    if (typeof obj.entityType === "string" && typeof obj.id === "string") return obj.id;
  }
  if (typeof raw === "string") return raw;
  return null;
}

function getDisplayValue(record: EntityRecord, column: ComponentFramework.PropertyHelper.DataSetApi.Column): string {
  const logical = column.name;
  const dataType = column.dataType ?? "";
  if (dataType.startsWith("Lookup")) {
    const raw = record.getValue(logical);
    const name = extractLookupName(raw);
    if (name) return name;
    const formatted = record.getFormattedValue(logical);
    return formatted ?? "";
  }
  const formatted = record.getFormattedValue(logical);
  if (formatted != null && formatted !== "") return formatted;
  const raw = record.getValue(logical);
  if (raw == null) return "";
  if (typeof raw === "string" || typeof raw === "number" || typeof raw === "boolean") return String(raw);
  const name = extractLookupName(raw);
  return name ?? "";
}

// ============================================================================
// Field-by-alias helpers for the configuration datasets.
// ============================================================================

function normalizeFieldName(value: string | undefined): string {
  return (value ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * Maps each canonical config field onto a column of the dataset, matching on the column's
 * logical name or its display name — a Dataverse-backed config table has names like
 * `cr8fd_actionkey`, so only the display name carries the intent.
 *
 * Resolution runs in two passes, and the order matters. An exact canonical-name match is
 * claimed for every field first; only then are the looser aliases considered. Matching
 * column-by-column instead let a broad alias win purely by column order — `key` accepts
 * `name`, so a table's primary Name column was claimed as the action key, leaving the real
 * `label` and `key` columns unmapped. A column is also claimed at most once, so two fields
 * can never resolve to the same value.
 */
function buildAliasIndex(dataset: DataSet, aliases: Record<string, string[]>): Record<string, string> {
  const index: Record<string, string> = {};
  const byNormalized = new Map<string, string>();
  for (const col of dataset.columns ?? []) {
    for (const candidate of [normalizeFieldName(col.name), normalizeFieldName(col.displayName)]) {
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

function readField(record: EntityRecord, fieldLogical: string | undefined): unknown {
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

function readFieldAsString(record: EntityRecord, fieldLogical: string | undefined): string | undefined {
  const raw = readField(record, fieldLogical);
  if (raw == null) return undefined;
  if (typeof raw === "string") return raw;
  if (typeof raw === "number" || typeof raw === "boolean") return String(raw);
  return undefined;
}

function readFieldAsNumber(record: EntityRecord, fieldLogical: string | undefined): number | undefined {
  const raw = readField(record, fieldLogical);
  if (raw == null || raw === "") return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

/**
 * Tolerant truthiness for maker-entered flags: Power Fx booleans arrive as real booleans,
 * but the same column typed by hand can be "true", "yes", "1" or "Y".
 */
function readFieldAsBoolean(record: EntityRecord, fieldLogical: string | undefined): boolean {
  const raw = readField(record, fieldLogical);
  if (raw == null || raw === "") return false;
  if (typeof raw === "boolean") return raw;
  if (typeof raw === "number") return raw !== 0;
  if (typeof raw === "string") return /^(true|yes|y|1)$/i.test(raw.trim());
  return false;
}

// ============================================================================
// Expression evaluator — used for visibleWhen / enabledWhen on action buttons.
// Maker-controlled expressions, evaluated with row values bound as `row`.
// ============================================================================

function compileRule(expr: string | undefined): ((row: Record<string, unknown>) => boolean) | undefined {
  if (!expr) return undefined;
  const trimmed = expr.trim();
  if (!trimmed) return undefined;
  if (/^true$/i.test(trimmed)) return () => true;
  if (/^false$/i.test(trimmed)) return () => false;
  try {
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    const fn = new Function("row", `with(row){ return (${trimmed}); }`) as (
      row: Record<string, unknown>,
    ) => unknown;
    return (row) => {
      try {
        return !!fn(row);
      } catch {
        return false;
      }
    };
  } catch {
    return undefined;
  }
}

// ============================================================================
// actionConfig parser — produces synthetic action columns grouped by groupId.
// ============================================================================

interface ActionGroupSpec {
  groupId: string;
  groupOrder: number;
  groupLabel?: string;
  insertIndex?: number;
  overflow?: string;
  widthPx?: number;
  buttons: ActionButtonConfig[];
}

/**
 * Column names to try when reading one canonical action field, most specific first:
 * the column the alias index resolved (a Dataverse table's prefixed logical name), then the
 * field's own name in a few casings, then its aliases. Probing the names directly — not only
 * the resolved column — lets a canvas collection be read even when the field never made it
 * into the dataset's column list, which is the failure mode that left buttons unstyled.
 */
function actionFieldCandidates(canonical: string, resolved: string | undefined): string[] {
  const names: string[] = [];
  if (resolved) names.push(resolved);
  names.push(canonical, canonical.toLowerCase());
  for (const alias of ACTION_FIELD_ALIASES[canonical] ?? []) names.push(alias);
  return Array.from(new Set(names));
}

/**
 * First non-empty value across the candidate names, read through getValue and then
 * getFormattedValue. Canvas collections surface values through getFormattedValue and return
 * null from getValue; a missing column throws from either, so both are guarded.
 */
function probeField(record: EntityRecord, candidates: string[]): unknown {
  for (const name of candidates) {
    let raw: unknown = null;
    try {
      raw = record.getValue(name);
    } catch {
      // Not a column on this record — try the next candidate.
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

function parseActionConfig(dataset: DataSet): ActionGroupSpec[] {
  if (!dataset?.sortedRecordIds || dataset.sortedRecordIds.length === 0) return [];

  // Resolve column names once (for Dataverse tables), then build the candidate list per
  // field so each record read is a cheap lookup.
  const resolved = buildAliasIndex(dataset, ACTION_FIELD_ALIASES);
  const cand: Record<string, string[]> = {};
  for (const canonical of Object.keys(ACTION_FIELD_ALIASES)) {
    cand[canonical] = actionFieldCandidates(canonical, resolved[canonical]);
  }

  const groups = new Map<string, ActionGroupSpec>();

  for (const recordId of dataset.sortedRecordIds) {
    const record = dataset.records[recordId];
    if (!record) continue;

    const groupId = probeString(record, cand.groupId) ?? "actions";
    const button: ActionButtonConfig = {
      key: probeString(record, cand.key) ?? recordId,
      label: probeString(record, cand.label),
      icon: probeString(record, cand.icon),
      variant: probeString(record, cand.variant) as ActionButtonConfig["variant"],
      size: probeString(record, cand.size) as ActionButtonConfig["size"],
      radius: probeString(record, cand.radius) as ActionButtonConfig["radius"],
      color: probeString(record, cand.color),
      tooltip: probeString(record, cand.tooltip),
      visibleWhen: compileRule(probeString(record, cand.visibleWhen)),
      enabledWhen: compileRule(probeString(record, cand.enabledWhen)),
      actionOrder: probeNumber(record, cand.actionOrder),
      iconSize: probeNumber(record, cand.iconSize),
      buttonWidth: probeNumber(record, cand.buttonWidth),
      buttonHeight: probeNumber(record, cand.buttonHeight),
    };

    let group = groups.get(groupId);
    if (!group) {
      group = {
        groupId,
        groupOrder: probeNumber(record, cand.groupOrder) ?? 0,
        groupLabel: probeString(record, cand.groupLabel),
        insertIndex: probeNumber(record, cand.insertIndex),
        overflow: probeString(record, cand.overflow),
        widthPx: probeNumber(record, cand.widthPx),
        buttons: [],
      };
      groups.set(groupId, group);
    } else {
      // Group-level fields can be supplied on any row; keep first non-null.
      group.groupLabel ??= probeString(record, cand.groupLabel);
      group.insertIndex ??= probeNumber(record, cand.insertIndex);
      group.overflow ??= probeString(record, cand.overflow);
      group.widthPx ??= probeNumber(record, cand.widthPx);
      const go = probeNumber(record, cand.groupOrder);
      if (go != null) group.groupOrder = go;
    }
    group.buttons.push(button);
  }

  const out = Array.from(groups.values());
  out.sort((a, b) => a.groupOrder - b.groupOrder);
  for (const g of out) g.buttons.sort((a, b) => (a.actionOrder ?? 0) - (b.actionOrder ?? 0));
  return out;
}

function actionGroupToColumn(group: ActionGroupSpec): TableColumn {
  return {
    key: `__action__:${group.groupId}`,
    label: group.groupLabel ?? "",
    sortable: false,
    searchable: false,
    type: "action",
    dataType: "Action",
    actionGroupId: group.groupId,
    buttons: group.buttons,
    widthPx: group.widthPx,
  };
}

// ============================================================================
// columnConfig parser — sparse rules, applied stably.
// ============================================================================

/**
 * State of an export that is walking the dataset page by page. The host only ever holds
 * one page, so every page has to be visited and drained before the workbook can be built.
 */
interface ExportRun {
  columns: XlsxColumn[];
  rows: XlsxCell[][];
  /** Record ids already drained, so an overlapping page cannot duplicate rows. */
  seen: Set<string>;
  pagesVisited: number;
  /** Page the user was on when they hit export, restored once the walk finishes. */
  startPage: number;
  startedAt: number;
  /**
   * Consecutive pages in a row that added no new record. A page like this is ambiguous —
   * it could mean the data is exhausted, or it could mean a transient host hiccup (a
   * connector throttle or timeout tripped by firing requests back-to-back with no pause)
   * momentarily returned nothing. It is retried a few times before being trusted as the
   * real end; a genuine end keeps returning empty across the retries, a transient one
   * recovers.
   */
  emptyStreak: number;
  /**
   * True while a retry's delay is pending. Guards against the unrelated settle machinery
   * (the 2s skeleton safety timer, or `hostFinished`'s quiet-host check) re-entering
   * `advanceExport` for the same unchanged page before the retry's own request has even
   * been sent, which would double-count the attempt.
   */
  retryPending: boolean;
  /**
   * Absolute page number whose settle is currently being evaluated — i.e. the page most
   * recently requested via `loadExactPage`, whether that request is still pending or has
   * just landed. A retry re-fires this exact number (the page that came back empty); a
   * successful advance computes `lastRequestedPage + 1`, fires that, and only THEN moves
   * this forward — never eagerly, since eagerly advancing it before knowing whether the
   * in-flight request would succeed was what caused an empty page's retry to silently
   * target the WRONG page number in an earlier version of this logic.
   */
  lastRequestedPage: number;
}


interface ColumnConfigRules {
  /** Column key to target position, driving the rendered order. */
  order: Map<string, number>;
  /**
   * Every logical name the config lists, whatever its visible flag. When any of these match
   * a real data column the config governs visibility — it becomes the allow-list — so a
   * listed column shows and an unlisted one is hidden.
   */
  listed: string[];
  /** Listed columns that should render, in index order (i.e. not marked visible=false). */
  visibleOrder: string[];
  /** Columns to export, in index order. */
  exportOrder: string[];
  hasVisibleField: boolean;
  hasExportableField: boolean;
}

function parseColumnConfig(dataset: DataSet): ColumnConfigRules {
  const rules: ColumnConfigRules = {
    order: new Map<string, number>(),
    listed: [],
    visibleOrder: [],
    exportOrder: [],
    hasVisibleField: false,
    hasExportableField: false,
  };
  if (!dataset?.sortedRecordIds || dataset.sortedRecordIds.length === 0) return rules;

  const fieldIndex = buildAliasIndex(dataset, ORDER_FIELD_ALIASES);
  rules.hasVisibleField = fieldIndex.visible != null;
  rules.hasExportableField = fieldIndex.exportable != null;

  const listed: { logical: string; index: number }[] = [];
  const visible: { logical: string; index: number }[] = [];
  const exportable: { logical: string; index: number }[] = [];

  for (const recordId of dataset.sortedRecordIds) {
    const record = dataset.records[recordId];
    if (!record) continue;
    const logical = readFieldAsString(record, fieldIndex.logicalName);
    if (!logical) continue;

    const index = readFieldAsNumber(record, fieldIndex.index);
    if (index != null && index >= 0) rules.order.set(logical, index);
    // Rows with no index still count; they simply sort after the positioned ones.
    const sortAt = index ?? Number.MAX_SAFE_INTEGER;

    listed.push({ logical, index: sortAt });

    // A column shows only when it is listed AND its `visible` flag is truthy. `visible` is
    // mandatory: a listed row without visible=true stays hidden, which is how a column is
    // exported without being displayed. The one concession is a config that carries no
    // `visible` field at all — there the maker is not using visibility, so listing alone
    // shows the column rather than blanking the table.
    const isVisible = rules.hasVisibleField
      ? readFieldAsBoolean(record, fieldIndex.visible)
      : true;
    if (isVisible) visible.push({ logical, index: sortAt });

    // `exportable` overrides visibility for the workbook; without it, export mirrors what
    // is on screen, so hiding a column also drops it from the file.
    const isExportable = rules.hasExportableField
      ? readFieldAsBoolean(record, fieldIndex.exportable)
      : isVisible;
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

/**
 * Restricts the table to the data columns the config lists. columnConfig acts as an
 * allow-list: whenever any listed name matches a real data column, only listed columns show
 * (minus any marked visible=false), and unlisted ones are hidden.
 *
 * The match check is the safety valve. If the config is empty, or every listed name is a
 * typo that matches nothing, the config is treated as not governing visibility and all
 * columns render — so a misconfigured list never blanks the whole table. Action columns come
 * from actionConfig and always pass.
 */
function applyColumnVisibility(columns: TableColumn[], rules: ColumnConfigRules): TableColumn[] {
  const listed = new Set(rules.listed);
  const governs = columns.some((c) => c.type === "data" && listed.has(c.key));
  if (!governs) return columns;

  const allowed = new Set(rules.visibleOrder);
  return columns.filter((c) => c.type !== "data" || allowed.has(c.key));
}

function applyColumnOrder(columns: TableColumn[], rules: Map<string, number>): string[] {
  if (rules.size === 0) return columns.map((c) => c.key);

  const keyForLogical = (logical: string): string | undefined => {
    for (const c of columns) {
      if (c.type === "action" && c.actionGroupId === logical) return c.key;
      if (c.type === "data" && c.key === logical) return c.key;
    }
    return undefined;
  };

  const pinned: { key: string; index: number }[] = [];
  for (const [logical, idx] of rules.entries()) {
    const key = keyForLogical(logical);
    if (key) pinned.push({ key, index: idx });
  }
  pinned.sort((a, b) => a.index - b.index);

  const remaining = columns.map((c) => c.key).filter((k) => !pinned.some((p) => p.key === k));
  const result: (string | undefined)[] = [];
  for (const p of pinned) {
    while (result.length < p.index) result.push(undefined);
    result[p.index] = p.key;
  }
  // Fill holes with remaining columns in original order.
  const out: string[] = [];
  let ri = 0;
  for (let i = 0; i < Math.max(result.length, columns.length); i++) {
    if (result[i]) {
      out.push(result[i]!);
    } else if (ri < remaining.length) {
      out.push(remaining[ri++]);
    }
  }
  while (ri < remaining.length) out.push(remaining[ri++]);
  return out;
}

// ============================================================================
// Action group placement into the data column list.
// ============================================================================

function mergeActionColumns(dataColumns: TableColumn[], groups: ActionGroupSpec[]): TableColumn[] {
  const result = dataColumns.slice();
  const ends: TableColumn[] = [];
  const placed = groups.slice();

  for (const group of placed) {
    const col = actionGroupToColumn(group);
    if (group.overflow === "end" || group.insertIndex == null) {
      ends.push(col);
      continue;
    }
    const idx = Math.min(Math.max(group.insertIndex, 0), result.length);
    result.splice(idx, 0, col);
  }
  return [...result, ...ends];
}

// ============================================================================
// Control class
// ============================================================================

export class datatable implements ComponentFramework.ReactControl<IInputs, IOutputs> {
  private notifyOutputChanged: () => void;
  private context: ComponentFramework.Context<IInputs>;

  // Output state.
  private selectedRecordId = "";
  private clickedActionKey = "";
  private clickedActionLabel = "";
  private clickedActionPayload = "";
  private movedColumnLogicalName = "";
  private movedColumnIndex = 0;

  // Internal UI state.
  private searchValue = "";
  private pendingSkeletonAction: SkeletonAction = null;
  private hasLoadedOnce = false;
  private baseFilter: FilterExpression | null = null;
  private baseFilterCaptured = false;
  private userHasAppliedSort = false;
  private defaultSortApplied = false;
  private defaultPageSizeApplied = false;
  private activeSorts: ActiveSort[] = [];
  // Canvas does not report a reliable firstPageNumber, so the page cursor is tracked here.
  private currentPage = 1;
  // Record-id fingerprint of the page on screen, used to detect a next-page request
  // that the host silently ignored because there is nothing left to load.
  private pageSignature = "";
  private reachedEnd = false;
  private recoveringPage = false;
  // Whether the host has confirmed the in-flight load by reporting the dataset busy.
  private loadStarted = false;
  private skeletonTimer: number | null = null;
  // Page the in-flight request is trying to reach; applied only once records confirm it.
  private pendingPageTarget: number | null = null;
  private firstLoadGraceTimer: number | null = null;
  private exportPageTimer: number | null = null;
  private firstLoadWaits = 0;
  // Running count of requests handed to the host, reported by the diagnostics log.
  private datasetRequestCount = 0;
  private requestIssuedAt = 0;
  // Unique record ids pulled into memory for the current query. Cleared whenever a fresh
  // query is issued (search, refresh, sort, page size, export) so it tracks progress against
  // what is on screen now, not a stale prior query. During an export this climbs with every
  // page drained, giving a live in-progress count in the footer.
  private loadedRecordIds = new Set<string>();
  // Parsed form of the tableStyles JSON, recomputed only when the raw text changes.
  private tableStylesRaw: string | null = null;
  private tableStylesParsed: SectionStyles = {};

  // Projection caches. Each is keyed on the inputs that can change its result, so an
  // updateView triggered by anything other than new data reuses the previous work.
  private cachedRows: TableRow[] | null = null;
  private cachedRowsKey = "";
  // Bumped whenever a load settles, so a refresh that returns the same record ids with
  // different field values still reprojects.
  private rowsRevision = 0;
  private cachedColumns: TableColumn[] | null = null;
  private cachedColumnsKey = "";
  private cachedActionGroups: ActionGroupSpec[] = [];
  private cachedActionKey = "";
  private cachedOrderRules: ColumnConfigRules = {
    order: new Map<string, number>(),
    listed: [],
    visibleOrder: [],
    exportOrder: [],
    hasVisibleField: false,
    hasExportableField: false,
  };
  private cachedOrderKey = "";
  // The column set the stable handlers below close over.
  private currentColumns: TableColumn[] = [];
  // Every data column before visibility filtering; the export reads this so a column hidden
  // from the table but flagged exportable still reaches the workbook.
  private allDataColumns: TableColumn[] = [];

  // In-flight export. Null whenever no export is running.
  private exportRun: ExportRun | null = null;

  // Selection state, keyed by dataset record id so it survives re-renders.
  private selectedIds: string[] = [];

  // Bound once so their identity survives across renders. Each reads the current column
  // set from the field above rather than capturing a per-render array.
  private readonly handleSearchChange = (value: string): void => this.applySearch(value);
  private readonly handleRefresh = (): void => this.refresh();
  private readonly handleNextPage = (): void => this.nextPage();
  private readonly handlePreviousPage = (): void => this.previousPage();
  private readonly handlePageSizeChange = (size: number): void => this.setPageSize(size);
  private readonly handleToggleSort = (key: string): void =>
    this.toggleSort(key, this.currentColumns);
  private readonly handleColumnOrder = (payload: ColumnOrderChangePayload): void =>
    this.handleColumnOrderChange(payload, this.currentColumns);
  private readonly handleActionClick = (payload: RowActionPayload): void =>
    this.handleActionButtonClick(payload);
  private readonly handleSelection = (recordIds: string[]): void =>
    this.handleSelectionChange(recordIds);
  private readonly handleExport = (): void => this.startExport();

  public init(
    context: ComponentFramework.Context<IInputs>,
    notifyOutputChanged: () => void,
  ): void {
    this.context = context;
    this.notifyOutputChanged = notifyOutputChanged;
    context.mode.trackContainerResize?.(true);

    // Canvas reports an idle, empty dataset before its first fetch begins, which is
    // indistinguishable from a genuinely empty binding. Hold the first-load skeleton over
    // that window so the table opens on a skeleton instead of a flash of "No records",
    // and give up afterwards so an empty binding still resolves to the empty state.
    this.armFirstLoadGrace();
  }

  /**
   * Holds the first-load skeleton up until the binding proves to be empty. When the wait
   * expires while the host is still fetching it restarts, so a slow first load keeps the
   * skeleton rather than flashing "No records" and then filling in behind it.
   */
  private armFirstLoadGrace(): void {
    if (this.firstLoadGraceTimer != null) window.clearTimeout(this.firstLoadGraceTimer);
    this.firstLoadGraceTimer = window.setTimeout(() => {
      this.firstLoadGraceTimer = null;
      if (this.hasLoadedOnce) return;

      const stillFetching = this.context.parameters.items?.loading === true;
      if (stillFetching && this.firstLoadWaits < FIRST_LOAD_MAX_WAITS) {
        this.firstLoadWaits++;
        this.armFirstLoadGrace();
        return;
      }

      this.logDiagnostic("first load: giving up on records", {
        waits: this.firstLoadWaits,
        stillFetching,
      });
      this.hasLoadedOnce = true;
      this.notifyOutputChanged();
    }, FIRST_LOAD_GRACE_MS);
  }

  public updateView(context: ComponentFramework.Context<IInputs>): React.ReactElement {
    this.context = context;
    const itemsDs = context.parameters.items;
    const actionDs = context.parameters.actionConfig;
    const columnConfigDs = context.parameters.columnConfig;

    this.ensureDefaultPageSize(itemsDs);
    this.captureBaseFilter(itemsDs);
    this.applyDefaultSort(itemsDs);
    this.syncActiveSortsFromDataset(itemsDs);

    if (itemsDs.loading) {
      // The requested load has actually begun; its verdict settles on a later pass.
      this.loadStarted = true;
    }
    if (itemsDs.sortedRecordIds.length > 0) this.markFirstLoadComplete();

    // A load is finished once the records actually move, or once the host clears a
    // loading flag it had set. The record check carries the logic on its own where the
    // host leaves `loading` permanently set — there the flag would never settle the
    // skeleton, and paging would sit under it for good.
    const signature = itemsDs.sortedRecordIds.join("|");
    const recordsMoved = signature !== this.pageSignature;
    // A sort can return the same page in the same order — cycling back to unsorted, or
    // sorting a column the page is already ordered by — so `recordsMoved` stays false. If
    // the host also never surfaced its loading flag, nothing below would settle the load
    // and the skeleton would sit there until the safety timer fired. A host that has been
    // quiet for a beat after the request went out is finished. This overrides `loading`
    // outright rather than only supplementing it: on some hosts (observed on plain refresh)
    // `loading` never flips back to false at all, which previously meant hostFinished could
    // never become true through this branch and the skeleton sat until the 2s hard safety
    // timer forced it down. A host that has gone quiet is done, whatever its flag says.
    const quietSinceRequest =
      this.requestIssuedAt > 0 && Date.now() - this.requestIssuedAt > SETTLE_IDLE_MS;
    const hostFinished =
      quietSinceRequest ||
      (!itemsDs.loading && (this.pendingSkeletonAction === null || this.loadStarted));
    if (recordsMoved || hostFinished) {
      this.settleLoad(itemsDs);
    }
    // Otherwise a load is pending and nothing has moved yet: hold the skeleton and defer
    // the verdict, so a page boundary is never judged against records that have not had a
    // chance to change.

    const orderRules = this.getOrderRules(columnConfigDs);
    // The full data column set is kept for export, which may include a column marked
    // visible=false — hidden from the table but still written to the workbook.
    const allDataColumns = this.buildDataColumns(itemsDs);
    this.allDataColumns = allDataColumns;
    const dataColumns = applyColumnVisibility(allDataColumns, orderRules);
    const merged = this.buildColumns(dataColumns, actionDs);
    const initialColumnOrder = applyColumnOrder(merged, orderRules.order);
    // Read by the stable handlers, which must not close over a per-render array.
    this.currentColumns = merged;

    const rows = this.buildRows(itemsDs, dataColumns);

    const props: DatatableProps = {
      columns: merged,
      rows,
      enableSearch: context.parameters.enableSearch.raw === true,
      enableRefresh: context.parameters.enableRefreshButton.raw === true,
      enableColumnResize: context.parameters.enableColumnResize.raw === true,
      searchValue: this.searchValue,
      // Stable identities: a fresh arrow here would change on every pass and defeat the
      // memoisation in the React component, rebuilding the whole column model each render.
      onSearchChange: this.handleSearchChange,
      onRefresh: this.handleRefresh,
      loading: itemsDs.loading,
      initialLoad: !this.hasLoadedOnce,
      pendingSkeletonAction: this.pendingSkeletonAction,
      paging: this.buildPagingProps(itemsDs),
      pageSizeOptions: PAGE_SIZE_OPTIONS,
      onNextPage: this.handleNextPage,
      onPreviousPage: this.handlePreviousPage,
      onPageSizeChange: this.handlePageSizeChange,
      activeSorts: this.activeSorts,
      onToggleSort: this.handleToggleSort,
      initialColumnOrder,
      onColumnOrderChange: this.handleColumnOrder,
      onActionClick: this.handleActionClick,
      containerHeight: context.mode.allocatedHeight,
      containerWidth: context.mode.allocatedWidth,
      progressBarColor: context.parameters.progressBarColor.raw ?? undefined,
      sectionStyles: this.getSectionStyles(),
      selectionMode: this.selectionMode,
      selectedRecordIds: this.selectedIds,
      onSelectionChange: this.handleSelection,
      enableExport: context.parameters.enableExport.raw === true,
      exporting: this.exportRun !== null,
      onExport: this.handleExport,
    };

    return React.createElement(Datatable, props);
  }

  // --------------------------------------------------------------------------
  // Dataset → UI props helpers
  // --------------------------------------------------------------------------

  private buildDataColumns(dataset: DataSet): TableColumn[] {
    const cols = dataset.columns ?? [];
    return cols
      .filter((c) => !SYSTEM_COLUMN_NAMES.has((c.name ?? "").toLowerCase().replace(/[^a-z0-9]/g, "")))
      .map((c) => ({
        key: c.name,
        label: c.displayName ?? c.name,
        sortable: true,
        searchable: (c.dataType ?? "").startsWith("SingleLine."),
        type: "data",
        dataType: c.dataType ?? "",
        dataSetColumnAlias: (c as unknown as { alias?: string }).alias,
      }));
  }

  /**
   * Signature of a config dataset, used to skip re-parsing it. Config datasets are small,
   * but parsing actionConfig compiles visibleWhen/enabledWhen through `new Function`, which
   * is far too expensive to repeat on every render.
   */
  private static configSignature(dataset: DataSet | undefined): string {
    if (!dataset?.sortedRecordIds) return "";
    return `${dataset.sortedRecordIds.length}:${dataset.sortedRecordIds.join(",")}`;
  }

  /**
   * Dumps what the first action record actually returns for each of its columns, through
   * both getValue and getFormattedValue. This is the ground truth for "the buttons are not
   * styled": it shows whether the fields reached the control and which accessor carries the
   * value, rather than leaving it to be inferred from the rendered result.
   */
  private logActionData(dataset: DataSet): void {
    if (this.context.parameters.enableDiagnostics.raw !== true) return;
    const recordId = dataset.sortedRecordIds?.[0];
    const record = recordId ? dataset.records[recordId] : undefined;
    if (!record) {
      this.logDiagnostic("actionConfig: no records reached the control", {
        columns: (dataset.columns ?? []).map((c) => c.name),
      });
      return;
    }
    const sample: Record<string, { getValue: unknown; getFormattedValue: unknown }> = {};
    for (const col of dataset.columns ?? []) {
      let value: unknown;
      let formatted: unknown;
      try {
        value = record.getValue(col.name);
      } catch {
        value = "<threw>";
      }
      try {
        formatted = record.getFormattedValue?.(col.name);
      } catch {
        formatted = "<threw>";
      }
      sample[col.name] = { getValue: value, getFormattedValue: formatted };
    }
    this.logDiagnostic("actionConfig: first record values", {
      columns: (dataset.columns ?? []).map((c) => c.name),
      firstRecord: sample,
      parsedFirstButton: this.cachedActionGroups[0]?.buttons[0],
    });
  }

  /**
   * Merges action columns into the data columns, reusing the previous array when nothing
   * that affects it has changed. Identity matters here: the React component keys its column
   * model, ordering and cell renderers off this array.
   */
  private buildColumns(dataColumns: TableColumn[], actionDs: DataSet): TableColumn[] {
    const actionKey = datatable.configSignature(actionDs);
    if (actionKey !== this.cachedActionKey) {
      this.cachedActionKey = actionKey;
      this.cachedActionGroups = parseActionConfig(actionDs);
      this.logConfigMapping("actionConfig", actionDs, ACTION_FIELD_ALIASES);
      this.logActionData(actionDs);
    }

    const key = `${dataColumns.map((c) => `${c.key}|${c.label}`).join(",")}::${actionKey}`;
    if (this.cachedColumns && this.cachedColumnsKey === key) return this.cachedColumns;

    const merged = mergeActionColumns(dataColumns, this.cachedActionGroups);
    this.cachedColumnsKey = key;
    this.cachedColumns = merged;
    return merged;
  }

  private getOrderRules(columnConfigDs: DataSet): ColumnConfigRules {
    const key = datatable.configSignature(columnConfigDs);
    if (key !== this.cachedOrderKey) {
      this.cachedOrderKey = key;
      this.cachedOrderRules = parseColumnConfig(columnConfigDs);
      this.logConfigMapping("columnConfig", columnConfigDs, ORDER_FIELD_ALIASES);
      this.logDiagnostic("columnConfig: parsed rules", {
        listed: this.cachedOrderRules.listed,
        visible: this.cachedOrderRules.visibleOrder,
        export: this.cachedOrderRules.exportOrder,
        hasVisibleField: this.cachedOrderRules.hasVisibleField,
      });
    }
    return this.cachedOrderRules;
  }

  /**
   * Reports how a config dataset's columns were mapped onto the canonical fields, and which
   * fields found nothing. A field silently resolving to the wrong column — or to none — is
   * otherwise invisible until the values come out blank at runtime.
   */
  private logConfigMapping(
    label: string,
    dataset: DataSet,
    aliases: Record<string, string[]>,
  ): void {
    if (this.context.parameters.enableDiagnostics.raw !== true) return;
    const index = buildAliasIndex(dataset, aliases);
    const unresolved = Object.keys(aliases).filter((k) => !index[k]);
    const availableColumns = (dataset.columns ?? []).map((c) =>
      c.displayName && c.displayName !== c.name ? `${c.name} (${c.displayName})` : c.name,
    );
    this.logDiagnostic(`${label}: field mapping`, {
      availableColumns,
      resolved: index,
      unresolved,
    });

    // The commonest cause of a config half-working is the maker not adding its fields to the
    // dataset's Fields list in the studio — canvas only forwards fields that are mapped. A
    // field the maker clearly intended (there are rows, but the column never arrived) is
    // called out here so it does not have to be inferred from blank labels or default colours.
    const key = label === "columnConfig" ? "logicalName" : "key";
    // Fields worth warning about when absent, once the config is otherwise in use.
    const expected =
      label === "columnConfig"
        ? ["logicalName", "index", "visible", "exportable"]
        : ["key", "label", "icon", "variant", "color", "size", "tooltip", "actionOrder"];
    const missing = expected.filter((f) => !index[f]);

    if (availableColumns.length === 0 || !index[key]) {
      this.logDiagnostic(`${label}: NOT USABLE`, {
        reason:
          availableColumns.length === 0
            ? `No fields reached the control. Add this config's fields to the dataset's Fields list in the studio.`
            : `${key} did not resolve, so the config cannot be read. Add a ${key} column to this dataset's Fields in the studio.`,
        expected,
        availableColumns,
      });
    } else if (missing.length > 0) {
      this.logDiagnostic(`${label}: fields not mapped`, {
        missing,
        hint: "These fields are not reaching the control. Add them to the dataset's Fields list in the studio if you are setting them.",
        availableColumns,
      });
    }
  }

  /**
   * Projects the dataset into row objects. Every cell costs two host calls, so the result
   * is cached: updateView fires for container resizes and output changes as well as new
   * data, and reprojecting thousands of cells on those passes is what made sorting feel
   * slow long after the fetch itself had finished.
   */
  private buildRows(dataset: DataSet, dataColumns: TableColumn[]): TableRow[] {
    const uidColumn = this.context.parameters.entityUniqueIdentifierLogicalColumnName.raw ?? "";
    const cacheKey = [
      this.rowsRevision,
      uidColumn,
      dataColumns.map((c) => c.key).join(","),
      dataset.sortedRecordIds.join(","),
    ].join("::");
    if (this.cachedRows && this.cachedRowsKey === cacheKey) return this.cachedRows;
    const startedAt = Date.now();

    // Hoisted out of the per-cell loop: this used to be a linear scan per cell, making the
    // projection quadratic in the column count.
    const columnMeta = new Map<string, ComponentFramework.PropertyHelper.DataSetApi.Column>();
    for (const c of dataset.columns ?? []) columnMeta.set(c.name, c);

    const rows = dataset.sortedRecordIds.map((rid) => {
      const record = dataset.records[rid];
      const values: Record<string, string> = {};
      const recordValues: Record<string, unknown> = {};
      for (const dc of dataColumns) {
        const meta = columnMeta.get(dc.key);
        if (meta && record) values[dc.key] = getDisplayValue(record, meta);
        if (record) recordValues[dc.key] = record.getValue(dc.key);
      }
      let uidValue: string | undefined;
      if (uidColumn && record) {
        const formatted = record.getFormattedValue(uidColumn);
        if (formatted) uidValue = formatted;
        else {
          const raw = record.getValue(uidColumn);
          if (typeof raw === "string") uidValue = raw;
          else if (typeof raw === "number" || typeof raw === "boolean") uidValue = String(raw);
        }
      }
      return {
        id: uidValue ?? record?.getRecordId() ?? rid,
        values,
        dataSetRecordId: record?.getRecordId() ?? rid,
        recordValues,
        entityUniqueIdentifierLogicalColumnName: uidColumn || undefined,
        entityUniqueIdentifierValue: uidValue,
      };
    });

    this.cachedRowsKey = cacheKey;
    this.cachedRows = rows;
    // Skipped during an export: this reprojects once per page walked, and the projected
    // rows are not what the export writes anyway (that reads the dataset directly).
    if (!this.exportRun) {
      this.logDiagnostic("projected rows", {
        rows: rows.length,
        columns: dataColumns.length,
        cellReads: rows.length * dataColumns.length * 2,
        durationMs: Date.now() - startedAt,
      });
    }
    return rows;
  }

  // --------------------------------------------------------------------------
  // Paging
  // --------------------------------------------------------------------------

  /**
   * Marks a load as in flight and forces a render so the skeleton paints immediately.
   * Without the explicit notify the host does not re-enter updateView until the records
   * have already arrived, and the pending action is cleared in that same pass — so the
   * transition would never be drawn.
   */
  private beginSkeletonAction(action: SkeletonAction): void {
    this.pendingSkeletonAction = action;
    if (this.skeletonTimer != null) window.clearTimeout(this.skeletonTimer);
    // Last resort. If the host neither moves the records nor clears its loading flag —
    // what happens when a next-page request lands on the end of the data — nothing else
    // would ever take the skeleton down.
    this.skeletonTimer = window.setTimeout(() => {
      this.skeletonTimer = null;
      if (this.pendingSkeletonAction === null) return;
      this.settleLoad(this.context.parameters.items);
      this.notifyOutputChanged();
    }, SKELETON_SAFETY_MS);
    this.notifyOutputChanged();
  }

  /**
   * Ends the in-flight load: drops the skeleton, cancels the safety timer, and lets the
   * paging boundary judge whatever came back.
   */
  private settleLoad(dataset: DataSet): void {
    if (this.skeletonTimer != null) {
      window.clearTimeout(this.skeletonTimer);
      this.skeletonTimer = null;
    }
    const completedAction = this.pendingSkeletonAction;
    this.pendingSkeletonAction = null;
    this.loadStarted = false;
    // New data has landed: values may differ even where the record ids do not.
    this.rowsRevision += 1;

    // Only actual records end the first-load skeleton. A completed loading cycle is not
    // enough: canvas reports loading true then false with an empty set before it delivers
    // anything, and trusting that flashed "No records" over a load still in progress. An
    // genuinely empty binding is resolved by the grace timer instead.
    if (dataset.sortedRecordIds.length > 0) {
      this.markFirstLoadComplete();
    }

    // Skipped during an export: it fires once per page, and the export's own progress/
    // complete logs already cover what this would say.
    if (!this.exportRun) {
      this.logDiagnostic(`settled: ${completedAction ?? "initial"}`, {
        apiCallCount: this.datasetRequestCount,
        // Wall time from issuing the request to the skeleton coming down. Compare against
        // the network timing: a large gap is client-side work, not the fetch.
        elapsedMs: this.requestIssuedAt ? Date.now() - this.requestIssuedAt : null,
        page: this.currentPage,
        recordsReturned: dataset.sortedRecordIds.length,
        pageSize: dataset.paging?.pageSize,
        hostHasNextPage: dataset.paging?.hasNextPage,
        totalResultCount: dataset.paging?.totalResultCount,
      });
    }

    for (const rid of dataset.sortedRecordIds) {
      const record = dataset.records[rid];
      this.loadedRecordIds.add(record?.getRecordId() || rid);
    }

    if (this.exportRun) {
      // An export drives its own page walk. The interactive boundary logic is skipped while
      // it runs: its reachedEnd latch and empty-page recovery (a stray loadPreviousPage) are
      // meant for single-step paging and would fight the walk, cutting it short.
      this.advanceExport(dataset);
    } else {
      this.evaluatePagingBoundary(dataset, completedAction);
    }
  }

  /**
   * Parses tableStyles only when the raw text changes, so the section objects keep a
   * stable identity across renders instead of remounting styled nodes every pass.
   */
  private getSectionStyles(): SectionStyles {
    const raw = this.context.parameters.tableStyles.raw ?? null;
    if (raw !== this.tableStylesRaw) {
      this.tableStylesRaw = raw;
      this.tableStylesParsed = parseTableStyles(raw);
    }
    return this.tableStylesParsed;
  }

  // --------------------------------------------------------------------------
  // Excel export
  // --------------------------------------------------------------------------

  /**
   * Columns the workbook should carry, in the order columnConfig defines them. With no
   * columnConfig rows the visible data columns are used instead, so export works before
   * any configuration exists. Action columns never export — they hold buttons, not data.
   */
  private resolveExportColumns(): XlsxColumn[] {
    // Draw from the unfiltered set: exportOrder may name a column that is hidden from the
    // table (visible=false, exportable=true), which would not be in the rendered columns.
    const dataColumns = this.allDataColumns;
    const byKey = new Map(dataColumns.map((c) => [c.key, c]));
    const configured = this.cachedOrderRules.exportOrder;

    if (configured.length > 0) {
      const picked: XlsxColumn[] = [];
      for (const key of configured) {
        const col = byKey.get(key);
        if (col) picked.push({ key: col.key, label: col.label });
      }
      if (picked.length > 0) return picked;
    }
    return dataColumns.map((c) => ({ key: c.key, label: c.label }));
  }

  private startExport(): void {
    const ds = this.context.parameters.items;
    if (this.exportRun || ds.loading) return;

    const columns = this.resolveExportColumns();
    if (columns.length === 0) return;

    this.exportRun = {
      columns,
      rows: [],
      seen: new Set<string>(),
      pagesVisited: 0,
      startPage: this.currentPage,
      startedAt: Date.now(),
      emptyStreak: 0,
      retryPending: false,
      // Page 1 is what the reset+refresh below is requesting; its settle is the first thing
      // advanceExport will evaluate.
      lastRequestedPage: 1,
    };

    this.logDiagnostic("export: started", {
      columns: columns.map((c) => c.key),
      fromPage: this.currentPage,
    });

    // Walk from the top so the workbook holds the whole set in query order.
    this.beginSkeletonAction("refresh");
    this.currentPage = 1;
    this.loadedRecordIds.clear();
    ds.paging?.reset();
    this.countRequest("request: export → reset + refresh", {}, true);
    ds.refresh();
  }

  /**
   * Schedules one export page request after a pause, for both a normal advance and a retry.
   * Routing every request through here keeps the walk from firing back-to-back with no gap,
   * which is what tripped the host throttle. `retryPending` is held for the whole delay so
   * the settle machinery (skeleton safety timer, quiet-host check) cannot re-enter
   * `advanceExport` for the same page while the pause is running.
   */
  private scheduleExportPage(
    dataset: DataSet,
    pageNumber: number,
    delayMs: number,
    logLabel: string,
    logDetail: Record<string, unknown>,
  ): void {
    const run = this.exportRun;
    if (!run) return;
    run.retryPending = true;
    if (this.exportPageTimer != null) window.clearTimeout(this.exportPageTimer);
    this.exportPageTimer = window.setTimeout(() => {
      this.exportPageTimer = null;
      // The export may have finished, been cancelled, or moved on while this was pending;
      // only act if it is still the same run waiting on this exact request.
      if (this.exportRun !== run) return;
      run.retryPending = false;
      this.beginSkeletonAction("next");
      this.pendingPageTarget = this.currentPage + 1;
      this.countRequest(logLabel, logDetail, true);
      // Previous approach, kept for comparison/rollback — see the note above canGoNext:
      // dataset.paging?.loadNextPage(true);
      dataset.paging?.loadExactPage(pageNumber);
    }, delayMs);
  }

  /**
   * Drains the page currently in the dataset into the run, then either asks for the next
   * page or finishes. Called once per settled load while an export is active.
   */
  private advanceExport(dataset: DataSet): void {
    const run = this.exportRun;
    // A retry is already scheduled and waiting on its own delayed request; nothing has
    // changed on the dataset yet, so there is nothing new to drain.
    if (!run || run.retryPending) return;

    let added = 0;
    for (const rid of dataset.sortedRecordIds) {
      const record = dataset.records[rid];
      if (!record) continue;
      const recordId = record.getRecordId() || rid;
      if (run.seen.has(recordId)) continue;
      run.seen.add(recordId);
      run.rows.push(
        run.columns.map((col) => {
          const raw = record.getValue(col.key);
          // Numbers stay numeric so Excel can sum them; everything else becomes the
          // formatted text the user sees in the table.
          if (typeof raw === "number") return raw;
          const meta = (dataset.columns ?? []).find((c) => c.name === col.key);
          return meta ? getDisplayValue(record, meta) : "";
        }),
      );
      added++;
    }
    run.pagesVisited++;
    // A real page arrived — any run of suspicious empty pages is over.
    if (added > 0) run.emptyStreak = 0;

    // The walk runs until the data genuinely ends — no page or row cap. A short page does
    // NOT end it (see below); the only things that legitimately do are a page that adds no
    // NEW record, after retries rule out a transient hiccup, or, on Elastic sources only, an
    // explicit hasNextPage=false.
    const recordsOnPage = dataset.sortedRecordIds.length;
    const pageSize = dataset.paging?.pageSize ?? 0;
    const shortPage = pageSize > 0 && recordsOnPage < pageSize;
    // Trusted immediately, whatever added says: the host is stating outright that the query
    // is done.
    const elasticSaysDone = this.isElasticSource() && dataset.paging?.hasNextPage === false;

    if (run.pagesVisited % EXPORT_PROGRESS_EVERY_PAGES === 0) {
      this.logDiagnostic("export: progress", { page: run.pagesVisited, rows: run.rows.length });
    }

    // A page that adds nothing is ambiguous — it can mean the data is exhausted, or it can
    // mean a host throttle (observed after ~30k records of rapid requests) returning a stale,
    // already-seen page while still claiming more exists. It is retried, with a longer pause
    // than the normal pacing, before being trusted as the real end: a genuine end keeps
    // returning nothing new across the retries, a throttle recovers once it clears.
    if (added === 0 && !elasticSaysDone && run.emptyStreak < EXPORT_EMPTY_RETRY_LIMIT) {
      run.emptyStreak++;
      this.logDiagnostic("export: no new records, retrying", {
        page: run.pagesVisited,
        recordsOnPage,
        attempt: run.emptyStreak,
        limit: EXPORT_EMPTY_RETRY_LIMIT,
      });
      // Re-fire the SAME page (lastRequestedPage is unchanged): the earlier attempt at this
      // page is what came back with nothing new, so this asks for it again after a pause.
      this.scheduleExportPage(
        dataset,
        run.lastRequestedPage,
        EXPORT_EMPTY_RETRY_DELAY_MS,
        "request: export retry → loadExactPage",
        { page: run.lastRequestedPage, attempt: run.emptyStreak },
      );
      return;
    }

    const stopReason = elasticSaysDone
      ? "elastic hasNextPage=false"
      : added === 0
        ? `no-new-records after ${EXPORT_EMPTY_RETRY_LIMIT} retries (host repeated a page or getRecordId is not unique)`
        : null;
    const exhausted = stopReason != null;

    if (!exhausted && dataset.paging) {
      // This page succeeded (or is the very first request): move on to the one after it.
      // lastRequestedPage advances here, so it always names whichever page's settle is next
      // to be evaluated, and the paced request below asks for exactly that page.
      const targetPage = run.lastRequestedPage + 1;
      run.lastRequestedPage = targetPage;
      this.scheduleExportPage(
        dataset,
        targetPage,
        EXPORT_PAGE_PACING_MS,
        "request: export next page → loadExactPage",
        { page: targetPage },
      );
      return;
    }

    this.finishExport(dataset, {
      reason: stopReason ?? "unknown",
      recordsOnPage,
      pageSize,
      shortPage,
      hostHasNextPage: dataset.paging?.hasNextPage,
      emptyRetries: run.emptyStreak,
    });
  }

  private finishExport(dataset: DataSet, stop: Record<string, unknown>): void {
    const run = this.exportRun;
    if (!run) return;
    this.exportRun = null;

    const name = (this.context.parameters.exportFileName.raw ?? "").trim() || "export";
    const fileName = name.toLowerCase().endsWith(".xlsx") ? name : `${name}.xlsx`;

    try {
      downloadBlob(buildXlsx(run.columns, run.rows, name), fileName);
      this.logDiagnostic("export: complete", {
        rows: run.rows.length,
        columns: run.columns.length,
        pages: run.pagesVisited,
        requests: this.datasetRequestCount,
        elapsedMs: Date.now() - run.startedAt,
        stoppedBecause: stop,
      });
    } catch (err) {
      this.logDiagnostic("export: failed", { error: String(err) });
    }

    // The walk left the table on the last page. Always return to the first page rather
    // than stranding the user wherever the export happened to stop.
    this.beginSkeletonAction("refresh");
    this.currentPage = 1;
    this.reachedEnd = false;
    this.loadedRecordIds.clear();
    dataset.paging?.reset();
    this.countRequest("request: export finished → reset + refresh", {}, true);
    dataset.refresh();
  }

  // --------------------------------------------------------------------------
  // Selection
  // --------------------------------------------------------------------------

  private get selectionMode(): SelectionMode {
    const raw = this.context.parameters.selectionMode.raw;
    return raw === "Single" || raw === "Multiple" ? raw : "None";
  }

  /**
   * Applies a selection change from the table. `Single` collapses to the last id touched;
   * `None` is inert.
   *
   * The selection is published purely through `setSelectedRecordIds`. A dataset-bound code
   * component already exposes `Selected` and `SelectedItems` in Power Fx, populated by that
   * call, so the control neither needs nor may declare properties of those names — doing so
   * collides with the platform's own and makes every component update fail in the designer.
   */
  private handleSelectionChange(recordIds: string[]): void {
    const mode = this.selectionMode;
    if (mode === "None") return;

    const next = mode === "Single" ? recordIds.slice(-1) : recordIds;
    const unchanged =
      next.length === this.selectedIds.length && next.every((id, i) => this.selectedIds[i] === id);
    if (unchanged) return;

    this.selectedIds = next;

    try {
      this.context.parameters.items.setSelectedRecordIds(next);
    } catch (err) {
      this.logDiagnostic("selection: setSelectedRecordIds failed", { error: String(err) });
    }

    this.logDiagnostic("selection changed", { mode, count: next.length });
    this.notifyOutputChanged();
    this.raiseEvent("onSelectionChange");
  }

  private markFirstLoadComplete(): void {
    this.hasLoadedOnce = true;
    if (this.firstLoadGraceTimer != null) {
      window.clearTimeout(this.firstLoadGraceTimer);
      this.firstLoadGraceTimer = null;
    }
  }

  /**
   * Counts a request handed to the host. Every dataset call goes through here so
   * `datasetRequestCount` is a true count of round trips, reported in the few summary logs
   * that use it. `silent` skips the individual print for a mechanical reset+refresh: it
   * carries no information beyond "a reset happened", and printing one per action (plus one
   * per export page) was most of the console noise on a large export.
   */
  private countRequest(event: string, detail: Record<string, unknown> = {}, silent = false): void {
    this.datasetRequestCount += 1;
    this.requestIssuedAt = Date.now();
    if (silent) return;
    this.logDiagnostic(event, { apiCallCount: this.datasetRequestCount, ...detail });
  }

  private logDiagnostic(event: string, detail: Record<string, unknown>): void {
    if (this.context.parameters.enableDiagnostics.raw !== true) return;
    console.info(`[datatable] ${event}`, detail);
  }

  private isElasticSource(): boolean {
    return this.context.parameters.dataSourceType.raw === "Elastic";
  }

  /**
   * `loadExactPage` experiment: every paging call site in this file now requests an
   * absolute page number via `dataset.paging.loadExactPage(n)` instead of asking the host
   * to advance its own internal cursor via `loadNextPage`/`loadPreviousPage(true)`. Prompted
   * by Microsoft's own reference control (powercat-code-components/DetailsList), which uses
   * loadExactPage exclusively and never calls loadNextPage/loadPreviousPage at all — a rapid,
   * unpaused burst of loadNextPage calls (exactly what the export walk does) is a plausible
   * way for a host's internal "current page" cursor to lose track under load, which would
   * show up as sporadic empty pages at inconsistent points, matching what was observed here.
   * loadExactPage doesn't depend on any such cursor, so it should not be susceptible to that
   * particular failure mode, whatever else may or may not be causing it.
   *
   * The previous loadNextPage/loadPreviousPage calls are left in place, commented out
   * immediately next to their loadExactPage replacement, so this can be compared or rolled
   * back without reconstructing it. The last-page detection logic itself (short pages don't
   * end an export, hasNextPage is only trusted on Elastic, empty pages get retried) is
   * unchanged — only which API call requests the page has changed.
   */

  /**
   * Decides whether a further page can exist. `hasNextPage` is only meaningful on
   * Elastic sources — canvas leaves it true past the end of the data — so elsewhere
   * the decision rests on the page being full and on not having already run off the
   * end during an earlier attempt.
   */
  private canGoNext(dataset: DataSet): boolean {
    if (this.reachedEnd) return false;
    const pageSize = dataset.paging?.pageSize ?? 0;
    if (pageSize <= 0) return false;
    // A short page is the last page: the source had fewer records left than asked for.
    if (dataset.sortedRecordIds.length < pageSize) return false;
    return this.isElasticSource() ? dataset.paging.hasNextPage : true;
  }

  private canGoPrevious(dataset: DataSet): boolean {
    return this.currentPage > 1 || dataset.paging?.hasPreviousPage === true;
  }

  /**
   * Runs when a load settles. A next-page request that the host ignored comes back
   * either empty or holding the exact records already on screen; either way there is
   * nothing further to page through, so Next is latched off.
   *
   * The cursor moves only once the records actually change, so a host that settles
   * before the new page arrives cannot leave the page number ahead of the data.
   */
  private evaluatePagingBoundary(dataset: DataSet, completedAction: SkeletonAction): void {
    const ids = dataset.sortedRecordIds;
    const signature = ids.join("|");
    const target = this.pendingPageTarget;

    // Anything that re-runs the query opens paging back up.
    if (completedAction === "search" || completedAction === "refresh" || completedAction === "pageSize") {
      this.currentPage = 1;
      this.pendingPageTarget = null;
      this.reachedEnd = false;
      this.recoveringPage = false;
      this.pageSignature = signature;
      return;
    }

    const advanced = ids.length > 0 && signature !== this.pageSignature;

    if (completedAction === "next") {
      if (!advanced) {
        this.reachedEnd = true;
        if (ids.length === 0 && !this.recoveringPage && dataset.paging?.hasPreviousPage) {
          // Nothing came back at all — step back so the last good page is on screen
          // again instead of an empty table.
          this.recoveringPage = true;
          this.pendingSkeletonAction = "previous";
          this.pendingPageTarget = null;
          this.countRequest("request: recover empty page → loadExactPage", {
            page: this.currentPage,
          });
          // Previous approach, kept for comparison/rollback:
          // dataset.paging.loadPreviousPage(true);
          // currentPage was never advanced for the failed request, so it still names the
          // last known-good page — reload that one rather than stepping further back.
          dataset.paging.loadExactPage(this.currentPage);
        }
        // Keep the recorded signature: an empty or repeated page is not the new state.
        return;
      }
      this.currentPage = target ?? this.currentPage + 1;
      this.pendingPageTarget = null;
      this.recoveringPage = false;
    } else if (completedAction === "previous") {
      if (advanced) this.currentPage = target ?? Math.max(1, this.currentPage - 1);
      this.pendingPageTarget = null;
      // Stepping back by choice means there is a page ahead again; stepping back to
      // recover from an empty page does not.
      if (this.recoveringPage) this.recoveringPage = false;
      else this.reachedEnd = false;
    } else if (advanced) {
      // Records settled outside a paging action. This also covers a page that landed
      // after the boundary was judged, so a premature verdict corrects itself.
      if (target != null) {
        this.currentPage = target;
        this.pendingPageTarget = null;
      }
      this.reachedEnd = false;
    }

    this.pageSignature = signature;
  }

  private buildPagingProps(dataset: DataSet): DatatableProps["paging"] {
    const totalCount = dataset.paging.totalResultCount;

    // Only Elastic tables return a usable totalResultCount; Standard and Other
    // report -1 or a capped value, so the total and page count stay hidden there.
    const totalCountKnown = this.isElasticSource() && totalCount >= 0;

    return {
      pageNumber: this.currentPage,
      pageSize: dataset.paging.pageSize,
      totalCount,
      totalCountKnown,
      // Current page's record count — what the footer calls "Showing".
      loadedCount: dataset.sortedRecordIds.length,
      // Unique records pulled into memory for the whole current query so far — what the
      // footer calls "Loaded". During an export this climbs page by page as a live progress
      // indicator; on plain browsing it is close to loadedCount, since loadNextPage(true)
      // keeps only the current page in the dataset.
      loadedInMemoryCount: this.loadedRecordIds.size,
      hasNext: this.canGoNext(dataset),
      hasPrevious: this.canGoPrevious(dataset),
    };
  }

  private ensureDefaultPageSize(dataset: DataSet): void {
    if (this.defaultPageSizeApplied) return;
    if (!dataset.paging) return;
    if (!dataset.paging.pageSize || dataset.paging.pageSize !== DEFAULT_PAGE_SIZE) {
      dataset.paging.setPageSize(DEFAULT_PAGE_SIZE);
    }
    this.defaultPageSizeApplied = true;
  }

  private setPageSize(size: number): void {
    const ds = this.context.parameters.items;
    if (!ds.paging) return;
    this.beginSkeletonAction("pageSize");
    ds.paging.setPageSize(size);
    // A new page size invalidates the current cursor — go back to page 1.
    this.currentPage = 1;
    this.loadedRecordIds.clear();
    ds.paging.reset();
    // reset() + refresh() is a single round trip: reset only restages the query.
    this.countRequest("request: pageSize → reset + refresh", { pageSize: size }, true);
    ds.refresh();
  }

  private nextPage(): void {
    const ds = this.context.parameters.items;
    if (!ds.paging || ds.loading || !this.canGoNext(ds)) return;
    this.beginSkeletonAction("next");
    // The cursor advances in evaluatePagingBoundary, once the records confirm it.
    this.pendingPageTarget = this.currentPage + 1;
    this.countRequest("request: next → loadExactPage", {
      fromPage: this.currentPage,
      toPage: this.pendingPageTarget,
      pageSize: ds.paging.pageSize,
      recordsOnScreen: ds.sortedRecordIds.length,
    });
    // Previous approach, kept for comparison/rollback — see the note above canGoNext:
    // ds.paging.loadNextPage(true);
    ds.paging.loadExactPage(this.pendingPageTarget);
  }

  private previousPage(): void {
    const ds = this.context.parameters.items;
    if (!ds.paging || ds.loading || !this.canGoPrevious(ds)) return;
    this.beginSkeletonAction("previous");
    this.pendingPageTarget = Math.max(1, this.currentPage - 1);
    this.countRequest("request: previous → loadExactPage", {
      fromPage: this.currentPage,
      toPage: this.pendingPageTarget,
      pageSize: ds.paging.pageSize,
    });
    // Previous approach, kept for comparison/rollback:
    // ds.paging.loadPreviousPage(true);
    ds.paging.loadExactPage(this.pendingPageTarget);
  }

  private refresh(): void {
    const ds = this.context.parameters.items;
    this.beginSkeletonAction("refresh");
    this.currentPage = 1;
    this.loadedRecordIds.clear();
    ds.paging?.reset();
    this.countRequest("request: refresh → reset + refresh", {}, true);
    ds.refresh();
  }

  // --------------------------------------------------------------------------
  // Search — server-driven via FilterExpression on SingleLine.* columns.
  // --------------------------------------------------------------------------

  private captureBaseFilter(dataset: DataSet): void {
    if (this.baseFilterCaptured) return;
    const filtering = (dataset as unknown as { filtering?: { getFilter: () => FilterExpression | null } }).filtering;
    if (!filtering) {
      this.baseFilterCaptured = true;
      return;
    }
    try {
      this.baseFilter = filtering.getFilter() ?? null;
    } catch {
      this.baseFilter = null;
    }
    this.baseFilterCaptured = true;
  }

  private applySearch(value: string): void {
    const ds = this.context.parameters.items;
    const trimmed = value.trim();
    this.searchValue = trimmed;
    this.beginSkeletonAction("search");
    this.currentPage = 1;
    this.loadedRecordIds.clear();

    const filtering = (ds as unknown as {
      filtering?: { setFilter: (f: FilterExpression | null) => void; clearFilter: () => void };
    }).filtering;
    if (!filtering) {
      this.countRequest("request: search → refresh (no filtering API)", { term: trimmed });
      ds.refresh();
      return;
    }

    if (!trimmed) {
      if (this.baseFilter) filtering.setFilter(this.baseFilter);
      else filtering.clearFilter();
      if (ds.paging) (ds.paging as unknown as { reset?: () => void }).reset?.();
      this.countRequest("request: search cleared → refresh");
      ds.refresh();
      return;
    }

    const searchableColumns = (ds.columns ?? []).filter((c) => (c.dataType ?? "").startsWith("SingleLine."));
    const conditions: FilterExpression["conditions"] = searchableColumns.map((c) => ({
      attributeName: c.name,
      conditionOperator: 8, // Like
      value: `%${trimmed}%`,
    }));

    const searchFilter: FilterExpression = {
      conditions,
      filterOperator: 1, // Or
      filters: [],
    };

    const combined: FilterExpression = this.baseFilter
      ? {
          conditions: [],
          filterOperator: 0, // And
          filters: [this.baseFilter, searchFilter],
        }
      : searchFilter;

    filtering.setFilter(combined);
    if (ds.paging) (ds.paging as unknown as { reset?: () => void }).reset?.();
    this.countRequest("request: search → refresh", {
      term: trimmed,
      columnsSearched: searchableColumns.length,
    });
    ds.refresh();
  }

  // --------------------------------------------------------------------------
  // Sorting — server-driven via dataset.sorting; alias-tolerant.
  // --------------------------------------------------------------------------

  /**
   * Seeds the initial sort. With SortByDefaultColumnLogicalName set, the table loads sorted
   * by that column in SortByDefaultColumnDirection. With it empty nothing is imposed: the
   * records keep whatever order the source returned them in, including a Dataverse view's
   * own default sort. Either way the user toggling a header takes over from then on.
   */
  private applyDefaultSort(dataset: DataSet): void {
    if (this.userHasAppliedSort || this.defaultSortApplied) return;
    const sorting = dataset.sorting;
    if (!Array.isArray(sorting)) return;

    const requested = (this.context.parameters.SortByDefaultColumnLogicalName.raw ?? "").trim();

    // No default column: leave the host's ordering untouched. Clearing it here would cost
    // an extra round trip on every load to arrive at an order the source already gave us.
    if (!requested) {
      this.defaultSortApplied = true;
      return;
    }

    // Column metadata arrives with the first load; resolving before it exists would
    // discard a valid name.
    const cols = dataset.columns ?? [];
    if (cols.length === 0) return;

    const match = cols.find(
      (c) => c.name === requested || (c as unknown as { alias?: string }).alias === requested,
    );
    // Applied once either way: an unknown name is left alone rather than sent to the
    // server as an invalid sort, and retrying every pass would loop.
    this.defaultSortApplied = true;
    if (!match) return;

    const sortName = (match as unknown as { alias?: string }).alias ?? match.name;
    const descending = this.context.parameters.SortByDefaultColumnDirection.raw === "DESC";
    // The header indicator picks this up via syncActiveSortsFromDataset on this same pass.
    sorting.splice(0, sorting.length, { name: sortName, sortDirection: descending ? 1 : 0 });
    this.countRequest("request: default sort → refresh", {
      column: sortName,
      direction: descending ? "DESC" : "ASC",
    });
    dataset.refresh();
  }

  private syncActiveSortsFromDataset(dataset: DataSet): void {
    const sorting = dataset.sorting ?? [];
    const cols = dataset.columns ?? [];
    this.activeSorts = sorting
      .map((s): ActiveSort | null => {
        const match = cols.find(
          (c) =>
            c.name === s.name ||
            (c as unknown as { alias?: string }).alias === s.name,
        );
        if (!match) return null;
        return { key: match.name, direction: s.sortDirection === 1 ? "desc" : "asc" };
      })
      .filter((x): x is ActiveSort => x !== null);
  }

  private toggleSort(columnKey: string, columns: TableColumn[]): void {
    const ds = this.context.parameters.items;
    const col = columns.find((c) => c.key === columnKey);
    if (!col || col.type !== "data" || !col.sortable) return;

    const sorting = ds.sorting ?? [];
    const sortName = col.dataSetColumnAlias ?? col.key;

    const idx = sorting.findIndex((s) => s.name === sortName || s.name === col.key);
    if (idx < 0) {
      sorting.push({ name: sortName, sortDirection: 0 });
    } else {
      const cur = sorting[idx];
      if (cur.sortDirection === 0) cur.sortDirection = 1;
      else sorting.splice(idx, 1);
    }
    this.userHasAppliedSort = sorting.length > 0;

    this.beginSkeletonAction("refresh");
    this.currentPage = 1;
    this.loadedRecordIds.clear();
    if (ds.paging) (ds.paging as unknown as { reset?: () => void }).reset?.();
    this.countRequest(
      "request: sort → reset + refresh",
      { sorts: sorting.map((s) => `${s.name} ${s.sortDirection === 1 ? "desc" : "asc"}`) },
      true,
    );
    ds.refresh();
  }

  // --------------------------------------------------------------------------
  // Action click + column reorder outputs
  // --------------------------------------------------------------------------

  private handleActionButtonClick(payload: RowActionPayload): void {
    this.selectedRecordId = payload.entityUniqueIdentifierValue ?? payload.dataSetRecordId;
    this.clickedActionKey = payload.actionKey;
    this.clickedActionLabel = payload.actionLabel ?? "";
    this.clickedActionPayload = JSON.stringify(payload);
    this.notifyOutputChanged();
    this.raiseEvent("onRowAction");
  }

  private handleColumnOrderChange(payload: ColumnOrderChangePayload, columns: TableColumn[]): void {
    const moved = columns.find((c) => c.key === payload.movedColumnKey);
    const movedLogical = moved
      ? moved.type === "action"
        ? moved.actionGroupId ?? moved.key
        : moved.key
      : payload.movedColumnKey;
    this.movedColumnLogicalName = movedLogical;
    this.movedColumnIndex = payload.movedColumnIndex;
    this.notifyOutputChanged();
    this.raiseEvent("onColumnOrderChange");
  }

  private raiseEvent(eventName: string): void {
    const events = (this.context as unknown as { events?: Record<string, (() => void) | undefined> }).events;
    const fn = events?.[eventName];
    if (typeof fn === "function") {
      try {
        fn();
      } catch {
        // Swallow — host event handlers are out of our control.
      }
    }
  }

  public getOutputs(): IOutputs {
    return {
      SelectedRecordId: this.selectedRecordId,
      ClickedActionKey: this.clickedActionKey,
      ClickedActionLabel: this.clickedActionLabel,
      ClickedActionPayload: this.clickedActionPayload,
      MovedColumnLogicalName: this.movedColumnLogicalName,
      MovedColumnIndex: this.movedColumnIndex,
    };
  }

  public destroy(): void {
    if (this.skeletonTimer != null) {
      window.clearTimeout(this.skeletonTimer);
      this.skeletonTimer = null;
    }
    if (this.firstLoadGraceTimer != null) {
      window.clearTimeout(this.firstLoadGraceTimer);
      this.firstLoadGraceTimer = null;
    }
    if (this.exportPageTimer != null) {
      window.clearTimeout(this.exportPageTimer);
      this.exportPageTimer = null;
    }
  }
}

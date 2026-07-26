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
import {
  ORDER_FIELD_ALIASES,
  normalizeFieldName,
  logicalMatchesIdentifiers,
  columnMatchesLogical,
  buildAliasIndex,
  readField,
  readFieldAsString,
  readFieldAsNumber,
  readFieldAsBoolean,
  parseColumnConfig,
  type ColumnConfigRules,
} from "./columnConfig";
import { getDisplayValue, getDisplayValueByFieldName, odataLookupKey } from "./cellValue";
import { compileRule } from "./expressions";
import { searchCondition, translateCondition } from "./filterOperators";
import { nextSorting } from "./sorting";

type DataSet = ComponentFramework.PropertyTypes.DataSet;
type EntityRecord = ComponentFramework.PropertyHelper.DataSetApi.EntityRecord;
type FilterExpression = ComponentFramework.PropertyHelper.DataSetApi.FilterExpression;

// visibleWhen/enabledWhen expressions that fail, reported once per distinct expression so a
// broken rule is visible without flooding the console once per row.
const warnedRules = new Set<string>();
function warnRule(message: string, expression: string): void {
  if (warnedRules.has(expression)) return;
  warnedRules.add(expression);
  console.warn(
    `[datatable] The rule "${expression}" could not be evaluated: ${message}. ` +
      "It is treated as false, so the button stays hidden or disabled. " +
      "Use the column's logical name, and either Power Fx (=, <>, And, Or, Not) or " +
      "JavaScript (===, !==, &&, ||, !) — both are accepted.",
  );
}

/**
 * Turns a cell's display text into the primitive a rule expression expects, used only when
 * the host gave no raw value. An empty cell becomes null rather than "" so
 * `field = Blank()`-style checks and `!field` both behave.
 */
function coerceForRule(display: string, dataType: string): unknown {
  if (display === "") return null;
  if (dataType === "TwoOptions") {
    return /^(true|yes|y|1)$/i.test(display.trim());
  }
  const numeric =
    dataType.startsWith("Whole") ||
    dataType.startsWith("Decimal") ||
    dataType.startsWith("Currency") ||
    dataType.startsWith("FP") ||
    dataType.startsWith("Float") ||
    dataType === "OptionSet";
  if (numeric) {
    // Strip the grouping and currency symbols the formatted value carries.
    const cleaned = display.replace(/[^0-9.\-+eE]/g, "");
    const n = Number(cleaned);
    if (Number.isFinite(n)) return n;
  }
  return display;
}

// Cell padding per density preset. Only the vertical half changes — horizontal padding is
// what keeps columns legible, so it stays constant across presets.
// Cell padding per density preset, plus the shared chrome height. Header and footer are the
// table's two frames and are given the SAME height so the grid reads as a balanced block —
// padding alone left the header visibly shorter, because the footer's controls set its
// height while the header only had its text.
const DENSITY_PADDING: Record<string, { header: string; body: string; chrome: number }> = {
  Compact: { header: "0 16px", body: "4px 16px", chrome: 38 },
  Default: { header: "0 16px", body: "11px 16px", chrome: 46 },
  Comfortable: { header: "0 16px", body: "16px 16px", chrome: 54 },
  Spacious: { header: "0 16px", body: "22px 16px", chrome: 62 },
};

// Longest an action button stays disabled with its spinner when nothing else releases it.
// PCF cannot observe an event handler finishing, so this is the backstop that guarantees a
// button never stays stuck — generous enough for a Patch round trip, short enough to recover.
const ACTION_BUSY_TIMEOUT_MS = 8000;

const FONT_WEIGHTS: Record<string, number> = {
  Normal: 400,
  Medium: 500,
  SemiBold: 600,
  Bold: 700,
};

// Canvas streams one page at a time — the control never asks for the whole set.
const PAGE_SIZE_OPTIONS = [50, 100, 500, 1000, 2000];
const DEFAULT_PAGE_SIZE = 500;

// Ceiling on how long the skeleton may stay up when the host reports nothing back. Firing
// early is cheap — the records are already on screen and a later arrival re-renders — so
// this is kept close to a realistic fetch rather than to a worst case.
const SKELETON_SAFETY_MS = 2000;

// Shortest time the skeleton stays up once raised. Below roughly this, a state change reads
// as a flicker rather than as feedback — and a cached page can settle in a single frame.
const MIN_SKELETON_MS = 320;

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
const EXPORT_PAGE_PACING_MS = 2500;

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

// Lookup/cell display helpers live in ./cellValue (imported above) so they can be
// unit-tested — index.ts may export only the control class.

// Field-by-alias helpers and the columnConfig parser live in ./columnConfig (imported above)
// so they can be unit-tested in isolation — index.ts, the control entry, may export only the
// control class, which forbids the extra exports those tests need.

// ============================================================================
// Expression evaluator — used for visibleWhen / enabledWhen on action buttons.
// Maker-controlled expressions, evaluated with row values bound as `row`.
// ============================================================================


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
      // A rule that throws is reported once rather than silently hiding or disabling every
      // button, which is otherwise indistinguishable from the condition being false.
      visibleWhen: compileRule(probeString(record, cand.visibleWhen), warnRule),
      enabledWhen: compileRule(probeString(record, cand.enabledWhen), warnRule),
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
  originalPageSize: number;
}


// ColumnConfigRules and parseColumnConfig now live in ./columnConfig (imported above).

/**
 * columnConfig is the sole source of data columns (DetailsList-style). Only its `visible`
 * logical names render as data columns — each matched against every identifier a column carries
 * (logical name, source name, Canvas alias) — and every other field the items dataset exposes
 * is hidden. The items dataset supplies the values, never the column set.
 *
 * With no columnConfig rows, no data column renders at all — the table is blank (only action
 * columns, which come from actionConfig, still pass). There is deliberately no "fall back to
 * the items fields" valve: a blank columnConfig means a blank table, and a listed name that
 * resolves nothing simply renders no column, surfacing the misconfiguration.
 */
function applyColumnVisibility(columns: TableColumn[], rules: ColumnConfigRules): TableColumn[] {
  return columns.filter(
    (c) => c.type !== "data" || rules.visibleOrder.some((logical) => columnMatchesLogical(c, logical)),
  );
}

function applyColumnOrder(columns: TableColumn[], rules: Map<string, number>): string[] {
  if (rules.size === 0) return columns.map((c) => c.key);

  const keyForLogical = (logical: string): string | undefined => {
    for (const c of columns) {
      if (c.type === "action" && logicalMatchesIdentifiers(logical, c.actionGroupId, c.key)) return c.key;
      if (c.type === "data" && columnMatchesLogical(c, logical)) return c.key;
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
  private dynamicallyRequestedColumns = new Set<string>();
  // Lookup columns that produced no display text for ANY record on the projected page —
  // the canvas signature (the host describes the column but never hydrates its values).
  // Determined from the already-projected rows, so it costs no extra host calls. Feeds the
  // one-time maker warning and removes the columns from the filter panel's field picker,
  // where a condition against them could never match anything.
  private valuelessLookupColumns = new Set<string>();
  private valuelessLookupWarned = new Set<string>();
  // The raw-record object dump is an investigation aid; once per control instance is enough.
  private rawRecordDumped = false;

  // Output state.
  private selectedRecordId = "";
  private clickedActionKey = "";
  private clickedActionLabel = "";
  private clickedActionPayload = "";
  private movedColumnLogicalName = "";
  private movedColumnIndex = 0;
  // `<dataSetRecordId>::<actionKey>` of the action whose OnRowAction is in flight, or null.
  private busyActionKey: string | null = null;
  private actionBusyTimer: number | null = null;
  private selectedActionRow: Record<string, unknown> | undefined = undefined;
  private selectedActionRowJson = "";
  private expandedColumnLogicalName = "";
  private expandedColumnWidth = 0;
  // Events waiting for the platform to read the outputs they belong to. Drained in
  // getOutputs — see emitAfterOutputs for why raising them any earlier misfires.
  private readonly pendingEvents: string[] = [];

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
  // When the current skeleton was raised, and the timer that defers a settle arriving before
  // MIN_SKELETON_MS has elapsed.
  private skeletonShownAt = 0;
  private minSkeletonTimer: number | null = null;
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
    labels: new Map<string, string>(),
    entityAliases: new Map<string, string>(),
    widths: new Map<string, number>(),
    minWidths: new Map<string, number>(),
    expandable: new Map<string, boolean>(),
    hasVisibleField: false,
    hasExportableField: false,
  };
  private cachedOrderKey = "";
  // Change detection for notifyOutputChanged: the last-seen signatures of the two config
  // datasets. A change to either nudges the host to re-enter updateView so maker edits to
  // column order or action buttons take effect at once. null means "not yet baselined".
  private lastActionConfigSig: string | null = null;
  private lastColumnConfigSig: string | null = null;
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
  private readonly handleToggleSort = (key: string, additive: boolean): void =>
    this.toggleSort(key, this.currentColumns, additive);
  private readonly handleColumnOrder = (payload: ColumnOrderChangePayload): void =>
    this.handleColumnOrderChange(payload, this.currentColumns);
  private readonly handleActionClick = (payload: RowActionPayload): void =>
    this.handleActionButtonClick(payload);
  private readonly handleSelection = (recordIds: string[]): void =>
    this.handleSelectionChange(recordIds);
  private readonly handleExport = (): void => this.startExport();
  private readonly handleResizeEnd = (key: string, width: number): void =>
    this.handleColumnResizeEnd(key, width);
  private readonly handleClearSort = (): void => this.clearAllSorts();
  private handleFilterApply = (filterData: { logicalOperator: "And" | "Or", rules: { id: string, columnKey: string, operator: string, value: unknown }[] }) => {
    this.applyFilter(filterData);
  };

  private handleFilterClear = () => {
    this.clearFilter();
  };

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

    // Nudge the host to re-enter updateView when either config dataset changes, so maker
    // edits to column order or action buttons are reflected immediately.
    this.notifyOnConfigChange(actionDs, columnConfigDs);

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

    // Request any columnConfig column the items binding does not already carry, driven purely
    // by columnConfig — no getEntityMetadata. A row's optional `entityAlias` selects the
    // two-argument addColumn(logicalName, entityAlias) form, pulling the column from a linked
    // entity (addColumn("industry", "account_alias")); without it the one-argument form
    // requests a column on the primary table (addColumn("cr8fd_account")).
    // Caveat retained from the skeleton investigation: on canvas a dynamically added LOOKUP
    // can wedge the items query (loading stays true with zero records) — such columns should
    // be bound statically in the studio rather than listed here.
    if (itemsDs.addColumn) {
      let missingAdded = false;
      const existingColNames = new Set((itemsDs.columns ?? []).map((c) => c.name));

      const actionKey = datatable.configSignature(actionDs);
      if (actionKey !== this.cachedActionKey) {
        this.cachedActionKey = actionKey;
        this.cachedActionGroups = parseActionConfig(actionDs);
        this.logConfigMapping("actionConfig", actionDs, ACTION_FIELD_ALIASES);
        this.logActionData(actionDs);
      }
      const actionGroupIds = new Set(this.cachedActionGroups.map((g) => g.groupId));

      for (const logical of new Set(orderRules.listed)) {
        // A linked-entity column is requested as "<alias>.<column>" in the FIRST argument —
        // the documented form ("For linked entities concatenate linking entity alias and the
        // column name, for example: contact_alias.firstname"). The optional second argument
        // is a column alias, not an entity alias, despite what @types/powerapps-component-
        // framework names it. A logicalName that already carries the dot is left alone.
        const entityAlias = orderRules.entityAliases.get(logical);
        const requestName =
          entityAlias && !logical.includes(".") ? `${entityAlias}.${logical}` : logical;

        if (existingColNames.has(logical) || existingColNames.has(requestName)) continue;
        if (actionGroupIds.has(logical)) continue;
        if (this.dynamicallyRequestedColumns.has(requestName)) continue;

        itemsDs.addColumn(requestName);
        this.dynamicallyRequestedColumns.add(requestName);
        missingAdded = true;
      }

      if (missingAdded) {
        itemsDs.refresh();
      }
    }

    // columnConfig is the sole source of what renders: no columnConfig rows, no data columns.
    const effectiveRules = orderRules;

    // The full data column set is kept for export, which may include a column marked
    // visible=false — hidden from the table but still written to the workbook.
    const allDataColumns = this.buildDataColumns(itemsDs, effectiveRules);
    this.allDataColumns = allDataColumns;

    const dataColumns = applyColumnVisibility(allDataColumns, effectiveRules);
    const merged = this.buildColumns(dataColumns, actionDs);
    const initialColumnOrder = applyColumnOrder(merged, effectiveRules.order);
    // Read by the stable handlers, which must not close over a per-render array.
    this.currentColumns = merged;

    // Projected over ALL data columns, not just the visible ones: visibleWhen/enabledWhen
    // routinely gate on a column the maker does not display (a status or balance), and
    // SelectedActionRow is expected to carry the whole row. Rendering still walks the
    // visible set, so the extra keys cost a read each and change nothing on screen.
    const rows = this.buildRows(itemsDs, allDataColumns);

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
      // An explicit progressBarColor always wins; otherwise the accent colour drives it, so
      // one input themes the whole control.
      progressBarColor:
        (context.parameters.progressBarColor.raw ?? "").trim() || this.accentColor,
      accentColor: this.accentColor,
      toolbarAlignment: context.parameters.toolbarAlignment?.raw ?? "Right",
      onClearSort: this.handleClearSort,
      hasActiveSorts: this.activeSorts.length > 0,
      busyActionKey: this.busyActionKey,
      themePalettes: {
        primary: (context.parameters.primaryColor?.raw ?? "").trim() || undefined,
        secondary: (context.parameters.secondaryColor?.raw ?? "").trim() || undefined,
        accent: this.accentColor,
      },
      sectionStyles: this.getSectionStyles(),
      onColumnResizeEnd: this.handleResizeEnd,
      selectionMode: this.selectionMode,
      selectedRecordIds: this.selectedIds,
      onSelectionChange: this.handleSelection,
      enableExport: context.parameters.enableExport.raw === true,
      exporting: this.exportRun !== null,
      onExport: this.handleExport,
      enableFilter: context.parameters.enableFilter?.raw === true,
      onFilterApply: this.handleFilterApply,
      onFilterClear: this.handleFilterClear,
      // Lookup columns this host never hydrates — offered in the filter picker they could
      // only ever build conditions that match nothing.
      nonFilterableColumns: Array.from(this.valuelessLookupColumns),
      dataSourceType: context.parameters.dataSourceType?.raw ?? "Standard",
    };

    return React.createElement(Datatable, props);
  }

  // --------------------------------------------------------------------------
  // Dataset → UI props helpers
  // --------------------------------------------------------------------------

  private buildDataColumns(dataset: DataSet, rules: ColumnConfigRules): TableColumn[] {
    // columnConfig — not the items binding — decides which data columns exist, exactly the way
    // actionConfig decides the action columns. Each listed logical name becomes a column;
    // metadata (source name, data type, label) is pulled from the matching items field when
    // one is present so its values resolve. A listed column with no matching items field still
    // renders — its cells stay blank until that field is surfaced by the items binding (bound
    // in the studio for canvas, or fetched via addColumn for model-driven).
    const itemCols = dataset.columns ?? [];
    return rules.listed.map((logical) => {
      // A linked-entity column lives under "<alias>.<column>" (the name it was requested by),
      // so it is matched and read through that qualified name rather than the bare one.
      const entityAlias = rules.entityAliases.get(logical);
      const qualified =
        entityAlias && !logical.includes(".") ? `${entityAlias}.${logical}` : logical;
      const match =
        itemCols.find((c) =>
          logicalMatchesIdentifiers(qualified, c.name, (c as unknown as { alias?: string }).alias),
        ) ??
        itemCols.find((c) =>
          logicalMatchesIdentifiers(logical, c.name, (c as unknown as { alias?: string }).alias),
        );
      const alias = match ? (match as unknown as { alias?: string }).alias : undefined;
      const dataType = match?.dataType ?? "";
      // Width rules. A fixed `width` is a decision, so it also locks resizing; otherwise the
      // column is resizable unless `expandable` says no, which is what makes "nothing
      // specified" mean "freely expandable".
      const fixedWidth = rules.widths.get(logical);
      const minWidth = rules.minWidths.get(logical);
      const expandable = fixedWidth != null ? false : rules.expandable.get(logical) ?? true;
      return {
        key: logical,
        label: rules.labels.get(logical) ?? match?.displayName ?? logical,
        sortable: true,
        searchable: dataType.startsWith("SingleLine."),
        type: "data",
        dataType,
        dataSetColumnAlias: alias,
        widthPx: fixedWidth,
        minWidthPx: minWidth,
        expandable,
        // The handle buildRows reads the value through — the real items field name when
        // matched, otherwise the name the column was requested by (qualified for a linked
        // entity), which resolves once that field is fetched/bound.
        sourceKey: match?.name ?? qualified,
      };
    });
  }

  /**
   * Signature of a config dataset, used to skip re-parsing it. Config datasets are small,
   * but parsing actionConfig compiles visibleWhen/enabledWhen through `new Function`, which
   * is far too expensive to repeat on every render.
   */
  private static configSignature(dataset: DataSet | undefined): string {
    if (!dataset?.sortedRecordIds || dataset.sortedRecordIds.length === 0) return "";
    let sig = `${dataset.sortedRecordIds.length}:`;
    const cols = dataset.columns ?? [];
    for (const id of dataset.sortedRecordIds) {
      sig += id;
      const record = dataset.records[id];
      if (record) {
        for (const col of cols) {
          try {
            // Read the same way parsing does. A Canvas collection returns its cell values
            // only through getFormattedValue (getValue is null there), so hashing getValue
            // alone left the signature blind to edits made by re-running ClearCollect with
            // new index/visible values — the parse cache and the notifyOutputChanged nudge
            // both then went stale and the table kept the old configuration.
            let v: unknown = record.getValue(col.name);
            if (v == null || v === "") v = record.getFormattedValue?.(col.name) ?? v;
            sig += "|" + JSON.stringify(v);
          } catch {
            // ignore safely
          }
        }
      }
      sig += ";";
    }
    return sig;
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
   * Fires notifyOutputChanged when the actionConfig or columnConfig signature changes, buying
   * the host one extra render cycle after a config edit.
   *
   * Be clear about what this is NOT: it is not what makes an edit take effect. getOrderRules
   * and buildColumns already re-parse off the same signature during THIS updateView, so the
   * new config is rendered before the deferred notify ever fires — the notify is a follow-up
   * nudge, not the trigger. It also cannot rescue the case where the host never re-enters
   * updateView after the bound collection changes, because it only runs while updateView is
   * already executing. Reacting to a config change fundamentally depends on the host calling
   * updateView; the control cannot force that.
   *
   * Signatures are value-aware (configSignature hashes each cell via getValue/getFormatted
   * value), so this catches in-place Patch edits too, not just add/remove/reorder. Self-
   * limiting: the follow-up updateView sees identical signatures and does not notify again.
   */
  private notifyOnConfigChange(
    actionDs: DataSet | undefined,
    columnConfigDs: DataSet | undefined,
  ): void {
    const actionSig = datatable.configSignature(actionDs);
    const columnSig = datatable.configSignature(columnConfigDs);

    // First pass records the baseline without notifying; the initial render already runs.
    if (this.lastActionConfigSig === null || this.lastColumnConfigSig === null) {
      this.lastActionConfigSig = actionSig;
      this.lastColumnConfigSig = columnSig;
      return;
    }

    if (actionSig === this.lastActionConfigSig && columnSig === this.lastColumnConfigSig) {
      return;
    }

    this.lastActionConfigSig = actionSig;
    this.lastColumnConfigSig = columnSig;
    // Deferred so the notify lands after this updateView returns rather than re-entering it.
    window.setTimeout(() => this.notifyOutputChanged(), 0);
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
   * Dumps the RAW `getFormattedValue` of every candidate name on the first record, then counts
   * how many of the loaded records return something non-empty for each. Nothing here is
   * massaged — a null in this log is a null from the host.
   *
   * Every name is probed, not just the ones columnConfig asked for and not just lookups: when
   * a field reads back null under its logical name the question is always "does ANY name on
   * this record carry the value", and only the full list answers it. The per-record counts
   * separate "the host never sends this field" from "only some rows have it set".
   */
  private logRawFormattedValues(
    dataset: DataSet,
    dataColumns: TableColumn[],
    columnMeta: Map<string, ComponentFramework.PropertyHelper.DataSetApi.Column>,
  ): void {
    if (this.context.parameters.enableDiagnostics.raw !== true) return;
    const ids = dataset.sortedRecordIds;
    if (ids.length === 0) return;

    // Every name worth probing: what the host describes, what columnConfig asked for (which
    // may be absent from the host's column list entirely), and — for lookups — the OData
    // `_<name>_value` key the payload actually carries the value under.
    const names = new Set<string>();
    for (const c of dataset.columns ?? []) names.add(c.name);
    for (const dc of dataColumns) names.add(dc.sourceKey ?? dc.key);
    // Logical names only — schema names are deliberately not probed. The DetailsList author's
    // guidance (powercat-creator-kit#197) is that a lookup is referenced by its logical name
    // with no dot, and that a null value means the related table is missing from the app's
    // data sources, not that the name is wrong. The one extra key kept is the OData
    // `_x_value` form, which is derived from the logical name rather than being a second
    // naming scheme, and only for lookups.
    for (const c of dataset.columns ?? []) {
      if (!(c.dataType ?? "").startsWith("Lookup")) continue;
      const odataKey = odataLookupKey(c.name);
      if (odataKey) names.add(odataKey);
    }

    const readFormatted = (record: EntityRecord, name: string): unknown => {
      try {
        return record.getFormattedValue(name);
      } catch (error) {
        return `<threw: ${error instanceof Error ? error.message : String(error)}>`;
      }
    };

    const first = dataset.records[ids[0]];
    if (first) {
      const values: Record<string, unknown> = {};
      const types: Record<string, string> = {};
      for (const name of names) {
        values[name] = readFormatted(first, name);
        const meta = columnMeta.get(name);
        if (meta?.dataType) types[name] = meta.dataType;
      }
      this.logDiagnostic("getFormattedValue — raw, first record, every column", {
        recordId: ids[0],
        values,
        dataTypes: types,
      });
    }

    // Coverage across everything currently loaded, so a field that is simply unset on row 1
    // is not mistaken for a field the host never delivers.
    const nonEmpty: Record<string, string> = {};
    for (const name of names) {
      let count = 0;
      for (const rid of ids) {
        const record = dataset.records[rid];
        if (!record) continue;
        const value = readFormatted(record, name);
        if (value != null && value !== "") count++;
      }
      nonEmpty[name] = `${count}/${ids.length}`;
    }
    this.logDiagnostic("getFormattedValue — non-empty rows per column", { nonEmpty });
  }

  /**
   * Dumps the first record as a LIVE object (not serialised) so it can be expanded in
   * DevTools, then walks its whole graph looking for the lookup values the accessors refuse
   * to return. `getValue`/`getFormattedValue` are only the public surface — the host builds
   * these records over some internal store, and if the lookup arrived at all it is in there
   * under a key those accessors do not map to. The scan reports every path whose key names a
   * lookup column, or whose value carries an EntityReference-ish shape (id+name, or Value).
   *
   * Runs once per control instance: it is an investigation aid, not steady-state telemetry.
   */
  private logRawRecordObject(dataset: DataSet): void {
    if (this.context.parameters.enableDiagnostics.raw !== true) return;
    if (this.rawRecordDumped) return;
    const recordId = dataset.sortedRecordIds[0];
    const record = recordId ? dataset.records[recordId] : undefined;
    if (!record) return;
    this.rawRecordDumped = true;

    const lookupNames = (dataset.columns ?? [])
      .filter((c) => (c.dataType ?? "").startsWith("Lookup"))
      .map((c) => c.name.toLowerCase());

    // Live references — console.log keeps these expandable in DevTools, unlike the JSON that
    // logDiagnostic emits (which drops functions and would hide the internals entirely).
    console.log("[datatable] RAW record object — expand this to inspect:", recordId, record);
    console.log("[datatable] record own properties:", Object.getOwnPropertyNames(record));
    const proto = Object.getPrototypeOf(record) as object | null;
    console.log(
      "[datatable] record prototype properties:",
      proto ? Object.getOwnPropertyNames(proto) : null,
    );
    console.log("[datatable] lookup columns being hunted:", lookupNames);

    // getColumnInfo is an undocumented runtime API (absent from @types), so its shape is
    // reported rather than assumed. For a lookup it is the most likely place the host keeps
    // the annotation metadata — the lookup's target table, and the key it stores the value
    // under — which is exactly what the accessors are failing to resolve.
    const columnInfo: Record<string, unknown> = {};
    for (const c of dataset.columns ?? []) {
      // Bare name for every column; the `_x_value` variant only where it can exist.
      const probes = [c.name];
      if ((c.dataType ?? "").startsWith("Lookup")) {
        const odataKey = odataLookupKey(c.name);
        if (odataKey) probes.push(odataKey);
      }
      for (const probe of probes) {
        try {
          const info = (
            record as unknown as { getColumnInfo?: (name: string) => unknown }
          ).getColumnInfo?.(probe);
          if (info !== undefined) columnInfo[probe] = info;
        } catch (error) {
          columnInfo[probe] = `<threw: ${error instanceof Error ? error.message : String(error)}>`;
        }
      }
    }
    console.log("[datatable] getColumnInfo per column (live objects):", columnInfo);

    // Breadth-limited walk of the object graph. Depth and result caps keep a host that hangs
    // a large object model off each record from turning this into a hang.
    const hits: { path: string; value: unknown }[] = [];
    const seen = new WeakSet<object>();
    const isReferenceShaped = (value: Record<string, unknown>): boolean =>
      ("id" in value && "name" in value) ||
      "entityType" in value ||
      "logicalName" in value ||
      "Value" in value;

    const walk = (node: unknown, path: string, depth: number): void => {
      if (hits.length >= 60 || depth > 6 || node == null || typeof node !== "object") return;
      if (seen.has(node)) return;
      seen.add(node);

      for (const key of Object.getOwnPropertyNames(node)) {
        let value: unknown;
        try {
          value = (node as Record<string, unknown>)[key];
        } catch {
          continue; // Throwing getter — not our value.
        }
        if (typeof value === "function") continue;
        const childPath = path ? `${path}.${key}` : key;
        const keyNamesALookup = lookupNames.some((n) => key.toLowerCase().includes(n));

        if (keyNamesALookup) {
          hits.push({ path: childPath, value });
        } else if (value != null && typeof value === "object" && !Array.isArray(value)) {
          if (isReferenceShaped(value as Record<string, unknown>)) {
            hits.push({ path: childPath, value });
          }
        }
        walk(value, childPath, depth + 1);
      }
    };
    walk(record, "", 0);

    console.log(
      `[datatable] object-graph scan — ${hits.length} candidate path(s) carrying a lookup name or reference shape:`,
      hits,
    );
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

    this.logRawFormattedValues(dataset, dataColumns, columnMeta);
    this.logRawRecordObject(dataset);

    const rows = dataset.sortedRecordIds.map((rid) => {
      const record = dataset.records[rid];
      const values: Record<string, string> = {};
      const recordValues: Record<string, unknown> = {};
      for (const dc of dataColumns) {
        if (!record) continue;
        const sourceKey = dc.sourceKey ?? dc.key;
        const meta = columnMeta.get(sourceKey);
        // A column absent from dataset.columns metadata (fetched via addColumn, or a host
        // that under-reports its columns) still has readable values on the record — the
        // metadata-less reader keeps such cells from rendering blank under a live header.
        const display = meta
          ? getDisplayValue(record, meta)
          : getDisplayValueByFieldName(record, sourceKey, dc.dataType);
        values[dc.key] = display;

        let raw: unknown = null;
        try {
          raw = record.getValue(sourceKey);
        } catch {
          // Unknown field on this host — fall through to the display value below.
        }
        // Canvas hosts return null from getValue for whole classes of column while still
        // producing display text, which would leave every visibleWhen/enabledWhen comparing
        // against null and silently hiding or disabling the button. Fall back to the
        // displayed value, coerced to the type the column claims so `amount > 1000` and
        // `flag = true` behave the way the maker wrote them.
        recordValues[dc.key] = raw ?? coerceForRule(display, dc.dataType);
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

    // Value-less lookup detection, from the rows just projected (no extra host calls).
    // Canvas describes Lookup.Simple columns in dataset.columns but never hydrates their
    // values — every accessor returns null — so a lookup that yielded no text across a
    // non-empty page is flagged: warned once (with the formula-column fix) and dropped from
    // the filter picker. A page where values DO appear (model-driven, or a later refresh)
    // clears the flag again.
    if (rows.length > 0) {
      for (const dc of dataColumns) {
        const dataType = columnMeta.get(dc.sourceKey ?? dc.key)?.dataType ?? dc.dataType ?? "";
        if (!dataType.startsWith("Lookup")) continue;
        const hasAnyText = rows.some((r) => (r.values[dc.key] ?? "") !== "");
        if (hasAnyText) {
          this.valuelessLookupColumns.delete(dc.key);
          this.valuelessLookupWarned.delete(dc.key);
          continue;
        }
        this.valuelessLookupColumns.add(dc.key);
        if (!this.valuelessLookupWarned.has(dc.key)) {
          this.valuelessLookupWarned.add(dc.key);
          console.warn(
            `[datatable] Lookup column "${dc.key}" returned no values for any of the ${rows.length} loaded records. ` +
              "Canvas apps do not pass lookup values into code components (the column is described but never hydrated). " +
              "Fix: add a formula column on the table (e.g. 'Created By'.'Full Name'), " +
              `then list that column in columnConfig instead of "${dc.key}". ` +
              "The column has been removed from the filter panel; its cells stay blank on this host.",
          );
        }
      }
    }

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
    this.skeletonShownAt = Date.now();
    if (this.minSkeletonTimer != null) {
      window.clearTimeout(this.minSkeletonTimer);
      this.minSkeletonTimer = null;
    }
    // Start the request clock HERE, not at the countRequest call that follows. The
    // notifyOutputChanged below re-enters updateView synchronously, and there
    // `quietSinceRequest` compares against requestIssuedAt — which would still hold the
    // PREVIOUS request's timestamp, seconds old. That reads as "the host has gone quiet",
    // settles the load immediately, and tears the skeleton down on the very render meant to
    // show it. Stamping it now means the action gets its full SETTLE_IDLE_MS before any
    // quiet-based settle can apply.
    this.requestIssuedAt = Date.now();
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
    // Nothing to settle: no user-initiated load in flight, no export walking pages, and the
    // records are exactly the ones already projected. The caller settles whenever the host
    // looks idle, which is true on EVERY quiet updateView pass — and each of those passes
    // used to bump rowsRevision, invalidating the row cache and reprojecting every cell of
    // an unchanged table (visible in the diagnostics as an endless run of identical
    // "settled: initial" + "projected rows … cellReads: 11000" pairs).
    const recordsMoved = dataset.sortedRecordIds.join("|") !== this.pageSignature;
    if (
      this.pendingSkeletonAction === null &&
      !this.loadStarted &&
      !this.exportRun &&
      !recordsMoved
    ) {
      return;
    }

    // Hold the skeleton for a minimum span once it has been raised. A cached page — the
    // common case for Next, where canvas often already holds the rows — settles within a
    // frame, so the skeleton was mounted and torn down before it could paint and the click
    // looked like it did nothing. Deferring the settle by the remainder makes the transition
    // perceivable without slowing a genuinely slow load, which has long since passed this.
    if (this.pendingSkeletonAction !== null && !this.exportRun) {
      const shownFor = Date.now() - this.skeletonShownAt;
      if (shownFor < MIN_SKELETON_MS) {
        if (this.minSkeletonTimer != null) window.clearTimeout(this.minSkeletonTimer);
        this.minSkeletonTimer = window.setTimeout(() => {
          this.minSkeletonTimer = null;
          this.settleLoad(this.context.parameters.items);
          this.notifyOutputChanged();
        }, MIN_SKELETON_MS - shownFor);
        return;
      }
    }

    if (this.skeletonTimer != null) {
      window.clearTimeout(this.skeletonTimer);
      this.skeletonTimer = null;
    }
    if (this.minSkeletonTimer != null) {
      window.clearTimeout(this.minSkeletonTimer);
      this.minSkeletonTimer = null;
    }
    const completedAction = this.pendingSkeletonAction;
    this.pendingSkeletonAction = null;
    this.loadStarted = false;
    // Data has landed, so whatever an action button kicked off has finished its round trip.
    this.clearActionBusy();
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

    if (this.pendingSkeletonAction === null && !this.exportRun) {
      for (const rid of dataset.sortedRecordIds) {
        const record = dataset.records[rid];
        this.loadedRecordIds.add(record?.getRecordId() || rid);
      }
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
    // Theme first, maker JSON on top: the density/colour/font inputs are defaults that
    // tableStyles is still free to override, section by section.
    const theme = this.buildThemeStyles();
    const merged: SectionStyles = {};
    for (const section of STYLE_SECTIONS) {
      const themed = theme[section];
      const custom = this.tableStylesParsed[section];
      if (themed || custom) merged[section] = { ...themed, ...custom };
    }
    return merged;
  }

  /** Section styles derived from the density, colour and typography inputs. */
  private buildThemeStyles(): SectionStyles {
    const p = this.context.parameters;
    const text = (v: { raw: string | null } | undefined): string | undefined => {
      const value = (v?.raw ?? "").trim();
      return value === "" ? undefined : value;
    };
    const primary = text(p.primaryColor);
    const secondary = text(p.secondaryColor);
    const family = text(p.fontFamily);
    const density = DENSITY_PADDING[p.tableDensity?.raw ?? "Default"] ?? DENSITY_PADDING.Default;

    const weight = (value: string | null | undefined): number =>
      FONT_WEIGHTS[value ?? "Normal"] ?? 400;

    const header: React.CSSProperties = {
      padding: density.header,
      // Height, not padding, so the header matches the footer exactly regardless of the
      // font size the maker chooses. border-box keeps the hairline inside that height.
      height: `${density.chrome}px`,
      boxSizing: "border-box",
      fontSize: text(p.headerFontSize),
      fontWeight: weight(p.headerFontWeight?.raw),
      color: secondary,
      fontFamily: family,
    };
    const body: React.CSSProperties = {
      padding: density.body,
      fontSize: text(p.bodyFontSize),
      fontWeight: weight(p.bodyFontWeight?.raw),
      color: primary,
      fontFamily: family,
    };
    const footer: React.CSSProperties = {
      // Matches the header exactly — see DENSITY_PADDING.chrome.
      minHeight: `${density.chrome}px`,
      boxSizing: "border-box",
      paddingTop: 0,
      paddingBottom: 0,
      fontSize: text(p.footerFontSize),
      fontWeight: weight(p.footerFontWeight?.raw),
      color: secondary,
      fontFamily: family,
    };
    const root: React.CSSProperties = { fontFamily: family };

    // Undefined entries would override a real default with "unset" once spread, so drop them.
    const prune = (style: React.CSSProperties): React.CSSProperties =>
      Object.fromEntries(
        Object.entries(style).filter(([, v]) => v !== undefined),
      ) as React.CSSProperties;

    return { root: prune(root), header: prune(header), body: prune(body), footer: prune(footer) };
  }

  /** Accent colour used for focus rings, sort indicators and the progress bar. */
  private get accentColor(): string | undefined {
    const value = (this.context.parameters.accentColor?.raw ?? "").trim();
    return value === "" ? undefined : value;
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
      originalPageSize: ds.paging?.pageSize ?? 0,
    };

    this.logDiagnostic("export: started", {
      columns: columns.map((c) => c.key),
      fromPage: this.currentPage,
      originalPageSize: ds.paging?.pageSize ?? 0,
      exportPageSize: 2000,
      pacingMs: EXPORT_PAGE_PACING_MS,
    });

    // Walk from the top so the workbook holds the whole set in query order.
    this.beginSkeletonAction("refresh");
    this.currentPage = 1;
    this.loadedRecordIds.clear();
    ds.paging?.setPageSize(2000);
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
      // loadNextPage(true), not loadExactPage: the loadExactPage experiment was reverted
      // because in canvas it re-pages 1..n on every call, multiplying requests and tripping
      // the throttle sooner. See the note above canGoNext. The pause before this fires (the
      // reason this is scheduled rather than called inline) is the actual throttle mitigation.
      dataset.paging?.loadNextPage(true);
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

    const recordsOnPage = dataset.sortedRecordIds.length;
    const pageSize = dataset.paging?.pageSize ?? 0;
    const elapsedMs = Date.now() - run.startedAt;

    // Log every page so the export walk is fully traceable in the console.
    this.logDiagnostic("export: page received", {
      page: run.pagesVisited,
      recordsOnPage,
      newRecordsAdded: added,
      totalRowsCollected: run.rows.length,
      uniqueRecordsSeen: run.seen.size,
      pageSize,
      hasNextPage: dataset.paging?.hasNextPage,
      elapsedMs,
    });

    if (recordsOnPage === 0) {
      this.logDiagnostic("export: ending — empty page (0 records returned)", {
        totalRows: run.rows.length,
        totalPages: run.pagesVisited,
        elapsedMs,
      });
      this.finishExport(dataset, { reason: "empty-page", recordsOnPage: 0 });
      return;
    }

    if (pageSize > 0 && recordsOnPage < pageSize) {
      this.logDiagnostic("export: ending — short page (recordsOnPage < pageSize)", {
        recordsOnPage,
        pageSize,
        totalRows: run.rows.length,
        totalPages: run.pagesVisited,
        elapsedMs,
      });
      this.finishExport(dataset, { reason: "short-page", recordsOnPage, pageSize });
      return;
    }

    if (added === 0) {
      // All records on this page were already seen — likely a host throttle returning a
      // stale page. Skip it and retry with a longer delay. The seen set stays intact so
      // duplicates never enter run.rows.
      this.logDiagnostic("export: duplicate page — skipping, retrying with longer delay", {
        recordsOnPage,
        totalRows: run.rows.length,
        uniqueRecordsSeen: run.seen.size,
        totalPages: run.pagesVisited,
        retryDelayMs: 3000,
        elapsedMs,
      });
      this.scheduleExportPage(dataset, 3000, "request: export retry (duplicate page) → loadNextPage", {
        page: run.pagesVisited + 1,
      });
      return;
    }

    this.logDiagnostic("export: scheduling next page", {
      nextPage: run.pagesVisited + 1,
      delayMs: EXPORT_PAGE_PACING_MS,
      totalRowsSoFar: run.rows.length,
    });
    this.scheduleExportPage(dataset, EXPORT_PAGE_PACING_MS, "request: export next page → loadNextPage", {
      page: run.pagesVisited + 1,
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
    this.logDiagnostic("export: resetting table", {
      restoringPageSize: run.originalPageSize,
      clearingLoadedCount: true,
    });
    this.beginSkeletonAction("refresh");
    this.currentPage = 1;
    this.reachedEnd = false;
    this.loadedRecordIds.clear();
    if (run.originalPageSize > 0) {
      dataset.paging?.setPageSize(run.originalPageSize);
    }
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
    // Serialise the detail into the message itself: some hosts (the canvas studio console)
    // render an object argument as an unexpandable "[object Object]", so the inline text copy
    // is the only way to actually read it. Maps are converted since JSON.stringify blanks them.
    let text = "";
    try {
      text = JSON.stringify(detail, (_k: string, v: unknown): unknown =>
        v instanceof Map ? Object.fromEntries(v as Map<string, unknown>) : v,
      );
    } catch {
      text = "<unserialisable>";
    }
    console.info(`[datatable] ${event} — ${text}`, detail);
  }

  private isElasticSource(): boolean {
    return this.context.parameters.dataSourceType.raw === "Elastic";
  }

  /**
   * `loadExactPage` experiment (tried, then reverted): paging briefly requested an absolute
   * page number via `loadExactPage(n)` instead of `loadNextPage`/`loadPreviousPage(true)`,
   * following Microsoft's reference control (powercat-code-components/DetailsList) which uses
   * loadExactPage exclusively. It was reverted: in a canvas app `loadExactPage(n)` re-pages
   * 1..n internally rather than jumping straight to n. So every interactive Next click
   * re-fetched everything up to the target (slower the deeper you were), and the export
   * multiplied its requests (page 60 cost ~60 fetches), which tripped the host throttle
   * SOONER — the stall moved from ~32.5k to ~30k. All call sites are back on
   * loadNextPage/loadPreviousPage(true), which advance one page efficiently.
   *
   * The throttle itself — full pages of already-seen records returned after a burst of rapid
   * requests, with hasNextPage still true — is mitigated by pacing instead: a pause before
   * every export page request (see scheduleExportPage), keeping the request rate under the
   * threshold that trips it.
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
      loadedInMemoryCount: this.exportRun ? this.exportRun.seen.size : this.loadedRecordIds.size,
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
    this.countRequest("request: next → loadNextPage", {
      fromPage: this.currentPage,
      toPage: this.pendingPageTarget,
      pageSize: ds.paging.pageSize,
      recordsOnScreen: ds.sortedRecordIds.length,
    });
    // loadOnlyNewPage = true advances the host one page and returns just that page. The
    // loadExactPage experiment was reverted here: in canvas loadExactPage(n) re-pages 1..n
    // internally, so every Next click re-fetched everything up to the target — slower the
    // deeper you were, and on the export it multiplied requests and tripped the throttle
    // sooner. See the note above canGoNext.
    ds.paging.loadNextPage(true);
  }

  private previousPage(): void {
    const ds = this.context.parameters.items;
    if (!ds.paging || ds.loading || !this.canGoPrevious(ds)) return;
    this.beginSkeletonAction("previous");
    this.pendingPageTarget = Math.max(1, this.currentPage - 1);
    this.countRequest("request: previous → loadPreviousPage", {
      fromPage: this.currentPage,
      toPage: this.pendingPageTarget,
      pageSize: ds.paging.pageSize,
    });
    // loadExactPage experiment reverted here too — see nextPage.
    ds.paging.loadPreviousPage(true);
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

    // SearchableLogicalNames, when set, is the definitive list — a maker naming columns there
    // has decided what search means for this table, including columns the type sniff below
    // would skip. Empty falls back to every text column.
    const requested = (this.context.parameters.SearchableLogicalNames?.raw ?? "")
      .split(",")
      .map((n) => n.trim())
      .filter((n) => n !== "");
    const allColumns = ds.columns ?? [];
    const searchableColumns =
      requested.length > 0
        ? requested
            .map((name) => {
              const match = allColumns.find((c) =>
                logicalMatchesIdentifiers(name, c.name, (c as unknown as { alias?: string }).alias),
              );
              // A name the binding does not carry is still searched under the name as typed:
              // the host may accept it even when it is absent from the column metadata.
              return { name: match?.name ?? name, dataType: match?.dataType ?? "" };
            })
            .filter((c) => c.name !== "")
        : allColumns.filter((c) => (c.dataType ?? "").startsWith("SingleLine."));

    // Per column, because the right condition depends on the column's type: text columns get
    // a contains match, numeric columns an equality (and only when the term is a number), and
    // anything else is dropped. Asking the server to `contains()` a number is a hard error,
    // not a miss — one such column used to fail the entire search.
    const skipped: string[] = [];
    const conditions: FilterExpression["conditions"] = [];
    for (const c of searchableColumns) {
      const dataType = c.dataType ?? "";
      const search = searchCondition(trimmed, dataType);
      if (!search) {
        skipped.push(c.name);
        continue;
      }
      conditions.push({
        // A lookup is matched through its `_x_value` primitive, exactly as sorting and
        // filtering do; Dataverse resolves that against the related record's name.
        attributeName: dataType.startsWith("Lookup") ? odataLookupKey(c.name) ?? c.name : c.name,
        conditionOperator:
          search.operator as unknown as ComponentFramework.PropertyHelper.DataSetApi.Types.ConditionOperator,
        value: search.value as unknown as string,
      });
    }
    if (skipped.length > 0) {
      this.logDiagnostic("search: columns skipped for this term", {
        skipped,
        reason: "not text, and the term is not a number this column could equal",
      });
    }

    const searchFilter: FilterExpression = {
      conditions,
      filterOperator: 1, // Or
      filters: [],
    };

    // No column resolved, so there is nothing to match on. Sending an empty Or-group is what
    // produced "skeleton spins, no network call": the host takes a filter with zero
    // conditions as nothing to do and never issues the query, leaving the skeleton up until
    // its safety timer. Say so and clear instead, which does re-query.
    if (conditions.length === 0) {
      console.warn(
        "[datatable] Search matched no searchable columns, so no query was sent. " +
          "Set SearchableLogicalNames to the logical names you want searched, or check that " +
          "the items dataset exposes text columns.",
      );
      this.applySearchFallback(ds, filtering);
      return;
    }

    const combined: FilterExpression = this.baseFilter
      ? {
          conditions: [],
          filterOperator: 0, // And
          filters: [this.baseFilter, searchFilter],
        }
      : searchFilter;

    this.countRequest("request: search → refresh", {
      term: trimmed,
      columnsSearched: conditions.length,
      // Operator varies by column type — contains for text, equals for a numeric column
      // whose value the term could actually be.
      conditions: conditions.map((c) => `${c.attributeName}:${String(c.conditionOperator)}`),
      skipped,
    });
    this.submitQuery(ds, filtering, combined, "search");
  }

  /** Search that resolved no columns: restore the base filter so the grid still re-queries. */
  private applySearchFallback(
    ds: DataSet,
    filtering: { setFilter: (f: FilterExpression | null) => void; clearFilter: () => void },
  ): void {
    try {
      if (this.baseFilter) filtering.setFilter(this.baseFilter);
      else filtering.clearFilter();
    } catch {
      // Nothing to restore — fall through to the refresh regardless.
    }
    if (ds.paging) (ds.paging as unknown as { reset?: () => void }).reset?.();
    this.countRequest("request: search (no columns) → refresh");
    ds.refresh();
  }

  /**
   * Applies a filter and re-queries. `setFilter` is the one call in this path that can throw
   * on a malformed expression, and an uncaught throw here skips `refresh()` entirely — the
   * grid then shows a skeleton over a request that was never sent. Catching it means the
   * refresh still goes out, and the reason is on the console instead of nowhere.
   */
  private submitQuery(
    ds: DataSet,
    filtering: { setFilter: (f: FilterExpression | null) => void; clearFilter: () => void },
    expression: FilterExpression,
    label: string,
  ): void {
    try {
      filtering.setFilter(expression);
    } catch (error) {
      console.warn(
        `[datatable] ${label}: the host rejected the filter expression — querying without it.`,
        error,
      );
      this.logDiagnostic(`${label}: setFilter threw`, {
        error: error instanceof Error ? error.message : String(error),
        expression,
      });
      try {
        if (this.baseFilter) filtering.setFilter(this.baseFilter);
        else filtering.clearFilter();
      } catch {
        // Leave whatever filter the host still holds; the refresh below is what matters.
      }
    }
    if (ds.paging) (ds.paging as unknown as { reset?: () => void }).reset?.();
    ds.refresh();
  }

  // --------------------------------------------------------------------------
  // Dynamic Filtering — server-driven via FilterExpression
  // --------------------------------------------------------------------------

  private applyFilter(filterData: { logicalOperator: "And" | "Or", rules: { id: string, columnKey: string, operator: string, value: unknown }[] }): void {
    const ds = this.context.parameters.items;
    this.beginSkeletonAction("filter");
    this.currentPage = 1;
    this.loadedRecordIds.clear();

    const filtering = (ds as unknown as {
      filtering?: { setFilter: (f: FilterExpression | null) => void; clearFilter: () => void };
    }).filtering;
    
    if (!filtering) {
      ds.refresh();
      return;
    }

    const conditions: FilterExpression["conditions"] = [];
    for (const rule of filterData.rules) {
      const { columnKey: key, operator: operatorStr, value } = rule;
      
      if (value === undefined || value === null || value === "") continue;
      
      const col = this.currentColumns.find((c) => c.key === key);
      const datasetKey = col?.sourceKey ?? key;
      const isLookup = (col?.dataType ?? "").startsWith("Lookup");

      // Translated through the shared, verified operator table. The previous inline map had
      // BeginsWith as 51 (EqualUserLanguage) and EndsWith as 53 (OlderThanXMonths), and turned
      // a date NotEqual into 26 (OnOrBefore) — each a valid code that quietly returns the
      // wrong rows rather than failing.
      const isText =
        isLookup ||
        (col?.dataType ?? "").startsWith("SingleLine.") ||
        (col?.dataType ?? "").startsWith("MultipleLines.");
      const isDateOnly =
        typeof value === "string" && value.length === 10 && /^\d{4}-\d{2}-\d{2}$/.test(value);

      const translated = translateCondition(
        operatorStr,
        value as string | number | boolean,
        { isText, isDateOnly },
      );
      const operator = translated.operator;
      const formattedValue = translated.value;

      // A lookup condition targets the `_x_value` primitive for the same reason its sort does
      // (see sortNameFor): the bare logical name is the navigation property, which the server
      // will not evaluate. Dataverse resolves a lookup condition against the related record's
      // primary name, so the maker's typed text matches what the cell displays.
      const attributeName = isLookup ? odataLookupKey(datasetKey) ?? datasetKey : datasetKey;

      conditions.push({
        attributeName,
        conditionOperator: operator as unknown as ComponentFramework.PropertyHelper.DataSetApi.Types.ConditionOperator,
        value: formattedValue as unknown as string,
      });
    }

    if (conditions.length === 0) {
      this.clearFilter();
      return;
    }

    const filterOperator = filterData.logicalOperator === "Or" ? 1 : 0;

    const newFilter: FilterExpression = {
      conditions,
      filterOperator,
      filters: [],
    };

    const combined: FilterExpression = this.baseFilter
      ? {
          conditions: [],
          filterOperator: 0, // And
          filters: [this.baseFilter, newFilter],
        }
      : newFilter;

    this.countRequest("request: filter apply → refresh", {
      rules: conditions.length,
      attributes: conditions.map((c) => c.attributeName),
    });
    this.submitQuery(ds, filtering, combined, "filter");
  }

  private clearFilter(): void {
    const ds = this.context.parameters.items;
    this.beginSkeletonAction("filter");
    this.currentPage = 1;
    this.loadedRecordIds.clear();

    const filtering = (ds as unknown as {
      filtering?: { setFilter: (f: FilterExpression | null) => void; clearFilter: () => void };
    }).filtering;

    if (!filtering) {
      ds.refresh();
      return;
    }

    if (this.baseFilter) {
      filtering.setFilter(this.baseFilter);
    } else {
      filtering.clearFilter();
    }
    
    if (ds.paging) (ds.paging as unknown as { reset?: () => void }).reset?.();
    this.countRequest("request: filter clear → refresh");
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
    const direction = this.context.parameters.SortByDefaultColumnDirection.raw;

    // 'None' disables the default sort outright: strip whatever ordering the source/view
    // imposed so the grid opens unsorted. Done once (defaultSortApplied guards re-entry); the
    // indicator is also suppressed in syncActiveSortsFromDataset, so an ambient source sort
    // that reappears on a later refresh stays invisible until the user sorts.
    if (direction === "None") {
      this.defaultSortApplied = true;
      if (sorting.length > 0) {
        sorting.splice(0, sorting.length);
        this.countRequest("request: disable default sort → refresh", {});
        dataset.refresh();
      }
      return;
    }

    // No default column requested: leave the host's ordering untouched. Clearing it here would
    // cost an extra round trip on every load to arrive at an order the source already gave us.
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

    // Same lookup rule as a header click: order by the `_x_value` primitive, since the bare
    // navigation property is rejected by $orderby. See sortNameFor.
    const baseName = (match as unknown as { alias?: string }).alias ?? match.name;
    const sortName = (match.dataType ?? "").startsWith("Lookup")
      ? odataLookupKey(baseName) ?? baseName
      : baseName;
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
    // 'None' default direction: show no sort indicator until the user actually sorts, even if
    // the source keeps returning an ambient sort in dataset.sorting (e.g. a Dataverse view's
    // own default sort, which the server re-imposes and we cannot strip permanently).
    if (this.context.parameters.SortByDefaultColumnDirection.raw === "None" && !this.userHasAppliedSort) {
      this.activeSorts = [];
      return;
    }
    const sorting = dataset.sorting ?? [];
    const cols = dataset.columns ?? [];
    this.activeSorts = sorting
      .map((s): ActiveSort | null => {
        const match = cols.find(
          (c) =>
            c.name === s.name ||
            (c as unknown as { alias?: string }).alias === s.name ||
            // A lookup is sorted by its `_x_value` primitive (see sortNameFor), so the
            // entry in dataset.sorting carries that name — map it back to the column or the
            // header would lose its sort arrow the moment a lookup sort was applied.
            odataLookupKey(c.name) === s.name,
        );
        if (!match) return null;
        return { key: match.name, direction: s.sortDirection === 1 ? "desc" : "asc" };
      })
      .filter((x): x is ActiveSort => x !== null);
  }

  /**
   * The name to put in `dataset.sorting` for a column.
   *
   * For a lookup on an OData host this must be the `_x_value` primitive, NOT the bare
   * logical name: the bare name is the single-valued *navigation* property (the thing
   * `$expand` returns), and ordering by it fails with
   * "The $orderby expression must evaluate to a single value of primitive type."
   * Ordering by `_x_value` is not a GUID sort — Dataverse documents that ordering on a
   * lookup column sorts by the related table's PRIMARY NAME field, which is what the user
   * expects from clicking the header.
   *
   */
  private sortNameFor(col: TableColumn): string {
    const base = col.sourceKey ?? col.key;
    if (!(col.dataType ?? "").startsWith("Lookup")) return base;
    return odataLookupKey(base) ?? base;
  }

  /**
   * Toggles the sort for a column. `additive` (Shift+click) folds the column into the
   * existing sort as another level; a plain click sorts by it alone. Multi-column sort works
   * for any sortable column, lookups included — the server orders a lookup by the related
   * record's primary name. Sorting requires the internal dataset name (sourceKey), so a
   * dynamically added or aliased column still resolves.
   */
  /**
   * Drops every sort and re-queries. `userHasAppliedSort` stays true so the default sort is
   * not silently re-imposed on the next pass — the user asked for no order, and that is a
   * decision the control should keep.
   */
  private clearAllSorts(): void {
    const ds = this.context.parameters.items;
    const sorting = ds.sorting ?? [];
    if (sorting.length === 0) return;
    sorting.splice(0, sorting.length);
    this.activeSorts = [];
    this.userHasAppliedSort = true;
    this.defaultSortApplied = true;

    this.beginSkeletonAction("sort");
    this.currentPage = 1;
    this.loadedRecordIds.clear();
    if (ds.paging) (ds.paging as unknown as { reset?: () => void }).reset?.();
    this.countRequest("request: clear sort → reset + refresh", {}, true);
    ds.refresh();
  }

  private toggleSort(columnKey: string, columns: TableColumn[], additive: boolean): void {
    const ds = this.context.parameters.items;
    const col = columns.find((c) => c.key === columnKey);
    if (!col || col.type !== "data" || !col.sortable) return;

    const sortName = this.sortNameFor(col);
    const updated = nextSorting(
      (ds.sorting ?? []).map((s) => ({ name: s.name, sortDirection: s.sortDirection })),
      sortName,
      additive,
    );
    // Apply onto the live sorting array in place — the platform reads this same reference.
    ds.sorting.splice(0, ds.sorting.length, ...(updated as ComponentFramework.PropertyHelper.DataSetApi.SortStatus[]));
    this.userHasAppliedSort = ds.sorting.length > 0;

    this.beginSkeletonAction("sort");
    this.currentPage = 1;
    this.loadedRecordIds.clear();
    if (ds.paging) (ds.paging as unknown as { reset?: () => void }).reset?.();
    this.countRequest(
      "request: sort → reset + refresh",
      { sorts: ds.sorting.map((s) => `${s.name} ${s.sortDirection === 1 ? "desc" : "asc"}`) },
      true,
    );
    ds.refresh();
  }

  // --------------------------------------------------------------------------
  // Action click + column reorder outputs
  // --------------------------------------------------------------------------

  private handleActionButtonClick(payload: RowActionPayload): void {
    // Already running for this row: ignore the click outright. The button is disabled, but a
    // double-click can land before React repaints, and a duplicated delete is unrecoverable.
    if (this.busyActionKey?.startsWith(`${payload.dataSetRecordId}::`)) return;
    this.markActionBusy(payload.dataSetRecordId, payload.actionKey);

    this.selectedRecordId = payload.entityUniqueIdentifierValue ?? payload.dataSetRecordId;
    this.clickedActionKey = payload.actionKey;
    this.clickedActionLabel = payload.actionLabel ?? "";
    this.clickedActionPayload = JSON.stringify(payload);
    // Every column of the clicked row, as JSON, so a handler can read any field without the
    // row having to be selected. Values come from the projected row (the display text) plus
    // the raw values, which keeps numbers and dates usable rather than pre-formatted.
    this.selectedActionRow = this.buildSelectedActionRow(payload.dataSetRecordId);
    try {
      this.selectedActionRowJson = this.selectedActionRow
        ? JSON.stringify(this.selectedActionRow)
        : "";
    } catch {
      this.selectedActionRowJson = "";
    }
    this.emitAfterOutputs("onRowAction");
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
    this.emitAfterOutputs("onColumnOrderChange");
  }

  /**
   * Locks a row's action buttons while its OnRowAction runs, showing a spinner on the button
   * that was clicked.
   *
   * PCF gives no completion callback for an event — `raiseEvent` is fire-and-forget, and the
   * Power Fx handler may be async (Patch, a flow, a Navigate that never returns). So the busy
   * state is released on whichever of these happens first:
   *   1. the items dataset delivers a settled load (the usual end of a Patch/Remove+Refresh),
   *   2. `ACTION_BUSY_TIMEOUT_MS` elapses, so a handler that changes no data — Navigate, a
   *      notification — can never strand the button in a disabled state.
   */
  private markActionBusy(dataSetRecordId: string, actionKey: string): void {
    this.busyActionKey = `${dataSetRecordId}::${actionKey}`;
    if (this.actionBusyTimer != null) window.clearTimeout(this.actionBusyTimer);
    this.actionBusyTimer = window.setTimeout(() => {
      this.actionBusyTimer = null;
      this.clearActionBusy();
    }, ACTION_BUSY_TIMEOUT_MS);
  }

  private clearActionBusy(): void {
    if (this.busyActionKey === null) return;
    this.busyActionKey = null;
    if (this.actionBusyTimer != null) {
      window.clearTimeout(this.actionBusyTimer);
      this.actionBusyTimer = null;
    }
    this.notifyOutputChanged();
  }

  /** Records the user's new width for a column and raises onColumnExpand. */
  private handleColumnResizeEnd(columnKey: string, width: number): void {
    const col = this.currentColumns.find((c) => c.key === columnKey);
    this.expandedColumnLogicalName =
      col && col.type === "action" ? col.actionGroupId ?? col.key : columnKey;
    this.expandedColumnWidth = Math.round(width);
    this.emitAfterOutputs("onColumnExpand");
  }

  /**
   * Every column of one row as a plain object, keyed by logical name. Returned through the
   * `Object` output so a formula reads `Self.SelectedActionRow.cr8fd_firstname` directly —
   * Object is the only non-scalar output type the framework offers, and it is output-only.
   *
   * A primitive raw value is passed through (numbers stay numbers, dates stay dates); an
   * object-shaped value — a lookup reference — is replaced by its display text, which is what
   * a formula can actually use.
   */
  private buildSelectedActionRow(dataSetRecordId: string): Record<string, unknown> | undefined {
    const row = (this.cachedRows ?? []).find((r) => r.dataSetRecordId === dataSetRecordId);
    if (!row) return undefined;
    const payload: Record<string, unknown> = {};
    for (const col of this.allDataColumns) {
      const raw = row.recordValues?.[col.key];
      payload[col.key] =
        raw == null || typeof raw === "object" ? row.values[col.key] ?? "" : raw;
    }
    payload.dataSetRecordId = row.dataSetRecordId;
    if (row.entityUniqueIdentifierValue != null) {
      payload.entityUniqueIdentifierValue = row.entityUniqueIdentifierValue;
    }
    return payload;
  }

  /**
   * Publishes the new output values and raises `eventName` only once the platform has read
   * them back through getOutputs.
   *
   * Raising the event immediately after notifyOutputChanged is the cause of the
   * "first click does nothing, second click fires the first click's event" bug: the host
   * runs the handler before it has pulled the new outputs, so OnRowAction sees the PREVIOUS
   * values (blank on the very first click, which is the error the maker hits reading
   * ClickedActionLabel). Deferring to the next tick after getOutputs guarantees the handler
   * observes the values belonging to the click that triggered it.
   */
  private emitAfterOutputs(eventName: string): void {
    this.pendingEvents.push(eventName);
    this.notifyOutputChanged();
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
    // The host has now taken the current values; anything queued by emitAfterOutputs can
    // safely fire. setTimeout(0) lets this return first, so the handler runs against outputs
    // the platform has already committed.
    if (this.pendingEvents.length > 0) {
      const queued = this.pendingEvents.slice();
      this.pendingEvents.length = 0;
      window.setTimeout(() => {
        for (const name of queued) this.raiseEvent(name);
      }, 0);
    }
    return {
      SelectedRecordId: this.selectedRecordId,
      ClickedActionKey: this.clickedActionKey,
      ClickedActionLabel: this.clickedActionLabel,
      ClickedActionPayload: this.clickedActionPayload,
      SelectedActionRow: this.selectedActionRow,
      SelectedActionRowJson: this.selectedActionRowJson,
      MovedColumnLogicalName: this.movedColumnLogicalName,
      MovedColumnIndex: this.movedColumnIndex,
      ExpandedColumnLogicalName: this.expandedColumnLogicalName,
      ExpandedColumnWidth: this.expandedColumnWidth,
    };
  }

  public destroy(): void {
    if (this.minSkeletonTimer != null) {
      window.clearTimeout(this.minSkeletonTimer);
      this.minSkeletonTimer = null;
    }
    if (this.actionBusyTimer != null) {
      window.clearTimeout(this.actionBusyTimer);
      this.actionBusyTimer = null;
    }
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

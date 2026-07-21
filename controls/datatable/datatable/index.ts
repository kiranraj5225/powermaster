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
  widthPx:       ["widthpx", "columnwidth", "width"],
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
  return record.getValue(fieldLogical);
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

function parseActionConfig(dataset: DataSet): ActionGroupSpec[] {
  if (!dataset?.sortedRecordIds || dataset.sortedRecordIds.length === 0) return [];
  const fieldIndex = buildAliasIndex(dataset, ACTION_FIELD_ALIASES);
  const groups = new Map<string, ActionGroupSpec>();

  for (const recordId of dataset.sortedRecordIds) {
    const record = dataset.records[recordId];
    if (!record) continue;

    const groupId = readFieldAsString(record, fieldIndex.groupId) ?? "actions";
    const button: ActionButtonConfig = {
      key: readFieldAsString(record, fieldIndex.key) ?? recordId,
      label: readFieldAsString(record, fieldIndex.label),
      icon: readFieldAsString(record, fieldIndex.icon),
      variant: readFieldAsString(record, fieldIndex.variant) as ActionButtonConfig["variant"],
      size: readFieldAsString(record, fieldIndex.size) as ActionButtonConfig["size"],
      radius: readFieldAsString(record, fieldIndex.radius) as ActionButtonConfig["radius"],
      color: readFieldAsString(record, fieldIndex.color),
      tooltip: readFieldAsString(record, fieldIndex.tooltip),
      visibleWhen: compileRule(readFieldAsString(record, fieldIndex.visibleWhen)),
      enabledWhen: compileRule(readFieldAsString(record, fieldIndex.enabledWhen)),
      actionOrder: readFieldAsNumber(record, fieldIndex.actionOrder),
    };

    let group = groups.get(groupId);
    if (!group) {
      group = {
        groupId,
        groupOrder: readFieldAsNumber(record, fieldIndex.groupOrder) ?? 0,
        groupLabel: readFieldAsString(record, fieldIndex.groupLabel),
        insertIndex: readFieldAsNumber(record, fieldIndex.insertIndex),
        overflow: readFieldAsString(record, fieldIndex.overflow),
        widthPx: readFieldAsNumber(record, fieldIndex.widthPx),
        buttons: [],
      };
      groups.set(groupId, group);
    } else {
      // Group-level fields can be supplied on any row; keep first non-null.
      group.groupLabel ??= readFieldAsString(record, fieldIndex.groupLabel);
      group.insertIndex ??= readFieldAsNumber(record, fieldIndex.insertIndex);
      group.overflow ??= readFieldAsString(record, fieldIndex.overflow);
      group.widthPx ??= readFieldAsNumber(record, fieldIndex.widthPx);
      const go = readFieldAsNumber(record, fieldIndex.groupOrder);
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
}

// Stops a runaway walk if the host keeps yielding pages.
const EXPORT_MAX_PAGES = 500;
const EXPORT_MAX_ROWS = 100000;

interface ColumnConfigRules {
  /** Column key to target position, driving the rendered order. */
  order: Map<string, number>;
  /** Columns to render, in index order. Only meaningful when hasVisibleField is true. */
  visibleOrder: string[];
  /** Columns to export, in index order. */
  exportOrder: string[];
  /**
   * Whether the config carries a `visible` field. Both flags are optional, and it is their
   * presence that arms the filter: with no such column every listed column is kept, which
   * preserves the sparse ordering behaviour for configs written before the flags existed.
   */
  hasVisibleField: boolean;
  hasExportableField: boolean;
}

function parseColumnConfig(dataset: DataSet): ColumnConfigRules {
  const rules: ColumnConfigRules = {
    order: new Map<string, number>(),
    visibleOrder: [],
    exportOrder: [],
    hasVisibleField: false,
    hasExportableField: false,
  };
  if (!dataset?.sortedRecordIds || dataset.sortedRecordIds.length === 0) return rules;

  const fieldIndex = buildAliasIndex(dataset, ORDER_FIELD_ALIASES);
  rules.hasVisibleField = fieldIndex.visible != null;
  rules.hasExportableField = fieldIndex.exportable != null;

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

    const isVisible = !rules.hasVisibleField || readFieldAsBoolean(record, fieldIndex.visible);
    if (isVisible) visible.push({ logical, index: sortAt });

    // `exportable` overrides visibility for the workbook; without it, export mirrors what
    // is on screen, so hiding a column also drops it from the file.
    const isExportable = rules.hasExportableField
      ? readFieldAsBoolean(record, fieldIndex.exportable)
      : isVisible;
    if (isExportable) exportable.push({ logical, index: sortAt });
  }

  visible.sort((a, b) => a.index - b.index);
  exportable.sort((a, b) => a.index - b.index);
  rules.visibleOrder = visible.map((e) => e.logical);
  rules.exportOrder = exportable.map((e) => e.logical);
  return rules;
}

/**
 * Drops data columns the config marks as not visible. Action columns are configured through
 * actionConfig, not here, so they are never filtered out by a columnConfig omission.
 */
function applyColumnVisibility(columns: TableColumn[], rules: ColumnConfigRules): TableColumn[] {
  if (!rules.hasVisibleField) return columns;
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
  private firstLoadWaits = 0;
  // Running count of requests handed to the host, reported by the diagnostics log.
  private datasetRequestCount = 0;
  private requestIssuedAt = 0;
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
    visibleOrder: [],
    exportOrder: [],
    hasVisibleField: false,
    hasExportableField: false,
  };
  private cachedOrderKey = "";
  // The column set the stable handlers below close over.
  private currentColumns: TableColumn[] = [];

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
    // quiet for a beat after the request went out is finished.
    const quietSinceRequest =
      this.requestIssuedAt > 0 && Date.now() - this.requestIssuedAt > SETTLE_IDLE_MS;
    const hostFinished =
      !itemsDs.loading &&
      (this.pendingSkeletonAction === null || this.loadStarted || quietSinceRequest);
    if (recordsMoved || hostFinished) {
      this.settleLoad(itemsDs);
    }
    // Otherwise a load is pending and nothing has moved yet: hold the skeleton and defer
    // the verdict, so a page boundary is never judged against records that have not had a
    // chance to change.

    const orderRules = this.getOrderRules(columnConfigDs);
    const dataColumns = applyColumnVisibility(this.buildDataColumns(itemsDs), orderRules);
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
    this.logDiagnostic(`${label}: field mapping`, {
      availableColumns: (dataset.columns ?? []).map((c) =>
        c.displayName && c.displayName !== c.name ? `${c.name} (${c.displayName})` : c.name,
      ),
      resolved: index,
      unresolved,
    });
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
    this.logDiagnostic("projected rows", {
      rows: rows.length,
      columns: dataColumns.length,
      cellReads: rows.length * dataColumns.length * 2,
      durationMs: Date.now() - startedAt,
    });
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

    this.logDiagnostic(`settled: ${completedAction ?? "initial"}`, {
      apiCallCount: this.datasetRequestCount,
      // Wall time from issuing the request to the skeleton coming down. Compare against the
      // network timing: a large gap is client-side work, not the fetch.
      elapsedMs: this.requestIssuedAt ? Date.now() - this.requestIssuedAt : null,
      page: this.currentPage,
      recordsReturned: dataset.sortedRecordIds.length,
      pageSize: dataset.paging?.pageSize,
      hostHasNextPage: dataset.paging?.hasNextPage,
      totalResultCount: dataset.paging?.totalResultCount,
    });

    this.evaluatePagingBoundary(dataset, completedAction);

    // An export drives its own page walk off the back of each settled load. This runs
    // after the boundary check so canGoNext reflects the page that just arrived.
    if (this.exportRun) this.advanceExport(dataset);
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
    const dataColumns = this.currentColumns.filter((c) => c.type === "data");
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
    };

    this.logDiagnostic("export: started", {
      columns: columns.map((c) => c.key),
      fromPage: this.currentPage,
    });

    // Walk from the top so the workbook holds the whole set in query order.
    this.beginSkeletonAction("refresh");
    this.currentPage = 1;
    ds.paging?.reset();
    this.countRequest("request: export → reset + refresh");
    ds.refresh();
  }

  /**
   * Drains the page currently in the dataset into the run, then either asks for the next
   * page or finishes. Called once per settled load while an export is active.
   */
  private advanceExport(dataset: DataSet): void {
    const run = this.exportRun;
    if (!run) return;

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

    const exhausted =
      added === 0 ||
      !this.canGoNext(dataset) ||
      run.pagesVisited >= EXPORT_MAX_PAGES ||
      run.rows.length >= EXPORT_MAX_ROWS;

    this.logDiagnostic("export: page drained", {
      page: run.pagesVisited,
      added,
      total: run.rows.length,
      exhausted,
    });

    if (!exhausted && dataset.paging) {
      this.beginSkeletonAction("next");
      this.pendingPageTarget = this.currentPage + 1;
      this.countRequest("request: export next page → loadNextPage", { page: run.pagesVisited + 1 });
      dataset.paging.loadNextPage(true);
      return;
    }

    this.finishExport(dataset);
  }

  private finishExport(dataset: DataSet): void {
    const run = this.exportRun;
    if (!run) return;
    this.exportRun = null;

    const truncated = run.pagesVisited >= EXPORT_MAX_PAGES || run.rows.length >= EXPORT_MAX_ROWS;
    const name = (this.context.parameters.exportFileName.raw ?? "").trim() || "export";
    const fileName = name.toLowerCase().endsWith(".xlsx") ? name : `${name}.xlsx`;

    try {
      downloadBlob(buildXlsx(run.columns, run.rows, name), fileName);
      this.logDiagnostic("export: complete", {
        rows: run.rows.length,
        columns: run.columns.length,
        pages: run.pagesVisited,
        truncated,
        elapsedMs: Date.now() - run.startedAt,
      });
    } catch (err) {
      this.logDiagnostic("export: failed", { error: String(err) });
    }

    // The walk left the table on the last page. Always return to the first page rather
    // than stranding the user wherever the export happened to stop.
    this.beginSkeletonAction("refresh");
    this.currentPage = 1;
    this.reachedEnd = false;
    dataset.paging?.reset();
    this.countRequest("request: export finished → reset + refresh");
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
   * Counts a request handed to the host and reports it. Every dataset call goes through
   * here so the diagnostics log is a true count of round trips.
   */
  private countRequest(event: string, detail: Record<string, unknown> = {}): void {
    this.datasetRequestCount += 1;
    this.requestIssuedAt = Date.now();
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
          this.countRequest("request: recover empty page → loadPreviousPage");
          dataset.paging.loadPreviousPage(true);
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
      loadedCount: dataset.sortedRecordIds.length,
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
    ds.paging.reset();
    // reset() + refresh() is a single round trip: reset only restages the query.
    this.countRequest("request: pageSize → reset + refresh", { pageSize: size });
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
    // loadOnlyNewPage = true: without it the host returns the whole accumulated
    // page range, so each page grows the payload instead of replacing it.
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
    ds.paging.loadPreviousPage(true);
  }

  private refresh(): void {
    const ds = this.context.parameters.items;
    this.beginSkeletonAction("refresh");
    this.currentPage = 1;
    ds.paging?.reset();
    this.countRequest("request: refresh → reset + refresh");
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
    if (ds.paging) (ds.paging as unknown as { reset?: () => void }).reset?.();
    this.countRequest("request: sort → reset + refresh", {
      sorts: sorting.map((s) => `${s.name} ${s.sortDirection === 1 ? "desc" : "asc"}`),
    });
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
  }
}

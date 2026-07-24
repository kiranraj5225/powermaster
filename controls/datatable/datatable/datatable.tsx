import * as React from "react";
import {
  flexRender,
  getCoreRowModel,
  useReactTable,
  type ColumnDef,
} from "@tanstack/react-table";
import * as RadixIcons from "@radix-ui/react-icons";

// ============================================================================
// Public types — mirrored on the host adapter (index.ts) side.
// ============================================================================

export type SortDirection = "asc" | "desc";

export interface ActiveSort {
  key: string;
  direction: SortDirection;
}

export interface ActionButtonConfig {
  key: string;
  label?: string;
  icon?: string;
  variant?: "solid" | "soft" | "classic" | "surface" | "outline" | "ghost";
  size?: "1" | "2" | "3" | "4";
  radius?: "none" | "small" | "medium" | "large" | "full";
  color?: string;
  tooltip?: string;
  visibleWhen?: (row: Record<string, unknown>) => boolean;
  enabledWhen?: (row: Record<string, unknown>) => boolean;
  actionOrder?: number;
  /** Per-button overrides in pixels. Fall back to the `size` preset when unset. */
  iconSize?: number;
  buttonWidth?: number;
  buttonHeight?: number;
}

export interface TableColumn {
  key: string;
  label: string;
  sortable: boolean;
  searchable: boolean;
  type: "data" | "action";
  dataType: string;
  dataSetColumnAlias?: string;
  sourceKey?: string;
  actionGroupId?: string;
  buttons?: ActionButtonConfig[];
  widthPx?: number;
}

export interface TableRow {
  id: string;
  values: Record<string, string>;
  dataSetRecordId: string;
  recordValues: Record<string, unknown>;
  entityUniqueIdentifierLogicalColumnName?: string;
  entityUniqueIdentifierValue?: string;
}

export interface ColumnOrderChangePayload {
  movedColumnKey: string;
  movedColumnIndex: number;
  columnOrder: string[];
  logicalOrder: string[];
}

export interface RowActionPayload {
  actionGroupId?: string;
  actionKey: string;
  actionLabel?: string;
  sourceColumnKey: string;
  rowId: string;
  dataSetRecordId: string;
  entityUniqueIdentifierLogicalColumnName?: string;
  entityUniqueIdentifierValue?: string;
  rowValues: Record<string, string>;
  recordValues: Record<string, unknown>;
}

/**
 * Sections of the table that `tableStyles` can restyle. Each block is merged over the
 * built-in look, so an override only has to name the properties it wants to change.
 */
export const STYLE_SECTIONS = [
  "root",
  "toolbar",
  "header",
  "row",
  "body",
  "footer",
  // Hover and selection are pseudo-states, so these two are emitted as CSS rules rather
  // than merged into an inline style object.
  "rowHover",
  "rowSelected",
] as const;

export type SectionStyles = Partial<Record<(typeof STYLE_SECTIONS)[number], React.CSSProperties>>;

export type SelectionMode = "None" | "Single" | "Multiple";

export type SkeletonAction =
  | "search"
  | "refresh"
  | "next"
  | "previous"
  | "pageSize"
  | null;

export interface DatatableProps {
  columns: TableColumn[];
  rows: TableRow[];
  enableSearch: boolean;
  enableRefresh: boolean;
  enableColumnResize: boolean;
  searchValue: string;
  onSearchChange: (value: string) => void;
  onRefresh: () => void;
  loading: boolean;
  initialLoad: boolean;
  pendingSkeletonAction: SkeletonAction;
  paging: {
    pageNumber: number;
    pageSize: number;
    totalCount: number;
    totalCountKnown: boolean;
    /** Current page's record count — footer "Showing". */
    loadedCount: number;
    /** Unique records loaded in memory for the whole query so far — footer "Loaded". */
    loadedInMemoryCount: number;
    hasNext: boolean;
    hasPrevious: boolean;
  };
  pageSizeOptions: number[];
  onNextPage: () => void;
  onPreviousPage: () => void;
  onPageSizeChange: (size: number) => void;
  activeSorts: ActiveSort[];
  onToggleSort: (columnKey: string) => void;
  initialColumnOrder?: string[];
  onColumnOrderChange?: (payload: ColumnOrderChangePayload) => void;
  onActionClick: (payload: RowActionPayload) => void;
  containerHeight?: number;
  containerWidth?: number;
  progressBarColor?: string;
  sectionStyles?: SectionStyles;
  selectionMode?: SelectionMode;
  selectedRecordIds?: string[];
  onSelectionChange?: (recordIds: string[]) => void;
  enableExport?: boolean;
  exporting?: boolean;
  onExport?: () => void;
}

// ============================================================================
// Radix icon resolver — string-driven so makers can configure icons by name.
// ============================================================================

const RADIX_ICON_INDEX: Record<string, React.ComponentType<{ width?: number; height?: number }>> = (() => {
  const map: Record<string, React.ComponentType<{ width?: number; height?: number }>> = {};
  for (const [exportName, value] of Object.entries(RadixIcons as Record<string, unknown>)) {
    if (!exportName.endsWith("Icon")) continue;
    if (typeof value !== "function" && typeof value !== "object") continue;
    const normalized = exportName.replace(/Icon$/, "").toLowerCase().replace(/[^a-z0-9]/g, "");
    map[normalized] = value as React.ComponentType<{ width?: number; height?: number }>;
  }
  return map;
})();

const ICON_ALIASES: Record<string, string> = {
  approve: "check",
  reject: "cross2",
  more: "dotshorizontal",
  edit: "pencil1",
  delete: "trash",
  view: "eyeopen",
  upload: "upload",
  info: "infocircled",
};

function resolveIcon(name: string | undefined): React.ComponentType<{ width?: number; height?: number }> | null {
  if (!name) return null;
  const normalized = name.toLowerCase().replace(/[^a-z0-9]/g, "");
  // The index is keyed with the `Icon` suffix stripped, so the full Radix export name —
  // `EyeOpenIcon`, the form the docs and the Radix site both use — has to be trimmed to
  // match. Without this only the bare `EyeOpen` spelling resolved.
  const withoutSuffix = normalized.endsWith("icon") ? normalized.slice(0, -4) : normalized;
  const aliased = ICON_ALIASES[withoutSuffix] ?? ICON_ALIASES[normalized] ?? withoutSuffix;
  return (
    RADIX_ICON_INDEX[aliased] ??
    RADIX_ICON_INDEX[withoutSuffix] ??
    RADIX_ICON_INDEX[normalized] ??
    null
  );
}

// ============================================================================
// Color palette — semantic color tokens mapped to background/foreground/border.
// Mirrors the Radix Themes vocabulary (variant/size/radius/color) without taking
// the dependency; see README for why Radix Themes itself cannot be bundled here.
// ============================================================================

interface Palette {
  bg: string;
  bgHover: string;
  fg: string;
  border: string;
}

const PALETTES: Record<string, Palette> = {
  blue: { bg: "#2563eb", bgHover: "#1d4ed8", fg: "#ffffff", border: "#1d4ed8" },
  green: { bg: "#16a34a", bgHover: "#15803d", fg: "#ffffff", border: "#15803d" },
  grass: { bg: "#16a34a", bgHover: "#15803d", fg: "#ffffff", border: "#15803d" },
  red: { bg: "#dc2626", bgHover: "#b91c1c", fg: "#ffffff", border: "#b91c1c" },
  crimson: { bg: "#dc2626", bgHover: "#b91c1c", fg: "#ffffff", border: "#b91c1c" },
  gray: { bg: "#475569", bgHover: "#334155", fg: "#ffffff", border: "#334155" },
  slate: { bg: "#475569", bgHover: "#334155", fg: "#ffffff", border: "#334155" },
  amber: { bg: "#d97706", bgHover: "#b45309", fg: "#ffffff", border: "#b45309" },
  violet: { bg: "#7c3aed", bgHover: "#6d28d9", fg: "#ffffff", border: "#6d28d9" },
};

function paletteFor(color: string | undefined): Palette {
  if (!color) return PALETTES.blue;
  const k = color.toLowerCase();
  return PALETTES[k] ?? PALETTES.blue;
}

const RADIUS_PX: Record<NonNullable<ActionButtonConfig["radius"]>, string> = {
  none: "0",
  small: "4px",
  medium: "8px",
  large: "12px",
  full: "9999px",
};

const SIZE_SPEC: Record<NonNullable<ActionButtonConfig["size"]>, { padY: string; padX: string; font: string; icon: number; minH: string }> = {
  "1": { padY: "4px", padX: "10px", font: "12px", icon: 14, minH: "24px" },
  "2": { padY: "6px", padX: "14px", font: "13px", icon: 16, minH: "30px" },
  "3": { padY: "8px", padX: "18px", font: "14px", icon: 18, minH: "34px" },
  "4": { padY: "10px", padX: "22px", font: "15px", icon: 20, minH: "40px" },
};

// ============================================================================
// Inline styles — Segoe UI, light theme, white card, sticky headers.
// ============================================================================

const FONT_STACK = `"Segoe UI", -apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif`;

// Widest a column grows on its own before its text is trimmed to an ellipsis. A column
// the user has resized truncates at its own width instead.
const DEFAULT_MAX_CELL_WIDTH_PX = 320;

const PROGRESS_BAR_HEIGHT_PX = 3;
const DEFAULT_PROGRESS_COLOR = "#2563eb";

const styles: Record<string, React.CSSProperties> = {
  root: {
    fontFamily: FONT_STACK,
    color: "#1f2937",
    background: "#ffffff",
    border: "1px solid #e5e7eb",
    borderRadius: "10px",
    boxShadow: "0 1px 2px rgba(15,23,42,0.04), 0 1px 3px rgba(15,23,42,0.06)",
    overflow: "hidden",
    display: "flex",
    flexDirection: "column",
    width: "100%",
    height: "100%",
    boxSizing: "border-box",
  },
  toolbar: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
    padding: "10px 14px",
    borderBottom: "1px solid #e5e7eb",
    background: "#ffffff",
  },
  searchWrap: {
    display: "flex",
    alignItems: "center",
    gap: "6px",
    flex: "1 1 auto",
    minWidth: 0,
    padding: "6px 10px",
    border: "1px solid #d1d5db",
    borderRadius: "8px",
    background: "#f9fafb",
  },
  searchInput: {
    border: "none",
    outline: "none",
    background: "transparent",
    flex: "1 1 auto",
    fontSize: "13px",
    color: "#111827",
    fontFamily: FONT_STACK,
    minWidth: 0,
  },
  iconButton: {
    border: "1px solid #d1d5db",
    background: "#ffffff",
    color: "#374151",
    borderRadius: "8px",
    padding: "6px 8px",
    cursor: "pointer",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    fontFamily: FONT_STACK,
    fontSize: "12px",
  },
  tableScroll: {
    flex: "1 1 auto",
    overflow: "auto",
    minHeight: 0,
  },
  table: {
    width: "100%",
    borderCollapse: "separate",
    borderSpacing: 0,
    fontSize: "13px",
  },
  th: {
    position: "sticky",
    top: 0,
    zIndex: 1,
    background: "#f8fafc",
    borderBottom: "1px solid #e5e7eb",
    borderRight: "1px solid #e5e7eb",
    padding: "10px 12px",
    textAlign: "left",
    fontWeight: 600,
    color: "#334155",
    boxShadow: "0 1px 0 rgba(15,23,42,0.04)",
    whiteSpace: "nowrap",
    userSelect: "none",
    maxWidth: `${DEFAULT_MAX_CELL_WIDTH_PX}px`,
    overflow: "hidden",
    textOverflow: "ellipsis",
    // NB: also acts as the positioning parent for the resize handle.
  },
  thLast: {
    borderRight: "none",
  },
  skeletonBlock: {
    display: "inline-block",
    height: "14px",
    background: "linear-gradient(90deg, #f1f5f9 25%, #e2e8f0 37%, #f1f5f9 63%)",
    backgroundSize: "400% 100%",
    borderRadius: "4px",
  },
  resizeHandle: {
    position: "absolute",
    top: 0,
    right: 0,
    height: "100%",
    width: "6px",
    cursor: "col-resize",
    userSelect: "none",
    zIndex: 2,
  },
  resizeHandleActive: {
    background: "#3b82f633",
  },
  td: {
    padding: "10px 12px",
    borderBottom: "1px solid #f1f5f9",
    color: "#1f2937",
    verticalAlign: "middle",
    whiteSpace: "nowrap",
    // Long values are clipped to an ellipsis instead of stretching the column; the
    // full text stays reachable through the cell's title tooltip.
    maxWidth: `${DEFAULT_MAX_CELL_WIDTH_PX}px`,
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  // Action cells keep their intrinsic width so buttons are never clipped.
  tdAction: {
    padding: "10px 12px",
    borderBottom: "1px solid #f1f5f9",
    color: "#1f2937",
    verticalAlign: "middle",
    whiteSpace: "nowrap",
  },
  footer: {
    display: "flex",
    alignItems: "center",
    gap: "10px",
    padding: "10px 14px",
    borderTop: "1px solid #e5e7eb",
    background: "#ffffff",
    fontSize: "12px",
    color: "#475569",
    flexWrap: "wrap",
  },
  // Selection gutter: fixed and narrow so it never competes with the data columns.
  selectCell: {
    width: "38px",
    minWidth: "38px",
    maxWidth: "38px",
    textAlign: "center",
    paddingLeft: "8px",
    paddingRight: "8px",
    cursor: "default",
  },
  spacer: { flex: "1 1 auto" },
  select: {
    border: "1px solid #d1d5db",
    borderRadius: "6px",
    padding: "4px 6px",
    fontSize: "12px",
    fontFamily: FONT_STACK,
    color: "#1f2937",
    background: "#ffffff",
  },
  sortBadge: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    minWidth: "16px",
    height: "16px",
    borderRadius: "9999px",
    background: "#2563eb",
    color: "#ffffff",
    fontSize: "10px",
    fontWeight: 600,
    padding: "0 4px",
    marginLeft: "6px",
  },
  dragHandle: {
    border: "none",
    background: "transparent",
    color: "#94a3b8",
    cursor: "grab",
    padding: "0 4px",
    fontSize: "12px",
    lineHeight: 1,
  },
  dropTargetTh: {
    boxShadow: "inset 0 -2px 0 #3b82f6",
    background: "#eff6ff",
  },
  draggingTh: {
    opacity: 0.6,
  },
  skeletonRow: {
    height: "16px",
    background: "linear-gradient(90deg, #f1f5f9 25%, #e2e8f0 37%, #f1f5f9 63%)",
    backgroundSize: "400% 100%",
    borderRadius: "4px",
  },
  emptyRow: {
    padding: "32px 16px",
    textAlign: "center",
    color: "#64748b",
  },
  progressTrack: {
    position: "relative",
    height: `${PROGRESS_BAR_HEIGHT_PX}px`,
    width: "100%",
    overflow: "hidden",
    flex: "0 0 auto",
  },
};

// Row state classes. Hover and selection cannot be inline styles — they are pseudo-state
// and would need a re-render per mouse move — so they ship as a stylesheet instead.
const ROW_CLASS = "pm-dt-row";
const ROW_SELECTED_CLASS = "pm-dt-row--selected";
const ROW_SELECTABLE_CLASS = "pm-dt-row--selectable";

const DEFAULT_ROW_HOVER_BG = "#f1f5f9";
const DEFAULT_ROW_SELECTED_BG = "#dbeafe";
const DEFAULT_ROW_SELECTED_HOVER_BG = "#bfdbfe";

/** camelCase -> kebab-case, for properties going into a real stylesheet. */
function toKebabCase(property: string): string {
  return property.replace(/[A-Z]/g, (chr) => `-${chr.toLowerCase()}`);
}

function declarations(style: React.CSSProperties | undefined): string {
  if (!style) return "";
  return Object.entries(style)
    .filter(([, value]) => value != null && value !== "")
    .map(([prop, value]) => `${toKebabCase(prop)}:${String(value)} !important;`)
    .join("");
}

/**
 * Builds the row-state stylesheet. The declarations carry `!important` because the cells
 * they target also hold inline styles from the `body` override, which would otherwise win
 * regardless of specificity.
 */
function rowStateCss(sx: SectionStyles): string {
  const hover = declarations(sx.rowHover) || `background:${DEFAULT_ROW_HOVER_BG} !important;`;
  const selected =
    declarations(sx.rowSelected) || `background:${DEFAULT_ROW_SELECTED_BG} !important;`;
  // Only synthesise a selected-hover shade when the caller has not styled selection; a
  // custom selected colour should stay put under the cursor rather than be guessed at.
  const selectedHover = sx.rowSelected
    ? selected
    : `background:${DEFAULT_ROW_SELECTED_HOVER_BG} !important;`;

  return [
    `.${ROW_SELECTABLE_CLASS}{cursor:pointer;}`,
    `.${ROW_CLASS}:hover>td{${hover}}`,
    `.${ROW_SELECTED_CLASS}>td{${selected}}`,
    `.${ROW_SELECTED_CLASS}:hover>td{${selectedHover}}`,
  ].join("");
}

const PROGRESS_KEYFRAMES = `
@keyframes pm-datatable-progress {
  0%   { left: -40%; width: 40%; }
  50%  { left: 25%;  width: 55%; }
  100% { left: 100%; width: 40%; }
}`;

/**
 * Indeterminate loading bar shown above the table header. The track stays in the layout
 * at all times so the header never shifts as loading starts and stops; only the moving
 * indicator is toggled.
 */
function ProgressBar({ active, color }: { active: boolean; color: string }): React.ReactElement {
  return (
    <div
      style={{ ...styles.progressTrack, background: active ? `${color}22` : "transparent" }}
      role="progressbar"
      aria-hidden={!active}
      aria-busy={active}
    >
      <style>{PROGRESS_KEYFRAMES}</style>
      {active ? (
        <div
          style={{
            position: "absolute",
            top: 0,
            height: "100%",
            background: color,
            borderRadius: "2px",
            animation: "pm-datatable-progress 1.1s ease-in-out infinite",
          }}
        />
      ) : null}
    </div>
  );
}

// ============================================================================
// Action button — supports text, icon, icon+label across variants/colors.
// ============================================================================

interface ActionButtonProps {
  config: ActionButtonConfig;
  row: TableRow;
  onClick: (config: ActionButtonConfig, row: TableRow) => void;
}

function ActionButton({ config, row, onClick }: ActionButtonProps): React.ReactElement | null {
  const visible = config.visibleWhen ? config.visibleWhen(row.recordValues) : true;
  if (!visible) return null;

  const enabled = config.enabledWhen ? config.enabledWhen(row.recordValues) : true;
  const Icon = resolveIcon(config.icon);
  const palette = paletteFor(config.color);
  const variant = config.variant ?? "solid";
  const size = (config.size && SIZE_SPEC[config.size] ? config.size : "3") as NonNullable<ActionButtonConfig["size"]>;
  const radius = config.radius ?? "full";
  const sizeSpec = SIZE_SPEC[size];

  let bg = palette.bg;
  let fg = palette.fg;
  let border = `1px solid ${palette.border}`;

  if (variant === "soft") {
    bg = palette.bg + "22";
    fg = palette.bg;
    border = "1px solid transparent";
  } else if (variant === "outline") {
    bg = "transparent";
    fg = palette.bg;
    border = `1px solid ${palette.bg}`;
  } else if (variant === "ghost") {
    bg = "transparent";
    fg = palette.bg;
    border = "1px solid transparent";
  } else if (variant === "surface") {
    bg = "#ffffff";
    fg = palette.bg;
    border = `1px solid ${palette.bg}55`;
  } else if (variant === "classic") {
    border = `1px solid ${palette.border}`;
  }

  // Per-button pixel overrides win over the size preset when supplied.
  const iconPx = config.iconSize && config.iconSize > 0 ? config.iconSize : sizeSpec.icon;

  const buttonStyle: React.CSSProperties = {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    gap: "8px",
    padding: `${sizeSpec.padY} ${sizeSpec.padX}`,
    minHeight: sizeSpec.minH,
    lineHeight: 1.2,
    fontSize: sizeSpec.font,
    fontFamily: FONT_STACK,
    fontWeight: 500,
    border,
    background: bg,
    color: fg,
    borderRadius: RADIUS_PX[radius],
    cursor: enabled ? "pointer" : "not-allowed",
    opacity: enabled ? 1 : 0.5,
    whiteSpace: "nowrap",
    ...(config.buttonWidth && config.buttonWidth > 0
      ? { width: `${config.buttonWidth}px`, padding: `${sizeSpec.padY} 0` }
      : {}),
    ...(config.buttonHeight && config.buttonHeight > 0
      ? { height: `${config.buttonHeight}px`, minHeight: `${config.buttonHeight}px` }
      : {}),
  };

  const hasLabel = typeof config.label === "string" && config.label.length > 0;
  const iconOnly = !!Icon && !hasLabel;

  return (
    <button
      type="button"
      style={buttonStyle}
      title={config.tooltip ?? config.label ?? config.key}
      disabled={!enabled}
      onClick={() => onClick(config, row)}
      aria-label={config.label ?? config.key}
    >
      {Icon ? <Icon width={iconPx} height={iconPx} /> : null}
      {hasLabel && !iconOnly ? (
        <span style={{ display: "inline-block" }}>{config.label}</span>
      ) : null}
    </button>
  );
}

// ============================================================================
// Cell renderer — data columns render `values[key]`, action columns render buttons.
// ============================================================================

function renderCell(
  column: TableColumn,
  row: TableRow,
  onActionClick: (payload: RowActionPayload) => void,
): React.ReactNode {
  if (column.type === "action") {
    const buttons = (column.buttons ?? []).slice().sort((a, b) => (a.actionOrder ?? 0) - (b.actionOrder ?? 0));
    return (
      <div style={{ display: "inline-flex", gap: "6px", flexWrap: "nowrap" }}>
        {buttons.map((btn) => (
          <ActionButton
            key={btn.key}
            config={btn}
            row={row}
            onClick={(cfg, r) =>
              onActionClick({
                actionGroupId: column.actionGroupId,
                actionKey: cfg.key,
                actionLabel: cfg.label,
                sourceColumnKey: column.key,
                rowId: r.id,
                dataSetRecordId: r.dataSetRecordId,
                entityUniqueIdentifierLogicalColumnName: r.entityUniqueIdentifierLogicalColumnName,
                entityUniqueIdentifierValue: r.entityUniqueIdentifierValue,
                rowValues: r.values,
                recordValues: r.recordValues,
              })
            }
          />
        ))}
      </div>
    );
  }
  return row.values[column.key] ?? "";
}

// ============================================================================
// Skeleton rows — used during search/refresh/paging transitions.
// ============================================================================

function SkeletonRows({
  columnCount,
  rowCount,
  sectionStyles = {},
}: {
  columnCount: number;
  rowCount: number;
  sectionStyles?: SectionStyles;
}): React.ReactElement {
  return (
    <>
      {Array.from({ length: rowCount }).map((_, r) => (
        <tr key={`sk-${r}`} style={sectionStyles.row}>
          {Array.from({ length: columnCount }).map((_, c) => (
            <td key={`sk-${r}-${c}`} style={{ ...styles.td, ...sectionStyles.body }}>
              <div style={styles.skeletonRow} />
            </td>
          ))}
        </tr>
      ))}
    </>
  );
}

// ============================================================================
// Initial-load skeleton — full chrome: toolbar, header, rows, and footer.
// ============================================================================

const INITIAL_SKELETON_COLUMNS = 6;
const INITIAL_SKELETON_ROWS = 8;

function InitialSkeleton({
  enableSearch,
  enableRefresh,
  sectionStyles = {},
  containerHeight,
  containerWidth,
}: {
  enableSearch: boolean;
  enableRefresh: boolean;
  sectionStyles?: SectionStyles;
  containerHeight?: number;
  containerWidth?: number;
}): React.ReactElement {
  const headerCells = Array.from({ length: INITIAL_SKELETON_COLUMNS });
  const rowCells = Array.from({ length: INITIAL_SKELETON_ROWS });

  return (
    <div
      style={{
        ...styles.root,
        ...(containerHeight != null ? { height: `${containerHeight}px` } : {}),
        ...(containerWidth != null ? { width: `${containerWidth}px` } : {}),
        ...sectionStyles.root,
      }}
    >
      {/* Toolbar skeleton */}
      <div style={{ ...styles.toolbar, ...sectionStyles.toolbar }}>
        {enableSearch ? (
          <div style={{ ...styles.skeletonBlock, height: "30px", width: "260px", borderRadius: "8px" }} />
        ) : (
          <div style={styles.spacer} />
        )}
        <div style={styles.spacer} />
        {enableRefresh ? (
          <div style={{ ...styles.skeletonBlock, height: "30px", width: "36px", borderRadius: "8px" }} />
        ) : null}
      </div>

      {/* Header + rows skeleton */}
      <div style={styles.tableScroll}>
        <table style={styles.table}>
          <thead>
            <tr>
              {headerCells.map((_, i) => {
                const thStyle: React.CSSProperties = {
                  ...styles.th,
                  ...(i === headerCells.length - 1 ? styles.thLast : {}),
                  ...sectionStyles.header,
                  cursor: "default",
                };
                return (
                  <th key={`sk-h-${i}`} style={thStyle}>
                    <div style={{ ...styles.skeletonBlock, width: "70%", height: "12px" }} />
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {rowCells.map((_, r) => (
              <tr key={`sk-r-${r}`} style={sectionStyles.row}>
                {headerCells.map((_, c) => (
                  <td key={`sk-r-${r}-${c}`} style={{ ...styles.td, ...sectionStyles.body }}>
                    <div style={{ ...styles.skeletonBlock, width: "80%" }} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Footer skeleton */}
      <div style={{ ...styles.footer, ...sectionStyles.footer }}>
        <div style={{ ...styles.skeletonBlock, width: "80px" }} />
        <div style={{ ...styles.skeletonBlock, width: "140px" }} />
        <div style={styles.spacer} />
        <div style={{ ...styles.skeletonBlock, width: "90px" }} />
        <div style={{ ...styles.skeletonBlock, width: "28px", height: "24px", borderRadius: "6px" }} />
        <div style={{ ...styles.skeletonBlock, width: "28px", height: "24px", borderRadius: "6px" }} />
      </div>
    </div>
  );
}

// ============================================================================
// Main component
// ============================================================================

export const Datatable: React.FC<DatatableProps> = (props) => {
  const {
    columns,
    rows,
    enableSearch,
    enableRefresh,
    enableColumnResize,
    searchValue,
    onSearchChange,
    onRefresh,
    loading,
    initialLoad,
    pendingSkeletonAction,
    paging,
    pageSizeOptions,
    onNextPage,
    onPreviousPage,
    onPageSizeChange,
    activeSorts,
    onToggleSort,
    initialColumnOrder,
    onColumnOrderChange,
    onActionClick,
    containerHeight,
    containerWidth,
    progressBarColor,
    sectionStyles,
    selectionMode = "None",
    selectedRecordIds,
    onSelectionChange,
    enableExport = false,
    exporting = false,
    onExport,
  } = props;

  const sx: SectionStyles = sectionStyles ?? {};
  const selectionEnabled = selectionMode !== "None";

  const selectedSet = React.useMemo(
    () => new Set(selectedRecordIds ?? []),
    [selectedRecordIds],
  );

  const toggleRow = React.useCallback(
    (recordId: string) => {
      if (!selectionEnabled || !onSelectionChange) return;
      if (selectionMode === "Single") {
        // Clicking the selected row again clears it, so a single-select screen can get
        // back to "nothing chosen" without a separate control.
        onSelectionChange(selectedSet.has(recordId) ? [] : [recordId]);
        return;
      }
      const next = (selectedRecordIds ?? []).filter((id) => id !== recordId);
      if (next.length === (selectedRecordIds ?? []).length) next.push(recordId);
      onSelectionChange(next);
    },
    [selectionEnabled, selectionMode, selectedSet, selectedRecordIds, onSelectionChange],
  );

  const allVisibleSelected =
    rows.length > 0 && rows.every((r) => selectedSet.has(r.dataSetRecordId));

  const toggleAll = React.useCallback(() => {
    if (!onSelectionChange) return;
    onSelectionChange(allVisibleSelected ? [] : rows.map((r) => r.dataSetRecordId));
  }, [allVisibleSelected, rows, onSelectionChange]);

  // Track local search input so typing is responsive even though search is server-driven.
  const [searchDraft, setSearchDraft] = React.useState(searchValue);
  React.useEffect(() => setSearchDraft(searchValue), [searchValue]);

  // Column order (client-side reorder state, seeded from props).
  const defaultOrder = React.useMemo(() => columns.map((c) => c.key), [columns]);
  const [columnOrder, setColumnOrder] = React.useState<string[]>(initialColumnOrder ?? defaultOrder);
  React.useEffect(() => {
    setColumnOrder((current) => {
      const incoming = initialColumnOrder ?? defaultOrder;
      const sameLength = current.length === incoming.length;
      const allKnown = sameLength && current.every((k) => incoming.includes(k));
      if (allKnown) return current;
      return incoming;
    });
  }, [initialColumnOrder, defaultOrder]);

  const [draggedColumnKey, setDraggedColumnKey] = React.useState<string | null>(null);
  const [dropTargetColumnKey, setDropTargetColumnKey] = React.useState<string | null>(null);

  // Client-side column widths (only populated for columns the user has resized).
  const [columnWidths, setColumnWidths] = React.useState<Record<string, number>>({});
  const [resizingColumnKey, setResizingColumnKey] = React.useState<string | null>(null);

  const beginColumnResize = React.useCallback(
    (key: string, thEl: HTMLTableCellElement, clientX: number) => {
      const startWidth = thEl.getBoundingClientRect().width;
      const startX = clientX;
      setResizingColumnKey(key);

      const onMove = (e: MouseEvent) => {
        const next = Math.max(40, Math.round(startWidth + (e.clientX - startX)));
        setColumnWidths((prev) => ({ ...prev, [key]: next }));
      };
      const onUp = () => {
        setResizingColumnKey(null);
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    },
    [],
  );

  const columnsByKey = React.useMemo(() => {
    const map: Record<string, TableColumn> = {};
    for (const col of columns) map[col.key] = col;
    return map;
  }, [columns]);

  const orderedColumns = React.useMemo(
    () => columnOrder.map((k) => columnsByKey[k]).filter(Boolean),
    [columnOrder, columnsByKey],
  );

  // Tanstack table — used only for row/cell modeling, not for fetching.
  const tableColumns = React.useMemo<ColumnDef<TableRow>[]>(
    () =>
      orderedColumns.map((col) => ({
        id: col.key,
        header: col.label,
        accessorFn: (row) => row.values[col.key] ?? "",
        cell: ({ row }) => renderCell(col, row.original, onActionClick),
      })),
    [orderedColumns, onActionClick],
  );

  const table = useReactTable({
    data: rows,
    columns: tableColumns,
    getCoreRowModel: getCoreRowModel(),
    state: { columnOrder },
    onColumnOrderChange: setColumnOrder,
  });

  const sortLookup = React.useMemo(() => {
    const map: Record<string, { direction: SortDirection; index: number }> = {};
    activeSorts.forEach((s, i) => (map[s.key] = { direction: s.direction, index: i }));
    return map;
  }, [activeSorts]);

  const handleDragStart = (key: string) => {
    setDraggedColumnKey(key);
  };
  const handleDragOver = (e: React.DragEvent, key: string) => {
    e.preventDefault();
    if (draggedColumnKey && draggedColumnKey !== key) setDropTargetColumnKey(key);
  };
  const handleDragLeave = (key: string) => {
    if (dropTargetColumnKey === key) setDropTargetColumnKey(null);
  };
  const handleDrop = (e: React.DragEvent, targetKey: string) => {
    e.preventDefault();
    if (!draggedColumnKey || draggedColumnKey === targetKey) {
      setDraggedColumnKey(null);
      setDropTargetColumnKey(null);
      return;
    }
    const next = columnOrder.slice();
    const fromIdx = next.indexOf(draggedColumnKey);
    const toIdx = next.indexOf(targetKey);
    if (fromIdx < 0 || toIdx < 0) {
      setDraggedColumnKey(null);
      setDropTargetColumnKey(null);
      return;
    }
    next.splice(fromIdx, 1);
    next.splice(toIdx, 0, draggedColumnKey);
    setColumnOrder(next);
    setDraggedColumnKey(null);
    setDropTargetColumnKey(null);

    if (onColumnOrderChange) {
      const logicalOrder = next
        .map((k) => columnsByKey[k])
        .filter(Boolean)
        .map((c) => (c.type === "action" ? c.actionGroupId ?? c.key : c.key));
      onColumnOrderChange({
        movedColumnKey: draggedColumnKey,
        movedColumnIndex: toIdx,
        columnOrder: next,
        logicalOrder,
      });
    }
  };

  const submitSearch = () => onSearchChange(searchDraft.trim());
  const clearSearch = () => {
    setSearchDraft("");
    onSearchChange("");
  };

  // Skeleton covers every user-initiated load, plus the first load before any rows
  // exist. It deliberately does not react to a bare `loading` flag once rows are on
  // screen — the studio toggles that flag on background re-queries, which would
  // blank an already-rendered table.
  // An unset or blank colour property falls back rather than rendering a transparent bar.
  const progressColor =
    progressBarColor?.trim().length ? progressBarColor.trim() : DEFAULT_PROGRESS_COLOR;

  const showSkeleton = pendingSkeletonAction !== null || (loading && rows.length === 0);
  const skeletonColumnCount = orderedColumns.length || 1;
  const skeletonRowCount = Math.min(Math.max(rows.length || paging.pageSize || 8, 4), 12);

  // Unknown for large canvas datasets, where the host cannot count the result set.
  const totalPages =
    paging.totalCountKnown && paging.pageSize > 0
      ? Math.max(1, Math.ceil(paging.totalCount / paging.pageSize))
      : null;

  if (initialLoad) {
    return (
      <InitialSkeleton
        enableSearch={enableSearch}
        enableRefresh={enableRefresh}
        sectionStyles={sx}
        containerHeight={containerHeight}
        containerWidth={containerWidth}
      />
    );
  }

  return (
    <div
      style={{
        ...styles.root,
        ...(containerHeight != null ? { height: `${containerHeight}px` } : {}),
        ...(containerWidth != null ? { width: `${containerWidth}px` } : {}),
        ...sx.root,
      }}
    >
      {/* Row hover and selection states, which inline styles cannot express. */}
      <style>{rowStateCss(sx)}</style>

      {/* Toolbar */}
      <div style={{ ...styles.toolbar, ...sx.toolbar }}>
        {enableSearch ? (
          <div style={styles.searchWrap}>
            <RadixIcons.MagnifyingGlassIcon width={14} height={14} />
            <input
              style={styles.searchInput}
              placeholder="Search…"
              value={searchDraft}
              onChange={(e) => setSearchDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") submitSearch();
                if (e.key === "Escape") clearSearch();
              }}
              onBlur={submitSearch}
              aria-label="Search"
            />
            {searchDraft ? (
              <button
                type="button"
                style={{ ...styles.iconButton, padding: "2px 4px", border: "none", background: "transparent" }}
                onClick={clearSearch}
                aria-label="Clear search"
                title="Clear search"
              >
                <RadixIcons.Cross2Icon width={12} height={12} />
              </button>
            ) : null}
          </div>
        ) : (
          <div style={styles.spacer} />
        )}
        {enableExport ? (
          <button
            type="button"
            style={{ ...styles.iconButton, ...(exporting ? { opacity: 0.5 } : {}) }}
            onClick={onExport}
            disabled={exporting}
            aria-label="Export to Excel"
            title={exporting ? "Exporting…" : "Export to Excel"}
          >
            <RadixIcons.DownloadIcon width={14} height={14} />
          </button>
        ) : null}
        {enableRefresh ? (
          <button
            type="button"
            style={styles.iconButton}
            onClick={onRefresh}
            aria-label="Refresh"
            title="Refresh"
          >
            <RadixIcons.ReloadIcon width={14} height={14} />
          </button>
        ) : null}
      </div>

      {/* Active during an export, which walks every page and so outlasts any single load.
          Ordinary loading is shown by the skeleton alone. The track keeps its place in the
          layout either way, so switching it on never shifts the header. */}
      <ProgressBar active={exporting} color={progressColor} />

      {/* Table */}
      <div style={styles.tableScroll}>
        <table
          style={{
            ...styles.table,
            ...(Object.keys(columnWidths).length > 0 ? { tableLayout: "fixed" as const } : {}),
          }}
        >
          <thead>
            {table.getHeaderGroups().map((hg) => (
              <tr key={hg.id}>
                {selectionEnabled ? (
                  <th style={{ ...styles.th, ...sx.header, ...styles.selectCell }}>
                    {selectionMode === "Multiple" ? (
                      <input
                        type="checkbox"
                        checked={allVisibleSelected}
                        onChange={toggleAll}
                        aria-label="Select all rows on this page"
                        title="Select all rows on this page"
                      />
                    ) : null}
                  </th>
                ) : null}
                {hg.headers.map((header, headerIdx) => {
                  const col = columnsByKey[header.column.id];
                  if (!col) return null;
                  const sort = sortLookup[col.key];
                  const isDragTarget = dropTargetColumnKey === col.key;
                  const isDragging = draggedColumnKey === col.key;
                  const isLast = headerIdx === hg.headers.length - 1;
                  const resizedWidth = columnWidths[col.key];
                  const effectiveWidth = resizedWidth ?? col.widthPx;
                  const thStyle: React.CSSProperties = {
                    ...styles.th,
                    ...(isLast ? styles.thLast : {}),
                    // Overrides sit above the base look but below transient drag state and
                    // the resized width, so restyling cannot break either behaviour.
                    ...sx.header,
                    ...(isDragTarget ? styles.dropTargetTh : {}),
                    ...(isDragging ? styles.draggingTh : {}),
                    ...(effectiveWidth
                      ? { width: `${effectiveWidth}px`, minWidth: `${effectiveWidth}px`, maxWidth: `${effectiveWidth}px` }
                      : {}),
                    cursor: col.sortable ? "pointer" : "default",
                  };
                  return (
                    <th
                      key={header.id}
                      style={thStyle}
                      title={col.label}
                      draggable
                      onDragStart={() => handleDragStart(col.key)}
                      onDragOver={(e) => handleDragOver(e, col.key)}
                      onDragLeave={() => handleDragLeave(col.key)}
                      onDrop={(e) => handleDrop(e, col.key)}
                      onClick={() => col.sortable && onToggleSort(col.key)}
                    >
                      <span
                        style={styles.dragHandle}
                        title="Drag to reorder"
                        onClick={(e) => e.stopPropagation()}
                      >
                        ⋮⋮
                      </span>
                      <span>{flexRender(header.column.columnDef.header, header.getContext())}</span>
                      {sort ? (
                        <span style={{ marginLeft: "6px", color: "#2563eb", fontSize: "11px" }}>
                          {sort.direction === "asc" ? "▲" : "▼"}
                          {activeSorts.length > 1 ? <span style={styles.sortBadge}>{sort.index + 1}</span> : null}
                        </span>
                      ) : null}
                      {enableColumnResize ? (
                        <div
                          style={{
                            ...styles.resizeHandle,
                            ...(resizingColumnKey === col.key ? styles.resizeHandleActive : {}),
                          }}
                          onMouseDown={(e) => {
                            e.stopPropagation();
                            e.preventDefault();
                            beginColumnResize(col.key, e.currentTarget.parentElement as HTMLTableCellElement, e.clientX);
                          }}
                          onClick={(e) => e.stopPropagation()}
                          onDragStart={(e) => e.preventDefault()}
                          draggable={false}
                          title="Drag to resize column"
                          aria-label="Resize column"
                        />
                      ) : null}
                    </th>
                  );
                })}
              </tr>
            ))}
          </thead>
          <tbody>
            {showSkeleton ? (
              <SkeletonRows
                columnCount={skeletonColumnCount + (selectionEnabled ? 1 : 0)}
                rowCount={skeletonRowCount}
                sectionStyles={sx}
              />
            ) : rows.length === 0 ? (
              <tr style={sx.row}>
                <td
                  colSpan={skeletonColumnCount + (selectionEnabled ? 1 : 0)}
                  style={{ ...styles.td, ...sx.body, ...styles.emptyRow }}
                >
                  No records to display.
                </td>
              </tr>
            ) : (
              table.getRowModel().rows.map((tr) => {
                const recordId = tr.original.dataSetRecordId;
                const isSelected = selectedSet.has(recordId);
                const rowClass = [
                  ROW_CLASS,
                  selectionEnabled ? ROW_SELECTABLE_CLASS : "",
                  isSelected ? ROW_SELECTED_CLASS : "",
                ]
                  .filter(Boolean)
                  .join(" ");
                return (
                  <tr
                    key={tr.id}
                    className={rowClass}
                    style={sx.row}
                    aria-selected={selectionEnabled ? isSelected : undefined}
                    onClick={selectionEnabled ? () => toggleRow(recordId) : undefined}
                  >
                    {selectionEnabled ? (
                      <td style={{ ...styles.td, ...sx.body, ...styles.selectCell }}>
                        <input
                          type={selectionMode === "Multiple" ? "checkbox" : "radio"}
                          checked={isSelected}
                          onChange={() => toggleRow(recordId)}
                          // The row already handles the click; without this the event would
                          // reach it too and immediately undo the toggle.
                          onClick={(e) => e.stopPropagation()}
                          aria-label={isSelected ? "Deselect row" : "Select row"}
                        />
                      </td>
                    ) : null}
                    {tr.getVisibleCells().map((cell) => {
                      const col = columnsByKey[cell.column.id];
                      const isAction = col?.type === "action";
                      // A resized or explicitly sized column trims at its own width rather
                      // than the shared default.
                      const width = columnWidths[cell.column.id] ?? col?.widthPx;
                      const text = isAction ? "" : tr.original.values[cell.column.id] ?? "";
                      // Empty cells get no tooltip at all, rather than an empty one.
                      const title = text === "" ? undefined : text;
                      return (
                        <td
                          key={cell.id}
                          style={{
                            ...(isAction ? styles.tdAction : styles.td),
                            ...sx.body,
                            ...(width && !isAction ? { maxWidth: `${width}px` } : {}),
                          }}
                          title={title}
                        >
                          {flexRender(cell.column.columnDef.cell, cell.getContext())}
                        </td>
                      );
                    })}
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Footer / paging */}
      <div style={{ ...styles.footer, ...sx.footer }}>
        <span>
          Page <strong>{paging.pageNumber}</strong>
          {totalPages != null ? (
            <>
              {" "}of <strong>{totalPages}</strong>
            </>
          ) : null}
        </span>
        <span>·</span>
        <span>
          {paging.totalCountKnown ? (
            <>
              Total: <strong>{paging.totalCount}</strong> ·{" "}
            </>
          ) : null}
          Loaded: <strong>{paging.loadedInMemoryCount}</strong> · Showing:{" "}
          <strong>{paging.loadedCount}</strong>
        </span>
        <div style={styles.spacer} />
        <label>
          Page size:{" "}
          <select
            style={styles.select}
            value={paging.pageSize}
            onChange={(e) => onPageSizeChange(Number(e.target.value))}
          >
            {pageSizeOptions.map((opt) => (
              <option key={opt} value={opt}>
                {opt}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          style={{ ...styles.iconButton, opacity: paging.hasPrevious ? 1 : 0.5 }}
          disabled={!paging.hasPrevious}
          onClick={onPreviousPage}
          aria-label="Previous page"
          title="Previous page"
        >
          <RadixIcons.ChevronLeftIcon width={14} height={14} />
        </button>
        <button
          type="button"
          style={{ ...styles.iconButton, opacity: paging.hasNext ? 1 : 0.5 }}
          disabled={!paging.hasNext}
          onClick={onNextPage}
          aria-label="Next page"
          title="Next page"
        >
          <RadixIcons.ChevronRightIcon width={14} height={14} />
        </button>
      </div>
    </div>
  );
};

export default Datatable;

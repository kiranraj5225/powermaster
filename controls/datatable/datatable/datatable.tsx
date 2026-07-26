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
  /** Fixed width in pixels. Set from columnConfig `width`; also locks the column's size. */
  widthPx?: number;
  /** Floor for user resizing, in pixels, from columnConfig `minWidth`. */
  minWidthPx?: number;
  /** Whether the user may drag this column's width. False when `width` is fixed. */
  expandable?: boolean;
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
  | "sort"
  | "filter"
  | "next"
  | "previous"
  | "pageSize"
  | null;

/**
 * Actions that also run the progress bar, not just the row skeleton. These re-query the whole
 * set from the server, so the wait is open-ended and worth showing determinate motion for.
 * While one is in flight the footer hides its record counts — they still describe the
 * previous result set and would read as fact.
 *
 * Paging is deliberately absent: it fetches one known page, the skeleton alone reads as
 * "the next page is coming", and the counts stay meaningful throughout.
 */
export const PROGRESS_ACTIONS: ReadonlySet<string> = new Set(["sort", "filter", "search"]);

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
  onToggleSort: (columnKey: string, additive: boolean) => void;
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
  enableFilter?: boolean;
  onFilterApply?: (filterData: { logicalOperator: "And" | "Or", rules: { id: string, columnKey: string, operator: string, value: unknown }[] }) => void;
  onFilterClear?: () => void;
  dataSourceType?: "Standard" | "Elastic" | "Other";
  /**
   * Column keys hidden from the filter panel's field picker. Used for lookup columns the
   * host never hydrates (canvas), where any condition could only match nothing.
   */
  nonFilterableColumns?: string[];
  /** Accent colour for focus rings, sort indicators and selection. Defaults to the Radix blue. */
  accentColor?: string;
  /** Raised once when the user releases a column resize, with the final width in pixels. */
  onColumnResizeEnd?: (columnKey: string, width: number) => void;
  /**
   * `<dataSetRecordId>::<actionKey>` of the action currently running, or null. That button
   * shows a spinner and is disabled; the row's other actions are disabled without one.
   */
  busyActionKey?: string | null;
  /** Colours behind the `primary` / `secondary` / `accent` action-button colour names. */
  themePalettes?: ThemePalettes;
  /** Where the toolbar controls sit within the toolbar row. */
  toolbarAlignment?: "Left" | "Center" | "Right";
  /** Clears every active sort. The button only renders while a sort is applied. */
  onClearSort?: () => void;
  hasActiveSorts?: boolean;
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
  /** color-9 — solid fill. */
  solid: string;
  /** color-10 — solid fill, hovered/classic border. */
  solidHover: string;
  /** Readable text on the solid fill (white, or dark for light accents like amber). */
  contrast: string;
  /** color-11 — text for soft/outline/ghost/surface variants. */
  text: string;
  /** color-3 — soft variant background. */
  soft: string;
  /** color-7 — outline/surface border. */
  line: string;
  /** color-2 — surface variant background. */
  surface: string;
}

// Values are lifted from the Radix Themes light color scales (blue, green, red,
// slate, amber, violet) so each variant reads exactly as it would under Radix.
const PALETTES: Record<string, Palette> = {
  blue: { solid: "#0090ff", solidHover: "#0588f0", contrast: "#ffffff", text: "#0d74ce", soft: "#e6f4fe", line: "#8ec8f6", surface: "#f4faff" },
  green: { solid: "#30a46c", solidHover: "#2b9a66", contrast: "#ffffff", text: "#218358", soft: "#e6f6eb", line: "#92ceac", surface: "#f2fcf5" },
  grass: { solid: "#30a46c", solidHover: "#2b9a66", contrast: "#ffffff", text: "#218358", soft: "#e6f6eb", line: "#92ceac", surface: "#f2fcf5" },
  red: { solid: "#e5484d", solidHover: "#dc3e42", contrast: "#ffffff", text: "#ce2c31", soft: "#ffdbdc", line: "#eb9091", surface: "#fff7f7" },
  crimson: { solid: "#e5484d", solidHover: "#dc3e42", contrast: "#ffffff", text: "#ce2c31", soft: "#ffdbdc", line: "#eb9091", surface: "#fff7f7" },
  gray: { solid: "#8b8d98", solidHover: "#80838d", contrast: "#ffffff", text: "#60646c", soft: "#f0f0f3", line: "#cdced6", surface: "#f9f9fb" },
  slate: { solid: "#8b8d98", solidHover: "#80838d", contrast: "#ffffff", text: "#60646c", soft: "#f0f0f3", line: "#cdced6", surface: "#f9f9fb" },
  amber: { solid: "#ffc53d", solidHover: "#ffba18", contrast: "#21201c", text: "#ab6400", soft: "#fff7c2", line: "#e9c162", surface: "#fefbe9" },
  violet: { solid: "#6e56cf", solidHover: "#654dc4", contrast: "#ffffff", text: "#6550b9", soft: "#f5f2ff", line: "#c4b8f3", surface: "#fbfaff" },
};

/**
 * Builds a palette from a single CSS colour, so `primary`, `secondary` and `accent` can be
 * used as button colours and follow the control's colour inputs. The soft/surface tints are
 * expressed with `color-mix` against white, which keeps them correct for any input format
 * (hex, rgb, hsl, a named colour or a CSS variable) instead of only hex.
 */
function paletteFromColor(color: string): Palette {
  return {
    solid: color,
    solidHover: `color-mix(in srgb, ${color} 88%, black)`,
    contrast: "#ffffff",
    text: color,
    soft: `color-mix(in srgb, ${color} 12%, white)`,
    line: `color-mix(in srgb, ${color} 45%, white)`,
    surface: `color-mix(in srgb, ${color} 6%, white)`,
  };
}

/** Colour names that resolve from the control's theme inputs rather than the fixed scales. */
export interface ThemePalettes {
  primary?: string;
  secondary?: string;
  accent?: string;
}

function paletteFor(color: string | undefined, theme?: ThemePalettes): Palette {
  if (!color) return PALETTES.blue;
  const k = color.toLowerCase();
  // Theme names first, so `color: "accent"` follows accentColor rather than looking for a
  // Radix scale of that name.
  if (k === "primary" && theme?.primary) return paletteFromColor(theme.primary);
  if (k === "secondary" && theme?.secondary) return paletteFromColor(theme.secondary);
  if (k === "accent" && theme?.accent) return paletteFromColor(theme.accent);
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
// Design tokens — Radix Themes light appearance (slate neutral + blue accent),
// hardcoded so the control stays self-contained. Radix Themes itself cannot be
// bundled into a virtual PCF control; these are the raw scale values it emits.
// ============================================================================

const RX = {
  // Slate neutral scale (1 = lightest surface, 12 = primary text).
  gray1: "#fcfcfd",
  gray2: "#f9f9fb",
  gray3: "#f0f0f3",
  gray4: "#e8e8ec",
  gray5: "#e0e1e6",
  gray6: "#d9d9e0",
  gray7: "#cdced6",
  gray8: "#b9bbc6",
  gray9: "#8b8d98",
  gray10: "#80838d",
  gray11: "#60646c", // muted / secondary text
  gray12: "#1c2024", // primary text
  // Blue accent scale.
  accent3: "#e6f4fe",
  accent4: "#d5efff",
  accent7: "#8ec8f6",
  accent8: "#5eb1ef",
  accent9: "#0090ff",
  accent11: "#0d74ce",
  white: "#ffffff",
} as const;

// ============================================================================
// Inline styles — Segoe UI, Radix light theme, white card, sticky headers.
// ============================================================================

const FONT_STACK = `"Segoe UI", -apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif`;

// Widest a column grows on its own before its text is trimmed to an ellipsis. A column
// the user has resized truncates at its own width instead.
const DEFAULT_MAX_CELL_WIDTH_PX = 320;

const PROGRESS_BAR_HEIGHT_PX = 3;
const DEFAULT_PROGRESS_COLOR = RX.accent9;

const styles: Record<string, React.CSSProperties> = {
  modalOverlay: {
    position: "absolute",
    top: 0, left: 0, right: 0, bottom: 0,
    backgroundColor: "rgba(0, 0, 0, 0.4)",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    zIndex: 1000,
  },
  modalContent: {
    backgroundColor: RX.white,
    padding: "24px",
    borderRadius: "8px",
    border: `1px solid ${RX.gray6}`,
    // +20% over the original 420px: filter rows carry a field, an operator and a value on
    // one line, and the extra width is what keeps them from wrapping.
    width: "504px",
    maxWidth: "94%",
    maxHeight: "85%",
    overflowY: "auto",
    boxShadow: "0 10px 15px -3px rgba(0, 0, 0, 0.1), 0 4px 6px -2px rgba(0, 0, 0, 0.05)",
    fontFamily: FONT_STACK,
    position: "relative",
  },
  modalHeader: {
    display: "flex",
    flexDirection: "column",
    gap: "4px",
    marginBottom: "16px",
  },
  modalTitle: {
    margin: 0,
    fontSize: "18px",
    fontWeight: 600,
    letterSpacing: "-0.025em",
    color: RX.gray12,
  },
  root: {
    fontFamily: FONT_STACK,
    color: RX.gray12,
    background: RX.white,
    border: `1px solid ${RX.gray6}`,
    borderRadius: "10px",
    boxShadow: "none",
    display: "flex",
    flexDirection: "column",
    width: "100%",
    height: "100%",
    boxSizing: "border-box",
  },
  // Inner layer that actually clips to the rounded corners. Keeping the border on the
  // (un-clipped) root and the radius + overflow here avoids the corner seam that
  // border + overflow:hidden + border-radius render together on a single element.
  clip: {
    flex: "1 1 auto",
    display: "flex",
    flexDirection: "column",
    minHeight: 0,
    borderRadius: "9px",
    overflow: "hidden",
  },
  toolbar: {
    display: "flex",
    alignItems: "center",
    gap: "10px",
    padding: "12px 16px",
    borderBottom: `1px solid ${RX.gray4}`,
    background: RX.white,
  },
  searchWrap: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
    // A fixed basis rather than `1 1 auto`: growing to fill the row would anchor the search
    // box to the left edge no matter what toolbarAlignment says. It keeps a sensible width
    // and shrinks on a narrow container, but leaves placement to the toolbar's alignment.
    flex: "0 1 320px",
    minWidth: "120px",
    maxWidth: "380px",
    padding: "7px 12px",
    border: `1px solid ${RX.gray7}`,
    borderRadius: "8px",
    background: RX.white,
    color: RX.gray9,
    transition: "border-color 120ms ease, box-shadow 120ms ease, color 120ms ease",
  },
  searchInput: {
    border: "none",
    outline: "none",
    background: "transparent",
    flex: "1 1 auto",
    fontSize: "14px",
    color: RX.gray12,
    fontFamily: FONT_STACK,
    minWidth: 0,
  },
  iconButton: {
    border: `1px solid ${RX.gray6}`,
    background: RX.white,
    color: RX.gray11,
    borderRadius: "8px",
    padding: "7px 9px",
    cursor: "pointer",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    fontFamily: FONT_STACK,
    fontSize: "13px",
    transition: "background 120ms ease, border-color 120ms ease, color 120ms ease",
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
    fontSize: "14px",
  },
  th: {
    position: "sticky",
    top: 0,
    zIndex: 1,
    background: RX.white,
    borderBottom: `1px solid ${RX.gray6}`,
    // Column separator at half the weight of the row hairline: present enough to guide the
    // eye down a column, light enough not to turn the grid into a spreadsheet.
    borderRight: `0.5px solid ${RX.gray5}`,
    padding: "11px 16px",
    textAlign: "left",
    fontWeight: 600,
    fontSize: "12px",
    letterSpacing: "0.02em",
    color: RX.gray11,
    whiteSpace: "nowrap",
    userSelect: "none",
    maxWidth: `${DEFAULT_MAX_CELL_WIDTH_PX}px`,
    overflow: "hidden",
    textOverflow: "ellipsis",
    // NB: `position: sticky` also anchors the absolutely-positioned resize handle.
  },
  // The trailing column needs no separator — there is nothing to its right to separate it
  // from, and the border would sit against the table's own edge.
  thLast: { borderRight: "none" },
  skeletonBlock: {
    display: "inline-block",
    height: "14px",
    background: `linear-gradient(90deg, ${RX.gray3} 25%, ${RX.gray4} 37%, ${RX.gray3} 63%)`,
    backgroundSize: "400% 100%",
    borderRadius: "4px",
    animation: "pm-dt-shimmer 1.4s ease infinite",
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
    background: `${RX.accent9}33`,
  },
  td: {
    padding: "11px 16px",
    borderBottom: `1px solid ${RX.gray4}`,
    borderRight: `0.5px solid ${RX.gray4}`,
    color: RX.gray12,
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
    padding: "8px 16px",
    borderBottom: `1px solid ${RX.gray4}`,
    borderRight: `0.5px solid ${RX.gray4}`,
    color: RX.gray12,
    verticalAlign: "middle",
    whiteSpace: "nowrap",
  },
  footer: {
    display: "flex",
    alignItems: "center",
    gap: "10px",
    padding: "11px 16px",
    borderTop: `1px solid ${RX.gray4}`,
    background: RX.white,
    fontSize: "13px",
    color: RX.gray11,
    flexWrap: "wrap",
  },
  // Selection gutter: fixed and narrow so it never competes with the data columns.
  selectCell: {
    width: "40px",
    minWidth: "40px",
    maxWidth: "40px",
    textAlign: "center",
    paddingLeft: "8px",
    paddingRight: "8px",
    cursor: "default",
  },
  spacer: { flex: "1 1 auto" },
  select: {
    border: `1px solid ${RX.gray7}`,
    borderRadius: "6px",
    padding: "5px 8px",
    fontSize: "13px",
    fontFamily: FONT_STACK,
    color: RX.gray12,
    background: RX.white,
    cursor: "pointer",
  },
  sortBadge: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    minWidth: "15px",
    height: "15px",
    borderRadius: "9999px",
    background: RX.accent9,
    color: RX.white,
    fontSize: "9px",
    fontWeight: 600,
    padding: "0 4px",
    marginLeft: "5px",
  },
  dragHandle: {
    display: "inline-flex",
    alignItems: "center",
    color: RX.gray10,
    cursor: "grab",
    padding: "0 3px",
    marginRight: "4px",
    lineHeight: 1,
    verticalAlign: "middle",
    transition: "color 120ms ease",
  },
  dropTargetTh: {
    boxShadow: `inset 0 -2px 0 ${RX.accent9}`,
    background: RX.accent3,
  },
  draggingTh: {
    opacity: 0.5,
  },
  skeletonRow: {
    height: "14px",
    background: `linear-gradient(90deg, ${RX.gray3} 25%, ${RX.gray4} 37%, ${RX.gray3} 63%)`,
    backgroundSize: "400% 100%",
    borderRadius: "4px",
    animation: "pm-dt-shimmer 1.4s ease infinite",
  },
  emptyRow: {
    padding: "40px 16px",
    textAlign: "center",
    color: RX.gray10,
  },
  progressTrack: {
    position: "relative",
    height: `${PROGRESS_BAR_HEIGHT_PX}px`,
    width: "100%",
    overflow: "hidden",
    flex: "0 0 auto",
  },
};

// Shimmer for skeleton placeholders. Rendered wherever skeletons appear (the initial-load
// skeleton returns early, before the main component's stylesheet, so it injects this too).
const SHIMMER_KEYFRAMES = `
@keyframes pm-dt-shimmer {
  0%   { background-position: 100% 50%; }
  100% { background-position: 0 50%; }
}
@keyframes pm-dt-spin {
  from { transform: rotate(0deg); }
  to   { transform: rotate(360deg); }
}
/* The spinner shown on an action button while its OnRowAction is in flight. Motion is
   dropped for users who ask for reduced motion; the button stays disabled either way, so
   the state is still conveyed without animation. */
.pm-dt-spin { animation: pm-dt-spin 0.7s linear infinite; transform-origin: 50% 50%; }
@media (prefers-reduced-motion: reduce) { .pm-dt-spin { animation: none; } }`;

// Row state classes. Hover and selection cannot be inline styles — they are pseudo-state
// and would need a re-render per mouse move — so they ship as a stylesheet instead.
// Any element whose overflow scrolls carries this, so the transparent-track scrollbar
// styling in componentCss applies uniformly.
const SCROLL_CLASS = "pm-dt-scroll";

const ROW_CLASS = "pm-dt-row";
const ROW_SELECTED_CLASS = "pm-dt-row--selected";
const ROW_SELECTABLE_CLASS = "pm-dt-row--selectable";

const DEFAULT_ROW_HOVER_BG = RX.gray2;
const DEFAULT_ROW_SELECTED_BG = RX.accent3;
const DEFAULT_ROW_SELECTED_HOVER_BG = RX.accent4;

// Toolbar / footer control classes, so their pseudo-states (hover, focus, focus-within)
// can be expressed in the injected stylesheet. Inline styles win over a plain stylesheet
// rule, so every override that targets an inline-styled element carries `!important`.
const ICON_BTN_CLASS = "pm-dt-icon-btn";
const SEARCH_CLASS = "pm-dt-search";
const SELECT_CLASS = "pm-dt-select";
const DRAG_HANDLE_CLASS = "pm-dt-drag";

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
 * Builds the component's injected stylesheet: shimmer keyframes, row hover/selection, and
 * the toolbar/footer control pseudo-states. The row and control declarations carry
 * `!important` because their targets also hold inline styles, which would otherwise win
 * regardless of specificity.
 */
function componentCss(sx: SectionStyles): string {
  const hover = declarations(sx.rowHover) || `background:${DEFAULT_ROW_HOVER_BG} !important;`;
  const selected =
    declarations(sx.rowSelected) || `background:${DEFAULT_ROW_SELECTED_BG} !important;`;
  // Only synthesise a selected-hover shade when the caller has not styled selection; a
  // custom selected colour should stay put under the cursor rather than be guessed at.
  const selectedHover = sx.rowSelected
    ? selected
    : `background:${DEFAULT_ROW_SELECTED_HOVER_BG} !important;`;

  return [
    SHIMMER_KEYFRAMES,
    // Scrollbars: the track disappears and only the thumb is drawn, so a scrollable area
    // does not carry a permanent grey gutter. Applies to both axes, and to the scrollable
    // panels (filter list, applied filters) as well as the table body. Firefox gets the
    // standard two-value `scrollbar-color`; WebKit/Blink need the pseudo-elements.
    `.${SCROLL_CLASS}{scrollbar-width:thin;scrollbar-color:${RX.gray7} transparent;}`,
    `.${SCROLL_CLASS}::-webkit-scrollbar{width:10px;height:10px;background:transparent;}`,
    `.${SCROLL_CLASS}::-webkit-scrollbar-track{background:transparent;}`,
    `.${SCROLL_CLASS}::-webkit-scrollbar-corner{background:transparent;}`,
    `.${SCROLL_CLASS}::-webkit-scrollbar-thumb{background:${RX.gray7};border-radius:8px;` +
      // The transparent border plus background-clip insets the thumb, so it reads as a
      // floating pill rather than a bar wedged against the content edge.
      `border:2px solid transparent;background-clip:content-box;}`,
    `.${SCROLL_CLASS}::-webkit-scrollbar-thumb:hover{background:${RX.gray8};background-clip:content-box;}`,
    // Rows
    `.${ROW_SELECTABLE_CLASS}{cursor:pointer;}`,
    `.${ROW_CLASS}>td{transition:background 120ms ease;}`,
    `.${ROW_CLASS}:hover>td{${hover}}`,
    `.${ROW_SELECTED_CLASS}>td{${selected}}`,
    `.${ROW_SELECTED_CLASS}:hover>td{${selectedHover}}`,
    // Toolbar / footer controls
    `.${ICON_BTN_CLASS}:hover{background:${RX.gray3} !important;border-color:${RX.gray7} !important;color:${RX.gray12} !important;}`,
    `.${ICON_BTN_CLASS}:focus-visible{outline:2px solid ${RX.accent8};outline-offset:1px;}`,
    `.${SEARCH_CLASS}:focus-within{border-color:${RX.accent8} !important;box-shadow:0 0 0 3px ${RX.accent9}22 !important;color:${RX.accent11} !important;}`,
    `.${SEARCH_CLASS} input::placeholder{color:${RX.gray9};}`,
    `.${SELECT_CLASS}:focus-visible{outline:2px solid ${RX.accent8};outline-offset:1px;border-color:${RX.accent8} !important;}`,
    `.${DRAG_HANDLE_CLASS}:hover{color:${RX.accent11} !important;}`,
    `.${DRAG_HANDLE_CLASS}:active{cursor:grabbing;}`,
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
  /** This button's action is in flight: it is disabled and shows a spinner. */
  busy?: boolean;
  /** Another action on this row is in flight, so this one is disabled but shows no spinner. */
  rowBusy?: boolean;
  theme?: ThemePalettes;
}

function ActionButton({
  config,
  row,
  onClick,
  busy = false,
  rowBusy = false,
  theme,
}: ActionButtonProps): React.ReactElement | null {
  const visible = config.visibleWhen ? config.visibleWhen(row.recordValues) : true;
  if (!visible) return null;

  // A row's actions lock together while one is running: a second click during a delete or a
  // save is almost always a mistake, not an intent.
  const enabled =
    !busy && !rowBusy && (config.enabledWhen ? config.enabledWhen(row.recordValues) : true);
  const Icon = resolveIcon(config.icon);
  const palette = paletteFor(config.color, theme);
  const variant = config.variant ?? "solid";
  const size = (config.size && SIZE_SPEC[config.size] ? config.size : "3") as NonNullable<ActionButtonConfig["size"]>;
  const radius = config.radius ?? "full";
  const sizeSpec = SIZE_SPEC[size];

  let bg = palette.solid;
  let fg = palette.contrast;
  let border = `1px solid ${palette.solid}`;

  if (variant === "soft") {
    bg = palette.soft;
    fg = palette.text;
    border = "1px solid transparent";
  } else if (variant === "outline") {
    bg = "transparent";
    fg = palette.text;
    border = `1px solid ${palette.line}`;
  } else if (variant === "ghost") {
    bg = "transparent";
    fg = palette.text;
    border = "1px solid transparent";
  } else if (variant === "surface") {
    bg = palette.surface;
    fg = palette.text;
    border = `1px solid ${palette.line}`;
  } else if (variant === "classic") {
    bg = palette.solid;
    fg = palette.contrast;
    border = `1px solid ${palette.solidHover}`;
  }

  // Per-button pixel overrides win over the size preset when supplied.
  const iconPx = config.iconSize && config.iconSize > 0 ? config.iconSize : sizeSpec.icon;

  const hasLabel = typeof config.label === "string" && config.label.length > 0;
  // Icon with no label: a square button, so it does not carry the horizontal padding meant
  // for text and end up a lopsided pill.
  const iconOnly = !!Icon && !hasLabel;

  const buttonStyle: React.CSSProperties = {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    gap: iconOnly ? "0" : "8px",
    padding: iconOnly ? sizeSpec.padY : `${sizeSpec.padY} ${sizeSpec.padX}`,
    minHeight: sizeSpec.minH,
    ...(iconOnly ? { minWidth: sizeSpec.minH, aspectRatio: "1 / 1" } : {}),
    lineHeight: 1.2,
    fontSize: sizeSpec.font,
    fontFamily: FONT_STACK,
    fontWeight: 500,
    border,
    background: bg,
    color: fg,
    borderRadius: RADIUS_PX[radius],
    cursor: enabled ? "pointer" : busy ? "progress" : "not-allowed",
    opacity: enabled ? 1 : 0.5,
    whiteSpace: "nowrap",
    ...(config.buttonWidth && config.buttonWidth > 0
      ? { width: `${config.buttonWidth}px`, padding: `${sizeSpec.padY} 0` }
      : {}),
    ...(config.buttonHeight && config.buttonHeight > 0
      ? { height: `${config.buttonHeight}px`, minHeight: `${config.buttonHeight}px` }
      : {}),
  };

  return (
    <button
      type="button"
      style={buttonStyle}
      title={busy ? "Working…" : config.tooltip ?? config.label ?? config.key}
      disabled={!enabled}
      // aria-busy tells a screen reader the control is working rather than simply disabled.
      aria-busy={busy || undefined}
      onClick={() => onClick(config, row)}
      aria-label={config.label ?? config.key}
    >
      {busy ? (
        // Replaces the icon in place, so the button neither resizes nor shifts its label.
        <RadixIcons.UpdateIcon className="pm-dt-spin" width={iconPx} height={iconPx} />
      ) : Icon ? (
        <Icon width={iconPx} height={iconPx} />
      ) : null}
      {hasLabel ? <span style={{ display: "inline-block" }}>{config.label}</span> : null}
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
  busyActionKey: string | null,
  theme?: ThemePalettes,
): React.ReactNode {
  if (column.type === "action") {
    const buttons = (column.buttons ?? []).slice().sort((a, b) => (a.actionOrder ?? 0) - (b.actionOrder ?? 0));
    // busyActionKey identifies one button on one row, so only that button spins; the row's
    // other actions are disabled without a spinner.
    const busyPrefix = `${row.dataSetRecordId}::`;
    const rowBusy = busyActionKey?.startsWith(busyPrefix) ?? false;
    return (
      <div style={{ display: "inline-flex", gap: "6px", flexWrap: "nowrap" }}>
        {buttons.map((btn) => (
          <ActionButton
            key={btn.key}
            config={btn}
            row={row}
            busy={busyActionKey === `${busyPrefix}${btn.key}`}
            rowBusy={rowBusy}
            theme={theme}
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
      <style>{SHIMMER_KEYFRAMES}</style>
      <div style={styles.clip}>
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
      <div className={SCROLL_CLASS} style={styles.tableScroll}>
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
    enableFilter = false,
    onFilterApply,
    onFilterClear,
    dataSourceType,
    nonFilterableColumns,
    accentColor,
    onColumnResizeEnd,
    busyActionKey,
    themePalettes,
    toolbarAlignment,
    onClearSort,
    hasActiveSorts,
  } = props;

  const sx: SectionStyles = sectionStyles ?? {};
  const accent = accentColor?.trim() ? accentColor.trim() : RX.accent11;
  const selectionEnabled = selectionMode !== "None";
  const nonFilterableSet = React.useMemo(
    () => new Set(nonFilterableColumns ?? []),
    [nonFilterableColumns],
  );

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
  // The host recomputes the requested order every render, so an identical array arrives
  // constantly; this remembers the last one to tell a real change from a bare re-render.
  const prevRequestedOrder = React.useRef<string[] | null>(null);
  React.useEffect(() => {
    const incoming = initialColumnOrder ?? defaultOrder;
    const prev = prevRequestedOrder.current;
    prevRequestedOrder.current = incoming;

    // A genuine change to the requested order — a columnConfig `index` edit, or a column
    // added/removed — is compared by contents, not array identity.
    const requestedOrderChanged =
      prev !== null &&
      (prev.length !== incoming.length || prev.some((k, i) => k !== incoming[i]));

    setColumnOrder((current) => {
      // The host's order wins whenever it actually changed, even if it only reorders the same
      // keys — this is what makes a columnConfig `index` reorder the table.
      if (requestedOrderChanged) return incoming;
      // Otherwise it is just a re-render: keep the current order (which may hold a manual
      // drag) while the key set still lines up; adopt the host order if the columns changed.
      const sameKeys =
        current.length === incoming.length && current.every((k) => incoming.includes(k));
      return sameKeys ? current : incoming;
    });
  }, [initialColumnOrder, defaultOrder]);

  const [draggedColumnKey, setDraggedColumnKey] = React.useState<string | null>(null);
  const [dropTargetColumnKey, setDropTargetColumnKey] = React.useState<string | null>(null);

  // Client-side column widths (only populated for columns the user has resized).
  const [columnWidths, setColumnWidths] = React.useState<Record<string, number>>({});
  const [resizingColumnKey, setResizingColumnKey] = React.useState<string | null>(null);

  const beginColumnResize = React.useCallback(
    (key: string, thEl: HTMLTableCellElement, clientX: number, minWidth: number) => {
      const startWidth = thEl.getBoundingClientRect().width;
      const startX = clientX;

      // Resizing one column switches the whole table to `table-layout: fixed`, and under that
      // algorithm every column WITHOUT an explicit width is given an equal share of the
      // remaining space — which collapsed a wide table to a row of ~40px stubs the moment a
      // single column was dragged, and again whenever the container narrowed. Pin the width
      // each column already occupies first, so the switch preserves what the user sees and
      // only the dragged column changes.
      const headerRow = thEl.parentElement;
      const measured: Record<string, number> = {};
      if (headerRow) {
        for (const cell of Array.from(headerRow.querySelectorAll<HTMLElement>("th[data-col-key]"))) {
          const cellKey = cell.dataset.colKey;
          if (!cellKey) continue;
          const width = Math.round(cell.getBoundingClientRect().width);
          if (width > 0) measured[cellKey] = width;
        }
      }

      setResizingColumnKey(key);
      // Existing entries win: a width the user already chose must not be overwritten by a
      // measurement of the same column.
      setColumnWidths((prev) => ({ ...measured, ...prev }));
      // The configured minWidth is a hard floor; 40px is the fallback so a column can never
      // be dragged to nothing.
      const floor = Math.max(40, minWidth);
      let finalWidth = startWidth;

      const onMove = (e: MouseEvent) => {
        finalWidth = Math.max(floor, Math.round(startWidth + (e.clientX - startX)));
        setColumnWidths((prev) => ({ ...prev, [key]: finalWidth }));
      };
      const onUp = () => {
        setResizingColumnKey(null);
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        // Reported once on release rather than per mouse-move: the event carries an output
        // round trip, and a drag would otherwise fire hundreds.
        if (finalWidth !== startWidth) onColumnResizeEnd?.(key, finalWidth);
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    },
    [onColumnResizeEnd],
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

  interface FilterRule {
    id: string;
    columnKey: string;
    operator: string;
    value: unknown;
  }
  const [isFilterOpen, setIsFilterOpen] = React.useState(false);
  const [isSidebarOpen, setIsSidebarOpen] = React.useState(true);
  const [filterDraft, setFilterDraft] = React.useState<{ logicalOperator: "And" | "Or", rules: FilterRule[] }>({ logicalOperator: "And", rules: [] });
  const [appliedFilter, setAppliedFilter] = React.useState<{ logicalOperator: "And" | "Or", rules: FilterRule[] }>({ logicalOperator: "And", rules: [] });

  const handleRemoveFilterStep = (ruleIdToRemove: string) => {
    const newApplied = { ...appliedFilter, rules: appliedFilter.rules.filter(r => r.id !== ruleIdToRemove) };
    setAppliedFilter(newApplied);
    setFilterDraft(newApplied);
    
    if (newApplied.rules.length > 0) {
      if (onFilterApply) onFilterApply(newApplied);
    } else {
      if (onFilterClear) onFilterClear();
    }
  };

  const getOperators = React.useCallback((dataType: string, dsType: "Standard" | "Elastic" | "Other") => {
    const isString = dataType.startsWith("SingleLine.") || dataType.startsWith("MultipleLines.");
    // Lookups are filtered by the related record's NAME (see applyFilter), so they take the
    // text operators rather than the numeric ones their raw GUID would otherwise imply.
    const isLookup = dataType.startsWith("Lookup");
    if (isLookup) {
      if (dsType === "Elastic") return ["BeginsWith", "Equal"];
      return ["Contains", "BeginsWith", "EndsWith", "Equal"];
    }
    if (isString) {
      if (dsType === "Standard") return ["Equal", "NotEqual", "Contains", "BeginsWith", "EndsWith"];
      if (dsType === "Elastic") return ["Equal", "NotEqual", "BeginsWith", "Like"];
      return ["Equal", "BeginsWith"];
    } else if (dataType === "TwoOptions") {
      return ["Equal", "NotEqual"];
    } else {
      if (dsType === "Other") return ["Equal", "GreaterThan", "LessThan"];
      return ["Equal", "NotEqual", "GreaterThan", "LessThan", "GreaterEqual", "LessEqual"];
    }
  }, []);



  // Tanstack table — used only for row/cell modeling, not for fetching.
  const tableColumns = React.useMemo<ColumnDef<TableRow>[]>(
    () =>
      orderedColumns.map((col) => ({
        id: col.key,
        header: col.label,
        accessorFn: (row) => row.values[col.key] ?? "",
        cell: ({ row }) => renderCell(col, row.original, onActionClick, busyActionKey ?? null, themePalettes),
      })),
    [orderedColumns, onActionClick, busyActionKey, themePalettes],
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

  const toolbarJustify =
    toolbarAlignment === "Left" ? "flex-start" : toolbarAlignment === "Center" ? "center" : "flex-end";

  // Accent-tinted "on" state for the toolbar toggles. Derived from the accent colour with
  // color-mix so it tracks a custom accentColor in any CSS format, rather than only the
  // built-in Radix scale.
  const accentActive: React.CSSProperties = {
    background: `color-mix(in srgb, ${accent} 14%, white)`,
    color: accent,
    borderColor: `color-mix(in srgb, ${accent} 35%, white)`,
  };

  const showSkeleton = pendingSkeletonAction !== null || (loading && rows.length === 0) || exporting;
  // A sort or filter is a full re-query: run the progress bar, and stop reporting counts that
  // describe the result set being replaced.
  const progressActive = pendingSkeletonAction !== null && PROGRESS_ACTIONS.has(pendingSkeletonAction);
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

  const hasAppliedFilters = enableFilter && appliedFilter.rules.length > 0;

  return (
    <div style={{ display: "flex", flexDirection: "row", width: containerWidth != null ? `${containerWidth}px` : "100%", height: containerHeight != null ? `${containerHeight}px` : "100%" }}>
    <div
      style={{
        ...styles.root,
        flex: 1,
        minWidth: 0,
        ...sx.root,
      }}
    >
      {/* Shimmer, row hover/selection, and control focus states — none expressible inline. */}
      <style>{componentCss(sx)}</style>

      <div style={styles.clip}>
      {/* Toolbar */}
      <div style={{ ...styles.toolbar, ...sx.toolbar, justifyContent: toolbarJustify }}>
        {enableSearch ? (
          <div className={SEARCH_CLASS} style={styles.searchWrap}>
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
        ) : null}
        {/* No spacer: it used to hold the search box left while pushing the buttons right,
            which contradicted toolbarAlignment. Alignment now governs the whole group, so
            Right puts the search box beside the buttons rather than opposite them. */}
        {enableFilter ? (
          <div style={{ display: "flex", gap: "4px" }}>
            <button
              type="button"
              className={ICON_BTN_CLASS}
              style={{ ...styles.iconButton, ...(isFilterOpen || hasAppliedFilters ? accentActive : {}) }}
              onClick={() => setIsFilterOpen(true)}
              aria-label="Filter records"
              title="Filter records"
            >
              <RadixIcons.MixerHorizontalIcon width={14} height={14} />
            </button>
            {hasAppliedFilters ? (
              <button
                type="button"
                className={ICON_BTN_CLASS}
                style={{ ...styles.iconButton, ...(isSidebarOpen ? accentActive : {}) }}
                onClick={() => setIsSidebarOpen(!isSidebarOpen)}
                aria-label="Toggle applied filters panel"
                title="Toggle applied filters panel"
              >
                <RadixIcons.ViewVerticalIcon width={14} height={14} />
              </button>
            ) : null}
          </div>
        ) : null}
        {/* Only shown while something is sorted — an always-visible control that usually does
            nothing is noise, and its absence is itself the "nothing is sorted" signal. */}
        {hasActiveSorts && onClearSort ? (
          <button
            type="button"
            className={ICON_BTN_CLASS}
            style={styles.iconButton}
            onClick={onClearSort}
            aria-label="Clear sorting"
            title="Clear sorting"
          >
            <RadixIcons.CaretSortIcon width={16} height={16} />
          </button>
        ) : null}
        {enableExport ? (
          <button
            type="button"
            className={ICON_BTN_CLASS}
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
            className={ICON_BTN_CLASS}
            style={styles.iconButton}
            onClick={onRefresh}
            aria-label="Refresh"
            title="Refresh"
          >
            <RadixIcons.ReloadIcon width={14} height={14} />
          </button>
        ) : null}
      </div>

      {/* Active during an export (which walks every page) and during a sort or filter, both
          of which re-query the server. Paging and refresh are shown by the skeleton alone.
          The track keeps its place in the layout either way, so switching it on never shifts
          the header. */}
      {/* Applied filters: a full-width strip under the toolbar rather than a narrow side
          column, so the chips actually have room to sit on one line and wrap only when they
          run out of it. */}
      {hasAppliedFilters && isSidebarOpen ? (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: "10px",
            padding: "8px 16px",
            background: RX.gray2,
            borderBottom: `1px solid ${RX.gray6}`,
            flex: "0 0 auto",
          }}
        >
          <span
            style={{
              flex: "0 0 auto",
              fontSize: "10px",
              fontWeight: 700,
              letterSpacing: "0.08em",
              textTransform: "uppercase",
              color: RX.gray10,
            }}
          >
            Filters
          </span>
          <div style={{ flex: "1 1 auto", minWidth: 0 }}>
            {/* One chip per rule, each reading as a single sentence: FIELD · operator · value.
                The three parts are typed differently rather than merely coloured — the field is
                the strong label, the operator is small uppercase and muted, and the value sits in
                a tinted pill — so the eye separates them without a legend. */}
            <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
              {appliedFilter.rules.map((rule, idx) => {
                const col = columnsByKey[rule.columnKey];
                const label = col ? col.label : rule.columnKey;
                const displayValue =
                  typeof rule.value === "string"
                    ? rule.value
                    : typeof rule.value === "number" || typeof rule.value === "boolean"
                      ? rule.value.toString()
                      : JSON.stringify(rule.value);
                return (
                  <React.Fragment key={rule.id}>
                    {/* The And/Or that joins this rule to the previous one, stated once between
                        chips instead of repeated inside each. */}
                    {idx > 0 ? (
                      <span
                        style={{
                          alignSelf: "center",
                          fontSize: "10px",
                          fontWeight: 700,
                          letterSpacing: "0.08em",
                          textTransform: "uppercase",
                          color: RX.gray10,
                        }}
                      >
                        {appliedFilter.logicalOperator === "Or" ? "or" : "and"}
                      </span>
                    ) : null}
                    <div
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: "6px",
                        maxWidth: "100%",
                        background: RX.white,
                        border: `1px solid ${RX.gray6}`,
                        borderRadius: "999px",
                        padding: "4px 4px 4px 10px",
                        fontSize: "12px",
                        lineHeight: 1.4,
                      }}
                      title={`${label} ${rule.operator} ${displayValue}`}
                    >
                      <span style={{ color: RX.gray12, fontWeight: 600, whiteSpace: "nowrap" }}>{label}</span>
                      <span
                        style={{
                          color: RX.gray10,
                          fontSize: "10px",
                          fontWeight: 600,
                          letterSpacing: "0.06em",
                          textTransform: "uppercase",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {rule.operator}
                      </span>
                      <span
                        style={{
                          background: `color-mix(in srgb, ${accent} 14%, white)`,
                          color: accent,
                          fontWeight: 600,
                          borderRadius: "999px",
                          padding: "1px 8px",
                          maxWidth: "220px",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {displayValue}
                      </span>
                      <button
                        type="button"
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          justifyContent: "center",
                          width: "20px",
                          height: "20px",
                          border: "none",
                          borderRadius: "999px",
                          background: "transparent",
                          cursor: "pointer",
                          color: RX.gray10,
                          flexShrink: 0,
                        }}
                        onMouseOver={(e) => {
                          e.currentTarget.style.color = RX.gray12;
                          e.currentTarget.style.background = RX.gray4;
                        }}
                        onMouseOut={(e) => {
                          e.currentTarget.style.color = RX.gray10;
                          e.currentTarget.style.background = "transparent";
                        }}
                        onClick={() => handleRemoveFilterStep(rule.id)}
                        aria-label={`Remove filter on ${label}`}
                        title="Remove rule"
                      >
                        <RadixIcons.Cross2Icon width={12} height={12} />
                      </button>
                    </div>
                  </React.Fragment>
                );
              })}
            </div>
          </div>
          <button
            type="button"
            style={{
              flex: "0 0 auto",
              border: "none",
              background: "transparent",
              color: accent,
              fontSize: "12px",
              fontWeight: 500,
              cursor: "pointer",
              padding: "2px 4px",
            }}
            onClick={() => {
              setFilterDraft({ logicalOperator: "And", rules: [] });
              setAppliedFilter({ logicalOperator: "And", rules: [] });
              if (onFilterClear) onFilterClear();
            }}
          >
            Clear all
          </button>
        </div>
      ) : null}

      <ProgressBar active={exporting || progressActive} color={progressColor} />

      {/* Table */}
      <div className={SCROLL_CLASS} style={styles.tableScroll}>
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
                        style={{ accentColor: RX.accent9, cursor: "pointer" }}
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
                      // Read back when a resize starts, so every column's current width can be
                      // pinned before the table switches to a fixed layout.
                      data-col-key={col.key}
                      style={thStyle}
                      title={col.sortable ? `${col.label} — click to sort, Shift+click to add a level` : col.label}
                      draggable
                      onDragStart={() => handleDragStart(col.key)}
                      onDragOver={(e) => handleDragOver(e, col.key)}
                      onDragLeave={() => handleDragLeave(col.key)}
                      onDrop={(e) => handleDrop(e, col.key)}
                      onClick={(e) => col.sortable && onToggleSort(col.key, e.shiftKey)}
                    >
                      <span
                        className={DRAG_HANDLE_CLASS}
                        style={styles.dragHandle}
                        title="Drag to reorder"
                        aria-label="Drag to reorder column"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <RadixIcons.DragHandleDots2Icon width={15} height={15} />
                      </span>
                      <span>{flexRender(header.column.columnDef.header, header.getContext())}</span>
                      {sort ? (
                        <span style={{ marginLeft: "6px", color: accent, fontSize: "11px" }}>
                          {sort.direction === "asc" ? "▲" : "▼"}
                          {activeSorts.length > 1 ? <span style={styles.sortBadge}>{sort.index + 1}</span> : null}
                        </span>
                      ) : null}
                      {/* A column with a fixed `width`, or `expandable: false`, gets no handle
                          at all — the size is the maker's decision, not a starting point. */}
                      {enableColumnResize && col.expandable !== false ? (
                        <div
                          style={{
                            ...styles.resizeHandle,
                            ...(resizingColumnKey === col.key ? styles.resizeHandleActive : {}),
                          }}
                          onMouseDown={(e) => {
                            e.stopPropagation();
                            e.preventDefault();
                            beginColumnResize(
                              col.key,
                              e.currentTarget.parentElement as HTMLTableCellElement,
                              e.clientX,
                              col.minWidthPx ?? 0,
                            );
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
            ) : orderedColumns.length === 0 ? (
              // columnConfig drives the columns; with none configured the table is blank.
              <tr style={sx.row}>
                <td
                  colSpan={skeletonColumnCount + (selectionEnabled ? 1 : 0)}
                  style={{ ...styles.td, ...sx.body, ...styles.emptyRow }}
                >
                  No columns to display. Configure columnConfig to add columns.
                </td>
              </tr>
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
                          style={{ accentColor: RX.accent9, cursor: "pointer" }}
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
                          // An action cell operates its buttons only: like the selection
                          // checkbox above, its clicks must not reach the row handler and
                          // toggle selection. Clicks anywhere else in the row still select.
                          onClick={isAction ? (e) => e.stopPropagation() : undefined}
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
          {progressActive ? (
            // Counts belong to the result set being replaced; showing them mid-sort/filter
            // would state a number that is about to be wrong.
            <>Updating…</>
          ) : (
            <>
              {paging.totalCountKnown ? (
                <>
                  Total: <strong>{paging.totalCount}</strong> ·{" "}
                </>
              ) : null}
              Loaded: <strong>{paging.loadedInMemoryCount}</strong> · Showing:{" "}
              <strong>{paging.loadedCount}</strong>
            </>
          )}
        </span>
        <div style={styles.spacer} />
        <label>
          Page size:{" "}
          <select
            className={SELECT_CLASS}
            style={styles.select}
            value={paging.pageSize}
            onChange={(e) => onPageSizeChange(Number(e.target.value))}
            disabled={exporting}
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
          className={ICON_BTN_CLASS}
          style={{ ...styles.iconButton, opacity: paging.hasPrevious && !exporting ? 1 : 0.5 }}
          disabled={!paging.hasPrevious || exporting}
          onClick={onPreviousPage}
          aria-label="Previous page"
          title="Previous page"
        >
          <RadixIcons.ChevronLeftIcon width={14} height={14} />
        </button>
        <button
          type="button"
          className={ICON_BTN_CLASS}
          style={{ ...styles.iconButton, opacity: paging.hasNext && !exporting ? 1 : 0.5 }}
          disabled={!paging.hasNext || exporting}
          onClick={onNextPage}
          aria-label="Next page"
          title="Next page"
        >
          <RadixIcons.ChevronRightIcon width={14} height={14} />
        </button>
      </div>
      </div>
      {isFilterOpen && enableFilter ? (
        <div style={styles.modalOverlay} onClick={() => setIsFilterOpen(false)}>
          <div
            className={SCROLL_CLASS}
            style={styles.modalContent}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={styles.modalHeader}>
              <h3 style={styles.modalTitle}>Filter Records</h3>
              <p style={{ margin: 0, fontSize: "14px", color: RX.gray11 }}>Apply filters to refine the data in the table.</p>
              <button
                type="button"
                style={{ 
                  position: "absolute",
                  top: "16px",
                  right: "16px",
                  padding: "4px",
                  border: "none",
                  background: "transparent",
                  color: RX.gray11,
                  cursor: "pointer",
                  borderRadius: "4px",
                }}
                onMouseOver={(e) => e.currentTarget.style.backgroundColor = RX.gray3}
                onMouseOut={(e) => e.currentTarget.style.backgroundColor = "transparent"}
                onClick={() => setIsFilterOpen(false)}
              >
                <RadixIcons.Cross2Icon width={16} height={16} />
              </button>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: "16px", marginTop: "16px" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
                <span style={{ fontSize: "14px", color: RX.gray11, fontWeight: 500 }}>Match</span>
                <select
                  value={filterDraft.logicalOperator}
                  onChange={(e) => setFilterDraft({ ...filterDraft, logicalOperator: e.target.value as "And" | "Or" })}
                  style={{
                    padding: "6px 8px",
                    borderRadius: "4px",
                    border: `1px solid ${RX.gray6}`,
                    fontSize: "14px",
                    color: RX.gray12,
                    outline: "none",
                    cursor: "pointer",
                    background: RX.white,
                  }}
                >
                  <option value="And">ALL</option>
                  <option value="Or">ANY</option>
                </select>
                <span style={{ fontSize: "14px", color: RX.gray11, fontWeight: 500 }}>of the following rules:</span>
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
                {filterDraft.rules.map((rule, idx) => {
                  const col = columnsByKey[rule.columnKey];
                  const ops = getOperators(col?.dataType || "", dataSourceType ?? "Standard");
                  const isBoolean = col?.dataType === "TwoOptions";
                  const isNumber = col?.dataType.startsWith("Whole") || col?.dataType.startsWith("Decimal") || col?.dataType.startsWith("Currency") || col?.dataType.startsWith("Float");
                  const isDateOnly = col?.dataType === "DateAndTime.DateOnly";
                  const isDateAndTime = col?.dataType === "DateAndTime.DateAndTime";
                  return (
                    <div key={rule.id} style={{ display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap", background: RX.gray2, padding: "8px", borderRadius: "6px", border: `1px solid ${RX.gray6}` }}>
                      <div style={{ padding: "6px 12px", background: RX.white, borderRadius: "4px", fontSize: "13px", color: RX.gray12, fontWeight: 500, border: `1px solid ${RX.gray5}` }}>
                        {col?.label || rule.columnKey}
                      </div>
                      <select
                        value={rule.operator}
                        onChange={(e) => {
                          const newRules = [...filterDraft.rules];
                          newRules[idx].operator = e.target.value;
                          setFilterDraft({ ...filterDraft, rules: newRules });
                        }}
                        style={{ padding: "6px 8px", borderRadius: "4px", border: `1px solid ${RX.gray6}`, fontSize: "13px", outline: "none", minWidth: "110px", background: RX.white, color: RX.gray12 }}
                      >
                        {ops.map(op => <option key={op} value={op}>{op}</option>)}
                      </select>
                      
                      {isBoolean ? (
                        <select
                          value={rule.value === true ? "true" : rule.value === false ? "false" : ""}
                          onChange={(e) => {
                            const newRules = [...filterDraft.rules];
                            newRules[idx].value = e.target.value === "true";
                            setFilterDraft({ ...filterDraft, rules: newRules });
                          }}
                          style={{ flex: 1, padding: "6px 8px", borderRadius: "4px", border: `1px solid ${RX.gray6}`, fontSize: "13px", outline: "none", minWidth: "150px", background: RX.white, color: RX.gray12 }}
                        >
                          <option value="" disabled>Select...</option>
                          <option value="true">True (Yes)</option>
                          <option value="false">False (No)</option>
                        </select>
                      ) : (
                        <input
                          type={isDateOnly ? "date" : isDateAndTime ? "datetime-local" : isNumber ? "number" : "text"}
                          value={(rule.value as string) || ""}
                          onChange={(e) => {
                            const newRules = [...filterDraft.rules];
                            newRules[idx].value = isNumber ? (e.target.value ? Number(e.target.value) : "") : e.target.value;
                            setFilterDraft({ ...filterDraft, rules: newRules });
                          }}
                          placeholder="Enter value..."
                          style={{ flex: 1, padding: "6px 12px", borderRadius: "4px", border: `1px solid ${RX.gray6}`, fontSize: "13px", outline: "none", minWidth: "150px", background: RX.white, color: RX.gray12 }}
                        />
                      )}

                      <button
                        type="button"
                        onClick={() => {
                          const newRules = filterDraft.rules.filter(r => r.id !== rule.id);
                          setFilterDraft({ ...filterDraft, rules: newRules });
                        }}
                        style={{ padding: "6px", border: "none", background: "transparent", color: RX.gray11, cursor: "pointer" }}
                        onMouseOver={(e) => e.currentTarget.style.color = RX.gray12}
                        onMouseOut={(e) => e.currentTarget.style.color = RX.gray11}
                        title="Remove rule"
                      >
                        <RadixIcons.Cross2Icon width={16} height={16} />
                      </button>
                    </div>
                  );
                })}
              </div>

              <div style={{ marginTop: "4px" }}>
                <select
                  value=""
                  onChange={(e) => {
                    if (!e.target.value) return;
                    const colKey = e.target.value;
                    const col = columnsByKey[colKey];
                    if (!col) return;
                    const ops = getOperators(col.dataType, dataSourceType ?? "Standard");
                    setFilterDraft({
                      ...filterDraft,
                      rules: [
                        ...filterDraft.rules,
                        { id: Math.random().toString(36).substring(7), columnKey: colKey, operator: ops[0], value: "" }
                      ]
                    });
                  }}
                  style={{
                    padding: "6px 12px",
                    borderRadius: "4px",
                    border: `1px dashed ${RX.gray8}`,
                    fontSize: "13px",
                    color: RX.gray11,
                    outline: "none",
                    cursor: "pointer",
                    background: "transparent",
                  }}
                >
                  <option value="" disabled>+ Add rule for field...</option>
                  {orderedColumns.map(col => {
                    if (col.type === "action") return null;
                    // A lookup this host never hydrates: any condition on it matches nothing.
                    if (nonFilterableSet.has(col.key)) return null;
                    return <option key={col.key} value={col.key}>{col.label}</option>;
                  })}
                </select>
              </div>

              <div style={{ display: "flex", gap: "8px", marginTop: "24px", justifyContent: "flex-end" }}>
                <button
                  type="button"
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    padding: "0 16px",
                    height: "36px",
                    borderRadius: "6px",
                    border: `1px solid ${RX.gray6}`,
                    background: RX.white,
                    color: RX.gray12,
                    fontSize: "14px",
                    fontWeight: 500,
                    cursor: "pointer",
                    transition: "background-color 0.15s, color 0.15s",
                  }}
                  onMouseOver={(e) => e.currentTarget.style.backgroundColor = RX.gray3}
                  onMouseOut={(e) => e.currentTarget.style.backgroundColor = RX.white}
                  onClick={() => {
                    setFilterDraft({ logicalOperator: "And", rules: [] });
                    setAppliedFilter({ logicalOperator: "And", rules: [] });
                    setIsFilterOpen(false);
                    if (onFilterClear) onFilterClear();
                  }}
                >
                  Clear all
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setIsFilterOpen(false);
                    setAppliedFilter(filterDraft);
                    if (onFilterApply) onFilterApply(filterDraft);
                  }}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    padding: "0 16px",
                    height: "36px",
                    borderRadius: "6px",
                    border: `1px solid ${accent}`,
                    background: accent,
                    color: RX.white,
                    fontSize: "14px",
                    fontWeight: 500,
                    cursor: "pointer",
                    transition: "background-color 0.15s",
                  }}
                  onMouseOver={(e) => e.currentTarget.style.backgroundColor = RX.accent11}
                  onMouseOut={(e) => e.currentTarget.style.backgroundColor = RX.accent9}
                >
                  Apply Filters
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </div>
    </div>
  );
};

export default Datatable;

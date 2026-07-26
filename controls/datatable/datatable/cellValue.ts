// ============================================================================
// Cell display-value readers — pure functions, no React/PCF-runtime deps, so they can be
// unit-tested (index.ts, the control entry, may export only the control class).
// Defensive against every value shape the hosts produce: primitives, EntityReference /
// LookupValue objects, arrays of references (PartyList), and fields that exist on the
// record but never made it into dataset.columns metadata.
// ============================================================================

type EntityRecord = ComponentFramework.PropertyHelper.DataSetApi.EntityRecord;
type DataSetColumn = ComponentFramework.PropertyHelper.DataSetApi.Column;

/** Separator between the entries of a multi-value cell (PartyList, multi-select). */
export const MULTI_VALUE_DELIMITER = ", ";

/**
 * The OData key a lookup's value is carried under: `createdby` travels as `_createdby_value`,
 * with the related record's name in its `…@OData.Community.Display.V1.FormattedValue`
 * annotation. Where a host maps `getFormattedValue` only over the raw payload keys, asking
 * for the bare logical name misses and this name hits.
 *
 * Returns null when the name is already in that form, or is a linked-entity/dotted name.
 */
export function odataLookupKey(logicalName: string): string | null {
  if (!logicalName || logicalName.includes(".")) return null;
  if (logicalName.startsWith("_") && logicalName.endsWith("_value")) return null;
  return `_${logicalName}_value`;
}

/**
 * Display text for a lookup read through its OData `_x_value` key. ONLY the formatted value
 * is accepted: `getValue` on that key returns the raw GUID, which must never be displayed.
 */
function readODataLookupName(record: EntityRecord, logicalName: string): string | null {
  const key = odataLookupKey(logicalName);
  if (!key) return null;
  try {
    const formatted = record.getFormattedValue?.(key);
    if (formatted != null && formatted !== "") return formatted;
  } catch {
    // Not a key this host recognises.
  }
  return null;
}

/**
 * Human-readable name carried by a lookup-ish value, or null when it has none. Never
 * returns an id: a GUID is not display text, and returning it here would also pre-empt the
 * getFormattedValue fallback that usually knows the real name.
 *
 * Array entries are read `.Value` first, matching how DetailsList unpacks a multi-value
 * cell (`(value as DatasetArray<T>).map((i) => i.Value)`), then `.name` for an
 * EntityReference-shaped entry.
 */
export function extractLookupName(raw: unknown): string | null {
  if (raw == null) return null;
  if (Array.isArray(raw)) {
    if (raw.length === 0) return null;
    const names = raw
      .map((item) => {
        if (item != null && typeof item === "object") {
          const entry = item as Record<string, unknown>;
          const value = entry.Value;
          if (typeof value === "string" && value) return value;
          if (typeof value === "number" || typeof value === "boolean") return String(value);
        }
        return extractLookupName(item);
      })
      .filter((n): n is string => !!n);
    return names.length ? names.join(MULTI_VALUE_DELIMITER) : null;
  }
  if (typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    if (typeof obj.name === "string" && obj.name) return obj.name;
    return null;
  }
  if (typeof raw === "string") return raw;
  return null;
}

/**
 * Display text for a field the dataset carries no column metadata for — a field reached
 * only through addColumn or present on the record while dataset.columns omits it (the same
 * metadata gap the config parsers already tolerate). Formatted value first (canvas surfaces
 * values there and it knows lookup names), then the raw value, extracting a lookup name
 * rather than ever showing a GUID. Both accessors are guarded: probing a field the host
 * does not recognise must not abort the row projection.
 */
export function getDisplayValueByFieldName(
  record: EntityRecord,
  fieldName: string,
  dataType?: string,
): string {
  // The OData `_x_value` probe is a lookup-only affordance. Attempting it for every field
  // would spend a guarded host call per blank cell on text/number columns that never carry
  // such a key — a real cost in the row projection, which runs rows × columns.
  const isLookup = (dataType ?? "").startsWith("Lookup");
  let formatted: string | null | undefined;
  try {
    formatted = record.getFormattedValue?.(fieldName);
  } catch {
    // Unknown field on this host — fall through to getValue.
  }
  if (formatted != null && formatted !== "") return formatted;

  let raw: unknown = null;
  try {
    raw = record.getValue(fieldName);
  } catch {
    // Ditto.
  }
  if (raw == null) {
    // Nothing under the bare name — a lookup may still be carried as `_<name>_value`.
    return (isLookup ? readODataLookupName(record, fieldName) : null) ?? "";
  }
  if (typeof raw === "string" || typeof raw === "number" || typeof raw === "boolean") {
    return String(raw);
  }
  return (
    extractLookupName(raw) ??
    (isLookup ? readODataLookupName(record, fieldName) : null) ??
    ""
  );
}

/**
 * Display text for a cell whose column metadata is known.
 *
 * Lookups follow DetailsList's `getCellValue` exactly: read `getValue` first, and if it
 * hands back an ARRAY treat it as a multi-value cell (each entry's `.Value`); for anything
 * else the display text is `getFormattedValue`, which for a lookup is the related record's
 * primary name. Preferring the formatted value over the raw reference's `.name` is the part
 * that matters — it is the value the platform itself renders, so a lookup shows the same
 * text here as in a native grid.
 *
 * The trailing `extractLookupName` is our own safety net, not DetailsList's: where the host
 * leaves the formatted value empty but the record still carries a named reference (seen on
 * canvas collections), falling back keeps the cell populated instead of blank. A GUID is
 * never shown either way.
 */
export function getDisplayValue(record: EntityRecord, column: DataSetColumn): string {
  const logical = column.name;
  const dataType = column.dataType ?? "";
  if (dataType.startsWith("Lookup")) {
    const raw = record.getValue(logical);
    if (Array.isArray(raw)) return extractLookupName(raw) ?? "";
    const formatted = record.getFormattedValue(logical);
    if (formatted != null && formatted !== "") return formatted;
    // The bare logical name came back empty. Canvas carries the lookup under its OData
    // `_<name>_value` key instead, where the annotation holds the related record's name.
    const odataName = readODataLookupName(record, logical);
    if (odataName) return odataName;
    return extractLookupName(raw) ?? "";
  }
  const formatted = record.getFormattedValue(logical);
  if (formatted != null && formatted !== "") return formatted;
  const raw = record.getValue(logical);
  if (raw == null) return "";
  if (typeof raw === "string" || typeof raw === "number" || typeof raw === "boolean") return String(raw);
  const name = extractLookupName(raw);
  return name ?? "";
}

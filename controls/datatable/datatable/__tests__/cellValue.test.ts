import {
  extractLookupName,
  getDisplayValue,
  getDisplayValueByFieldName,
  odataLookupKey,
} from "../cellValue";

type EntityRecord = ComponentFramework.PropertyHelper.DataSetApi.EntityRecord;
type DataSetColumn = ComponentFramework.PropertyHelper.DataSetApi.Column;

/** Minimal record stub: getValue/getFormattedValue backed by two maps; unknown names throw
 * like some hosts do. */
function record(
  raw: Record<string, unknown>,
  formatted: Record<string, string> = {},
): EntityRecord {
  return {
    getRecordId: () => "rid",
    getValue: (name: string) => {
      if (!(name in raw)) throw new Error(`unknown field ${name}`);
      return raw[name];
    },
    getFormattedValue: (name: string) => {
      if (!(name in raw) && !(name in formatted)) throw new Error(`unknown field ${name}`);
      return formatted[name] ?? null;
    },
    getNamedReference: () => undefined,
  } as unknown as EntityRecord;
}

function column(name: string, dataType: string): DataSetColumn {
  return { name, displayName: name, dataType, alias: name, order: 0, visualSizeFactor: 1 } as DataSetColumn;
}

describe("extractLookupName", () => {
  test("reads name from an EntityReference/LookupValue", () => {
    expect(extractLookupName({ id: { guid: "0000" }, name: "Acme Bank", entityType: "account" })).toBe("Acme Bank");
  });

  test("NEVER returns the GUID when name is missing", () => {
    expect(extractLookupName({ id: "0d94a374-9682-4b93-9a13-c0e0d80f1abc", entityType: "account" })).toBeNull();
  });

  test("joins PartyList arrays and passes strings through", () => {
    expect(extractLookupName([{ name: "A" }, { name: "B" }])).toBe("A, B");
    expect(extractLookupName("Plain")).toBe("Plain");
    expect(extractLookupName([])).toBeNull();
    expect(extractLookupName(null)).toBeNull();
  });
});

describe("getDisplayValue (with column metadata)", () => {
  // DetailsList parity: for a non-array lookup the display text is getFormattedValue — the
  // value the platform itself renders — not the raw reference's `.name`.
  test("Lookup column: getFormattedValue wins over the raw reference name", () => {
    const rec = record({ cr8fd_account: { name: "Acme Bank", id: { guid: "0" } } }, { cr8fd_account: "Acme Bank Ltd" });
    expect(getDisplayValue(rec, column("cr8fd_account", "Lookup.Simple"))).toBe("Acme Bank Ltd");
  });

  test("Lookup column: nameless reference falls back to getFormattedValue, not the GUID", () => {
    const rec = record({ cr8fd_account: { id: "abc-123", entityType: "account" } }, { cr8fd_account: "Acme Bank" });
    expect(getDisplayValue(rec, column("cr8fd_account", "Lookup.Simple"))).toBe("Acme Bank");
  });

  test("Lookup column: empty formatted value falls back to the reference name (never blank, never a GUID)", () => {
    const rec = record({ cr8fd_account: { name: "Acme Bank", id: { guid: "0" } } }, { cr8fd_account: "" });
    expect(getDisplayValue(rec, column("cr8fd_account", "Lookup.Simple"))).toBe("Acme Bank");
  });

  // Canvas carries a lookup under its OData key: `createdby` → `_createdby_value`, whose
  // FormattedValue annotation holds the related record's name.
  test("Lookup column: falls back to the OData _x_value key when the bare name is empty", () => {
    const rec = record(
      { createdby: null, _createdby_value: "b717bf84-b815-ed11-b83d-00224856dad4" },
      { createdby: "", _createdby_value: "Ada Lovelace" },
    );
    expect(getDisplayValue(rec, column("createdby", "Lookup.Simple"))).toBe("Ada Lovelace");
  });

  test("Lookup column: the _x_value GUID is NEVER displayed when no formatted name exists", () => {
    // getValue on the OData key returns the raw GUID — it must not leak into the cell.
    const rec = record({ createdby: null, _createdby_value: "b717bf84-b815-ed11-b83d-00224856dad4" });
    expect(getDisplayValue(rec, column("createdby", "Lookup.Simple"))).toBe("");
  });

  test("Lookup column: an ARRAY value is a multi-value cell, each entry read as .Value", () => {
    // DetailsList: `(value as DatasetArray<T>).map((i) => i.Value)`.
    const rec = record(
      { cr8fd_to: [{ Value: "Tony Reichert" }, { Value: "Zoey Lang" }] },
      { cr8fd_to: "ignored for arrays" },
    );
    expect(getDisplayValue(rec, column("cr8fd_to", "Lookup.PartyList"))).toBe("Tony Reichert, Zoey Lang");
  });

  test("Lookup column: array entries shaped as EntityReferences still resolve by name", () => {
    const rec = record({ cr8fd_to: [{ name: "Tony Reichert" }, { name: "Zoey Lang" }] });
    expect(getDisplayValue(rec, column("cr8fd_to", "Lookup.PartyList"))).toBe("Tony Reichert, Zoey Lang");
  });

  test("non-lookup column prefers formatted value", () => {
    const rec = record({ cr8fd_balance: 1234.5 }, { cr8fd_balance: "$1,234.50" });
    expect(getDisplayValue(rec, column("cr8fd_balance", "Currency"))).toBe("$1,234.50");
  });
});

describe("getDisplayValueByFieldName (no column metadata)", () => {
  test("formatted value first — canvas surfaces values there", () => {
    const rec = record({ cr8fd_account: { name: "Acme Bank" } }, { cr8fd_account: "Acme Bank (formatted)" });
    expect(getDisplayValueByFieldName(rec, "cr8fd_account")).toBe("Acme Bank (formatted)");
  });

  test("falls back to raw lookup name when nothing is formatted", () => {
    const rec = record({ cr8fd_account: { name: "Acme Bank", id: { guid: "0" } } });
    expect(getDisplayValueByFieldName(rec, "cr8fd_account")).toBe("Acme Bank");
  });

  test("nameless lookup renders empty, never the GUID", () => {
    const rec = record({ cr8fd_account: { id: "abc-123", entityType: "account" } });
    expect(getDisplayValueByFieldName(rec, "cr8fd_account")).toBe("");
  });

  test("primitives stringify; a field unknown to the host renders empty instead of throwing", () => {
    const rec = record({ cr8fd_age: 42 });
    expect(getDisplayValueByFieldName(rec, "cr8fd_age")).toBe("42");
    expect(getDisplayValueByFieldName(rec, "cr8fd_missing")).toBe("");
  });
});

describe("odataLookupKey", () => {
  test("wraps a plain logical name", () => {
    expect(odataLookupKey("createdby")).toBe("_createdby_value");
    expect(odataLookupKey("cr8fd_account")).toBe("_cr8fd_account_value");
  });

  test("returns null for names that are already OData keys or are linked-entity paths", () => {
    expect(odataLookupKey("_createdby_value")).toBeNull();
    expect(odataLookupKey("account_alias.industry")).toBeNull();
    expect(odataLookupKey("")).toBeNull();
  });
});

describe("getDisplayValueByFieldName — OData probe is lookup-only", () => {
  test("tries _x_value when told the column is a lookup", () => {
    const rec = record({ createdby: null }, { _createdby_value: "Ada Lovelace" });
    expect(getDisplayValueByFieldName(rec, "createdby", "Lookup.Simple")).toBe("Ada Lovelace");
  });

  test("does NOT probe _x_value for a non-lookup column", () => {
    // The key exists on the record, but a text column must never reach for it.
    const rec = record({ cr8fd_note: null }, { _cr8fd_note_value: "should not be read" });
    expect(getDisplayValueByFieldName(rec, "cr8fd_note", "SingleLine.Text")).toBe("");
  });

  test("does NOT probe _x_value when the type is unknown", () => {
    const rec = record({ cr8fd_note: null }, { _cr8fd_note_value: "should not be read" });
    expect(getDisplayValueByFieldName(rec, "cr8fd_note")).toBe("");
  });
});

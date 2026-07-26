import { parseColumnConfig, buildAliasIndex, ORDER_FIELD_ALIASES } from "../columnConfig";

// ---- lightweight mocks of the PCF dataset shapes -------------------------------------------
type Col = { name: string; alias?: string; displayName?: string; dataType?: string };

/** A record whose values come back through getValue (Dataverse, or a properly mapped canvas). */
function directRecord(row: Record<string, unknown>): any {
  return {
    getValue: (n: string) => row[n],
    getFormattedValue: () => null,
    getRecordId: () => "id",
  };
}

/** A canvas record: getValue is null; values arrive through getFormattedValue keyed by col.name. */
function canvasRecord(byColName: Record<string, string>): any {
  return {
    getValue: () => null,
    getFormattedValue: (n: string) => byColName[n] ?? null,
    getRecordId: () => "id",
  };
}

function dataset(columns: Col[], records: any[]): any {
  const recs: Record<string, any> = {};
  const ids: string[] = [];
  records.forEach((r, i) => {
    const id = `r${i}`;
    recs[id] = r;
    ids.push(id);
  });
  return { columns, records: recs, sortedRecordIds: ids };
}

const COLS_DIRECT: Col[] = [
  { name: "logicalName" },
  { name: "index" },
  { name: "visible" },
  { name: "exportable" },
  { name: "displayName" },
];

const COLS_CANVAS: Col[] = [
  { name: "Column1", alias: "logicalName" },
  { name: "Column2", alias: "index" },
  { name: "Column3", alias: "visible" },
  { name: "Column4", alias: "exportable" },
  { name: "Column5", alias: "displayName" },
];

describe("buildAliasIndex", () => {
  test("maps canonical fields for directly-named columns", () => {
    const idx = buildAliasIndex(dataset(COLS_DIRECT, []), ORDER_FIELD_ALIASES);
    expect(idx.logicalName).toBe("logicalName");
    expect(idx.index).toBe("index");
    expect(idx.visible).toBe("visible");
    expect(idx.exportable).toBe("exportable");
    expect(idx.displayName).toBe("displayName");
  });

  test("maps canonical fields via the Canvas alias when names are obfuscated to ColumnN", () => {
    const idx = buildAliasIndex(dataset(COLS_CANVAS, []), ORDER_FIELD_ALIASES);
    expect(idx.logicalName).toBe("Column1");
    expect(idx.index).toBe("Column2");
    expect(idx.visible).toBe("Column3");
    expect(idx.displayName).toBe("Column5");
  });
});

describe("parseColumnConfig", () => {
  test("parses a directly-named columnConfig (Dataverse / mapped canvas)", () => {
    const ds = dataset(COLS_DIRECT, [
      directRecord({ logicalName: "cr8fd_firstname", index: 0, visible: true, exportable: true, displayName: "First Name" }),
      directRecord({ logicalName: "cr8fd_email", index: 1, visible: true, exportable: true, displayName: "Email" }),
      directRecord({ logicalName: "cr8fd_phone2", index: 2, visible: false, exportable: true, displayName: "Phone 2" }),
    ]);
    const rules = parseColumnConfig(ds);
    expect(rules.listed).toEqual(["cr8fd_firstname", "cr8fd_email", "cr8fd_phone2"]);
    expect(rules.visibleOrder).toEqual(["cr8fd_firstname", "cr8fd_email"]); // phone2 hidden
    expect(rules.exportOrder).toContain("cr8fd_phone2");
    expect(rules.labels.get("cr8fd_firstname")).toBe("First Name");
    expect(rules.order.get("cr8fd_email")).toBe(1);
  });

  test("parses a Canvas-obfuscated columnConfig (ColumnN + alias + getFormattedValue)", () => {
    const ds = dataset(COLS_CANVAS, [
      canvasRecord({ Column1: "cr8fd_firstname", Column2: "0", Column3: "true", Column4: "true", Column5: "First Name" }),
      canvasRecord({ Column1: "cr8fd_lastname", Column2: "1", Column3: "true", Column4: "true", Column5: "Last Name" }),
    ]);
    const rules = parseColumnConfig(ds);
    expect(rules.listed).toEqual(["cr8fd_firstname", "cr8fd_lastname"]);
    expect(rules.visibleOrder).toEqual(["cr8fd_firstname", "cr8fd_lastname"]);
    expect(rules.labels.get("cr8fd_lastname")).toBe("Last Name");
    expect(rules.order.get("cr8fd_lastname")).toBe(1);
  });

  test("returns EMPTY rules when logicalName cannot be read (unbound / blank value)", () => {
    const ds = dataset(COLS_DIRECT, [directRecord({ index: 0, visible: true })]);
    expect(parseColumnConfig(ds).listed).toEqual([]);
  });

  test("returns EMPTY rules for an empty dataset (nothing bound)", () => {
    expect(parseColumnConfig(dataset(COLS_DIRECT, [])).listed).toEqual([]);
  });

  test("captures the optional entityAlias per row, only where set", () => {
    const cols: Col[] = [...COLS_DIRECT, { name: "entityAlias" }];
    const ds = dataset(cols, [
      // Column pulled from a linked entity via the two-arg addColumn form.
      directRecord({ logicalName: "industry", index: 0, visible: true, exportable: true, displayName: "Industry", entityAlias: "account_alias" }),
      // Plain column on the primary table — no alias.
      directRecord({ logicalName: "cr8fd_firstname", index: 1, visible: true, exportable: true, displayName: "First Name" }),
    ]);
    const rules = parseColumnConfig(ds);
    expect(rules.entityAliases.get("industry")).toBe("account_alias");
    expect(rules.entityAliases.has("cr8fd_firstname")).toBe(false);
  });

  test("parses records read directly by canonical name even when dataset.columns lists none of them", () => {
    // Reproduces the reported production symptom: the host's column metadata array comes back
    // empty (diagnostics showed `availableColumns: []`) even though the bound collection has
    // real rows using the plain field names. The old buildAliasIndex-gated read gave up before
    // ever calling record.getValue("logicalName"); probing the canonical name directly (as
    // parseActionConfig already does) reads it anyway.
    const ds = dataset([], [
      directRecord({ logicalName: "cr8fd_firstname", index: 11, visible: true, exportable: true, displayName: "First Name" }),
      directRecord({ logicalName: "cr8fd_lastname", index: 0, visible: true, exportable: true, displayName: "Last Name" }),
      directRecord({ logicalName: "cr8fd_phone2", index: 8, visible: false, exportable: true, displayName: "Secondary Phone" }),
    ]);
    const rules = parseColumnConfig(ds);
    expect(rules.listed).toEqual(["cr8fd_lastname", "cr8fd_phone2", "cr8fd_firstname"]);
    expect(rules.visibleOrder).toEqual(["cr8fd_lastname", "cr8fd_firstname"]);
    expect(rules.labels.get("cr8fd_firstname")).toBe("First Name");
    expect(rules.hasVisibleField).toBe(true);
  });

  test("the reported 12-row config parses to 12 listed / 11 visible / 11 exportable", () => {
    const rows: [string, number, boolean, boolean, string][] = [
      ["cr8fd_firstname", 11, true, true, "First Name"],
      ["cr8fd_lastname", 0, true, true, "Last Name"],
      ["cr8fd_email", 2, true, true, "Email"],
      ["cr8fd_company", 3, true, true, "Company"],
      ["cr8fd_city", 4, true, true, "City"],
      ["cr8fd_country", 5, true, true, "Country"],
      ["cr8fd_customerid", 6, true, true, "Customer ID"],
      ["cr8fd_phone1", 7, true, true, "Primary Phone"],
      ["cr8fd_phone2", 8, false, true, "Secondary Phone"],
      ["cr8fd_website", 9, true, true, "Website"],
      ["cr8fd_subscriptiondate", 10, true, true, "Subscribed On"],
      ["cr8fd_index", 0, true, false, "#"],
    ];
    const ds = dataset(
      COLS_DIRECT,
      rows.map(([ln, idx, vis, exp, dn]) =>
        directRecord({ logicalName: ln, index: idx, visible: vis, exportable: exp, displayName: dn })),
    );
    const rules = parseColumnConfig(ds);
    expect(rules.listed).toHaveLength(12);
    expect(rules.visibleOrder).toHaveLength(11);
    expect(rules.visibleOrder).not.toContain("cr8fd_phone2"); // visible:false
    expect(rules.exportOrder).not.toContain("cr8fd_index"); // exportable:false
    expect(rules.labels.get("cr8fd_subscriptiondate")).toBe("Subscribed On");
  });
});

describe("parseColumnConfig — column width rules", () => {
  const cols: Col[] = [
    ...COLS_DIRECT,
    { name: "minWidth" },
    { name: "width" },
    { name: "expandable" },
  ];

  test("reads width, minWidth and expandable; a fixed width locks the column", () => {
    const ds = dataset(cols, [
      // Fixed width → not expandable, whatever the flag says.
      directRecord({ logicalName: "cr8fd_id", index: 0, visible: true, width: 90, expandable: true }),
      // Floor only → still expandable, cannot be dragged below 120.
      directRecord({ logicalName: "cr8fd_firstname", index: 1, visible: true, minWidth: 120 }),
      // Explicitly pinned.
      directRecord({ logicalName: "cr8fd_email", index: 2, visible: true, expandable: false }),
      // Nothing specified → expandable by default.
      directRecord({ logicalName: "cr8fd_city", index: 3, visible: true }),
    ]);
    const rules = parseColumnConfig(ds);

    expect(rules.widths.get("cr8fd_id")).toBe(90);
    expect(rules.minWidths.get("cr8fd_firstname")).toBe(120);
    expect(rules.expandable.get("cr8fd_email")).toBe(false);
    // Unset means "not stated" — buildDataColumns turns that into expandable.
    expect(rules.expandable.has("cr8fd_city")).toBe(false);
    expect(rules.widths.has("cr8fd_city")).toBe(false);
    expect(rules.minWidths.has("cr8fd_city")).toBe(false);
  });

  test("zero and negative widths are ignored rather than pinning a column shut", () => {
    const ds = dataset(cols, [
      directRecord({ logicalName: "cr8fd_a", index: 0, visible: true, width: 0, minWidth: -5 }),
    ]);
    const rules = parseColumnConfig(ds);
    expect(rules.widths.has("cr8fd_a")).toBe(false);
    expect(rules.minWidths.has("cr8fd_a")).toBe(false);
  });
});

import { CONDITION_OPERATOR, searchCondition, translateCondition } from "../filterOperators";

// Values verified against Microsoft.Xrm.Sdk.Query.ConditionOperator. These are the codes the
// server acts on, and a wrong one is a valid operator that returns confidently wrong rows —
// so they are asserted literally rather than referenced symbolically.
describe("CONDITION_OPERATOR codes match the Dataverse enum", () => {
  test("comparison operators", () => {
    expect(CONDITION_OPERATOR.Equal).toBe(0);
    expect(CONDITION_OPERATOR.NotEqual).toBe(1);
    expect(CONDITION_OPERATOR.GreaterThan).toBe(2);
    expect(CONDITION_OPERATOR.LessThan).toBe(3);
    expect(CONDITION_OPERATOR.GreaterEqual).toBe(4);
    expect(CONDITION_OPERATOR.LessEqual).toBe(5);
  });

  test("Like is 6 — 8 is In, which is what search was wrongly sending", () => {
    expect(CONDITION_OPERATOR.Like).toBe(6);
    expect(CONDITION_OPERATOR.In).toBe(8);
    expect(CONDITION_OPERATOR.Like).not.toBe(CONDITION_OPERATOR.In);
  });

  test("string operators are 54 / 56, not the 51 / 53 previously used", () => {
    expect(CONDITION_OPERATOR.BeginsWith).toBe(54);
    expect(CONDITION_OPERATOR.EndsWith).toBe(56);
    // 51 is EqualUserLanguage and 53 is OlderThanXMonths — both valid, both wrong here.
    expect(CONDITION_OPERATOR.BeginsWith).not.toBe(51);
    expect(CONDITION_OPERATOR.EndsWith).not.toBe(53);
  });

  test("date operators", () => {
    expect(CONDITION_OPERATOR.On).toBe(25);
    expect(CONDITION_OPERATOR.OnOrBefore).toBe(26);
  });
});

describe("searchCondition", () => {
  // The host renders Like as OData contains(field,'term'), so the term goes across BARE.
  // A SQL-style %term% arrived as literal text and the server rejected it:
  // "Syntax error: character '%' is not valid at position ...".
  test("sends Like with the bare term — no % wildcards", () => {
    expect(searchCondition("kiran", "SingleLine.Text")).toEqual({ operator: 6, value: "kiran" });
  });

  test("an unknown data type is treated as text, so an unmapped column is still searched", () => {
    expect(searchCondition("kiran")).toEqual({ operator: 6, value: "kiran" });
  });

  test("a lookup is searched as text (the host matches the related record's name)", () => {
    expect(searchCondition("kiran", "Lookup.Simple")).toEqual({ operator: 6, value: "kiran" });
  });

  test("a numeric column uses Equal when the term is a number", () => {
    expect(searchCondition("36483", "Whole.None")).toEqual({ operator: 0, value: 36483 });
    expect(searchCondition("12.5", "Decimal")).toEqual({ operator: 0, value: 12.5 });
  });

  test("a numeric column is SKIPPED when the term is not a number", () => {
    // contains() on a number is a hard server error, and one such column used to fail the
    // whole search rather than simply not matching.
    expect(searchCondition("aandersen@herman.net", "Whole.None")).toBeNull();
    expect(searchCondition("smith", "Decimal")).toBeNull();
  });

  test("dates and choices are skipped — free text has no meaningful match there", () => {
    expect(searchCondition("kiran", "DateAndTime.DateAndTime")).toBeNull();
    expect(searchCondition("kiran", "TwoOptions")).toBeNull();
    expect(searchCondition("kiran", "OptionSet")).toBeNull();
  });
});

describe("translateCondition — text", () => {
  const text = { isText: true };

  // Each maps to its own OData function — contains(), startswith(), endswith() — every one
  // taking the bare substring. Wildcards in the value are a syntax error, not a pattern.
  test("Contains, BeginsWith and EndsWith use their own operators, with bare values", () => {
    expect(translateCondition("Contains", "abc", text)).toEqual({ operator: 6, value: "abc" });
    expect(translateCondition("BeginsWith", "abc", text)).toEqual({ operator: 54, value: "abc" });
    expect(translateCondition("EndsWith", "abc", text)).toEqual({ operator: 56, value: "abc" });
    expect(translateCondition("Like", "abc", text)).toEqual({ operator: 6, value: "abc" });
  });

  test("no operator ever emits a % wildcard in its value", () => {
    for (const op of ["Contains", "BeginsWith", "EndsWith", "Like"]) {
      expect(String(translateCondition(op, "abc", text).value)).not.toContain("%");
    }
  });

  test("the full-text Contains code (49) is never emitted — it errors on ordinary columns", () => {
    expect(translateCondition("Contains", "abc", text).operator).not.toBe(49);
  });

  test("Equal and NotEqual stay exact on text", () => {
    expect(translateCondition("Equal", "abc", text)).toEqual({ operator: 0, value: "abc" });
    expect(translateCondition("NotEqual", "abc", text)).toEqual({ operator: 1, value: "abc" });
  });
});

describe("translateCondition — numbers and dates", () => {
  test("numeric comparisons pass through untouched", () => {
    expect(translateCondition("GreaterThan", 1000)).toEqual({ operator: 2, value: 1000 });
    expect(translateCondition("LessEqual", 42)).toEqual({ operator: 5, value: 42 });
    expect(translateCondition("NotEqual", 7)).toEqual({ operator: 1, value: 7 });
  });

  test("a date-only Equal becomes On, so it matches any time within the day", () => {
    expect(translateCondition("Equal", "2026-04-09", { isDateOnly: true }))
      .toEqual({ operator: 25, value: "2026-04-09" });
  });

  test("a date-only NotEqual stays NotEqual and never becomes OnOrBefore", () => {
    const result = translateCondition("NotEqual", "2026-04-09", { isDateOnly: true });
    expect(result.operator).toBe(1);
    // 26 is OnOrBefore — sending it would have returned every earlier record.
    expect(result.operator).not.toBe(26);
  });

  test("a wildcard is never added to a non-text column", () => {
    expect(translateCondition("Contains", 500).value).toBe(500);
  });
});

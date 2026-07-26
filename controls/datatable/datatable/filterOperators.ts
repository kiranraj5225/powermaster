// ============================================================================
// Dataverse ConditionOperator codes, and the translation from the maker-facing operator
// names to what actually goes on the wire.
//
// The numbers come from Microsoft.Xrm.Sdk.Query.ConditionOperator. Getting one wrong does not
// fail loudly — the host sends a different, valid operator and returns confidently wrong
// rows. Search was doing exactly that: it sent 8 (In) with a "%term%" wildcard, because 8 was
// mistaken for Like. Both the search and filter paths now translate through here so they
// cannot drift apart again.
// ============================================================================

/** Verified against learn.microsoft.com/dotnet/api/microsoft.xrm.sdk.query.conditionoperator */
export const CONDITION_OPERATOR = {
  Equal: 0,
  NotEqual: 1,
  GreaterThan: 2,
  LessThan: 3,
  GreaterEqual: 4,
  LessEqual: 5,
  /** Pattern match. The wildcard lives in the value: %x% / x% / %x. */
  Like: 6,
  /** NOT Like — 7 — is absent from the PCF supported subset, so it is not offered. */
  In: 8,
  On: 25,
  OnOrBefore: 26,
  OnOrAfter: 27,
  /**
   * Full-text Contains. Only valid on columns enabled for full-text indexing — in Dataverse
   * that is the KBArticle table alone, and anything else raises a generic SQL error. Never
   * emit this: `Contains` is expressed as Like with %x% wildcards instead.
   */
  ContainsFullText: 49,
  BeginsWith: 54,
  EndsWith: 56,
} as const;

/** Operator names the filter panel offers. */
export type OperatorName =
  | "Equal"
  | "NotEqual"
  | "GreaterThan"
  | "LessThan"
  | "GreaterEqual"
  | "LessEqual"
  | "Like"
  | "Contains"
  | "BeginsWith"
  | "EndsWith";

export interface TranslatedCondition {
  operator: number;
  value: string | number | boolean;
}

/**
 * Translates one operator plus its value into the code and value to send.
 *
 * String matching is always expressed as `Like` with an explicit wildcard rather than the
 * dedicated BeginsWith/EndsWith/Contains codes: those are inconsistently implemented across
 * hosts, and the full-text `Contains` is outright invalid on ordinary columns. `Like` with a
 * wildcard is the same match, in the form every source honours.
 *
 * `isDateOnly` marks a value the user picked from a date control (YYYY-MM-DD). A stored
 * datetime is almost never exactly midnight, so a literal Equal against it matches nothing;
 * `On` matches any time within that day.
 */
export function translateCondition(
  operatorName: string,
  value: string | number | boolean,
  opts: { isText?: boolean; isDateOnly?: boolean } = {},
): TranslatedCondition {
  const text = String(value);

  if (opts.isText) {
    // Values go across BARE. The host renders these operators as the OData functions
    // contains() / startswith() / endswith(), which take the substring itself — a SQL-style
    // `%term%` arrives as literal text and the server rejects it with
    // "Syntax error: character '%' is not valid at position …".
    switch (operatorName) {
      case "Contains":
      case "Like":
        return { operator: CONDITION_OPERATOR.Like, value: text };
      case "BeginsWith":
        return { operator: CONDITION_OPERATOR.BeginsWith, value: text };
      case "EndsWith":
        return { operator: CONDITION_OPERATOR.EndsWith, value: text };
      default:
        break;
    }
  }

  if (opts.isDateOnly) {
    // Only Equal has a correct day-wise counterpart in the PCF subset. NotEqual is left as
    // NotEqual: the true opposite is NotOn (52), which the subset does not include, and the
    // previous code sent 26 — OnOrBefore — which silently returned every earlier record.
    if (operatorName === "Equal") return { operator: CONDITION_OPERATOR.On, value };
  }

  const direct: Record<string, number> = {
    Equal: CONDITION_OPERATOR.Equal,
    NotEqual: CONDITION_OPERATOR.NotEqual,
    GreaterThan: CONDITION_OPERATOR.GreaterThan,
    LessThan: CONDITION_OPERATOR.LessThan,
    GreaterEqual: CONDITION_OPERATOR.GreaterEqual,
    LessEqual: CONDITION_OPERATOR.LessEqual,
    Like: CONDITION_OPERATOR.Like,
    Contains: CONDITION_OPERATOR.Like,
    BeginsWith: CONDITION_OPERATOR.BeginsWith,
    EndsWith: CONDITION_OPERATOR.EndsWith,
  };
  return { operator: direct[operatorName] ?? CONDITION_OPERATOR.Equal, value };
}

/** Column data types a free-text term can be matched against as text. */
function isTextType(dataType: string): boolean {
  return (
    dataType.startsWith("SingleLine.") ||
    dataType.startsWith("MultipleLines") ||
    dataType.startsWith("Multiple") ||
    dataType.startsWith("Lookup") ||
    dataType === ""
  );
}

function isNumericType(dataType: string): boolean {
  return (
    dataType.startsWith("Whole") ||
    dataType.startsWith("Decimal") ||
    dataType.startsWith("Currency") ||
    dataType.startsWith("FP")
  );
}

/**
 * The condition a free-text search sends for one column, or null when the column cannot be
 * searched with this term at all.
 *
 * **No `%` wildcards.** The host translates `Like` into the OData function
 * `contains(field,'term')`, which already means "contains" — a wrapped value arrives as the
 * literal text `%term%` and the server rejects it:
 * `Syntax error: character '%' is not valid at position …`. The wildcard belongs to SQL-style
 * LIKE, not to the function the host emits.
 *
 * Non-text columns are handled by type rather than blindly: `contains()` is invalid on a
 * number, so a numeric column is matched with Equal when the term is a number, and skipped
 * when it is not — searching "smith" cannot match a numeric column, and asking the server
 * anyway only earns an error.
 */
export function searchCondition(term: string, dataType = ""): TranslatedCondition | null {
  if (isTextType(dataType)) {
    return { operator: CONDITION_OPERATOR.Like, value: term };
  }
  if (isNumericType(dataType)) {
    const asNumber = Number(term);
    if (!Number.isFinite(asNumber) || term.trim() === "") return null;
    return { operator: CONDITION_OPERATOR.Equal, value: asNumber };
  }
  // Dates, choices and booleans have no meaningful free-text match.
  return null;
}

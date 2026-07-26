// ============================================================================
// visibleWhen / enabledWhen rule compilation — pure functions, no React/PCF-runtime deps so
// they can be unit-tested (index.ts, the control entry, may export only the control class).
//
// Makers write these in a Power Apps property pane, so they reach for Power Fx operators
// (`=`, `<>`, `And`, `Or`, `Not`) even though the expression is evaluated as JavaScript.
// Accepting both spellings is the difference between a rule that works and one that silently
// disables every button — a bare `=` is an ASSIGNMENT in JavaScript, so `balance = 0`
// evaluates to 0, which is falsy, and the button never enables.
// ============================================================================

/**
 * Rewrites Power Fx comparison and logical operators into their JavaScript equivalents,
 * leaving anything inside a quoted string untouched so `name = "a = b"` is not mangled.
 *
 * Handled: `=` → `===`, `<>` → `!==`, and the word operators `And`/`Or`/`Not` (any casing).
 * Already-valid JavaScript passes through unchanged: `===`, `==`, `!=`, `>=`, `<=`, `&&`,
 * `||` and `!` are all preserved.
 */
export function normalizeExpression(expr: string): string {
  // Word operators, only as whole words so a column called `Android` or `Order` survives.
  const words = (segment: string): string =>
    segment
      .replace(/\bAnd\b/gi, "&&")
      .replace(/\bOr\b/gi, "||")
      .replace(/\bNot\b/gi, "!");

  let out = "";
  // Code between string literals is buffered so the word rewrite can be applied to it alone —
  // running it over the finished string would corrupt literals like 'And/Or'.
  let buffer = "";
  let i = 0;

  const flush = (): void => {
    out += words(buffer);
    buffer = "";
  };

  while (i < expr.length) {
    const ch = expr[i];

    // Copy string literals verbatim, including their escapes.
    if (ch === '"' || ch === "'") {
      flush();
      const quote = ch;
      out += ch;
      i++;
      while (i < expr.length) {
        out += expr[i];
        if (expr[i] === "\\") {
          if (i + 1 < expr.length) {
            out += expr[i + 1];
            i += 2;
            continue;
          }
        } else if (expr[i] === quote) {
          i++;
          break;
        }
        i++;
      }
      continue;
    }

    // `<>` is Power Fx for "not equal".
    if (ch === "<" && expr[i + 1] === ">") {
      buffer += "!==";
      i += 2;
      continue;
    }

    // A lone `=` is Power Fx equality. Leave `==`, `===`, `!=`, `>=`, `<=` alone.
    if (ch === "=") {
      const prev = expr[i - 1];
      const next = expr[i + 1];
      const partOfOperator =
        prev === "=" || prev === "!" || prev === "<" || prev === ">" || next === "=";
      if (!partOfOperator) {
        buffer += "===";
        i++;
        continue;
      }
    }

    buffer += ch;
    i++;
  }
  flush();
  return out;
}

/**
 * Scope object for the compiled expression.
 *
 * `with (row)` throws a ReferenceError for any identifier the row does not carry, which turns
 * a maker's typo — or a reference to a column they simply did not list in columnConfig — into
 * a rule that always returns false, with nothing to distinguish it from a legitimately false
 * condition. This proxy answers `has` for unknown names so they resolve to `undefined`
 * instead of throwing, while still letting real globals (`Math`, `Date`) fall through.
 */
function scopeFor(row: Record<string, unknown>): Record<string, unknown> {
  return new Proxy(row, {
    has(target, key) {
      if (typeof key !== "string") return key in target;
      if (key in target) return true;
      // Claim unknown identifiers so they evaluate to undefined rather than throwing; let
      // anything that is a real global resolve normally.
      return !(key in globalThis);
    },
    get(target, key) {
      // `with` consults Symbol.unscopables; returning undefined keeps every name in scope.
      if (key === Symbol.unscopables) return undefined;
      return target[key as string];
    },
  });
}

export type CompiledRule = (row: Record<string, unknown>) => boolean;

/**
 * Compiles a maker expression into a predicate over a row's values. Returns undefined when
 * there is nothing to compile, so the caller can treat "no rule" as "always true".
 *
 * `onError` reports a rule that fails to parse or throws while running, so a broken condition
 * is visible in diagnostics instead of silently hiding every button.
 */
export function compileRule(
  expr: string | undefined,
  onError?: (message: string, expression: string) => void,
): CompiledRule | undefined {
  if (!expr) return undefined;
  const trimmed = expr.trim();
  if (!trimmed) return undefined;
  if (/^true$/i.test(trimmed)) return () => true;
  if (/^false$/i.test(trimmed)) return () => false;

  const source = normalizeExpression(trimmed);
  try {
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    const fn = new Function("__scope", `with(__scope){ return (${source}); }`) as (
      scope: Record<string, unknown>,
    ) => unknown;
    return (row) => {
      try {
        return !!fn(scopeFor(row));
      } catch (error) {
        onError?.(error instanceof Error ? error.message : String(error), trimmed);
        return false;
      }
    };
  } catch (error) {
    onError?.(error instanceof Error ? error.message : String(error), trimmed);
    return undefined;
  }
}

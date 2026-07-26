import { compileRule, normalizeExpression } from "../expressions";

describe("normalizeExpression — Power Fx operators become JavaScript", () => {
  test("a lone = becomes ===, which is the whole bug: = alone is an assignment", () => {
    expect(normalizeExpression("cr8fd_balance = 0")).toBe("cr8fd_balance === 0");
  });

  test("<> becomes !==", () => {
    expect(normalizeExpression("status <> 'Closed'")).toBe("status !== 'Closed'");
  });

  test("And / Or / Not become && / || / !, any casing", () => {
    expect(normalizeExpression("a = 1 And b = 2")).toBe("a === 1 && b === 2");
    expect(normalizeExpression("a = 1 or b = 2")).toBe("a === 1 || b === 2");
    expect(normalizeExpression("NOT active")).toBe("! active");
  });

  test("already-valid JavaScript is left alone", () => {
    expect(normalizeExpression("a === 1 && b !== 2")).toBe("a === 1 && b !== 2");
    expect(normalizeExpression("a >= 1 && b <= 2")).toBe("a >= 1 && b <= 2");
    expect(normalizeExpression("a != 1")).toBe("a != 1");
    expect(normalizeExpression("a == 1")).toBe("a == 1");
  });

  test("operators inside string literals are not rewritten", () => {
    expect(normalizeExpression('note = "a = b"')).toBe('note === "a = b"');
    expect(normalizeExpression(`label = 'And/Or'`)).toBe(`label === 'And/Or'`);
  });

  test("column names containing the word operators survive", () => {
    // `Android` and `Order` must not be shredded into `!droid` / `||der`.
    expect(normalizeExpression("Android = 1")).toBe("Android === 1");
    expect(normalizeExpression("Order = 2")).toBe("Order === 2");
  });
});

describe("compileRule", () => {
  test("evaluates Power Fx and JavaScript spellings identically", () => {
    const fx = compileRule("cr8fd_balance = 0");
    const js = compileRule("cr8fd_balance === 0");
    expect(fx?.({ cr8fd_balance: 0 })).toBe(true);
    expect(js?.({ cr8fd_balance: 0 })).toBe(true);
    expect(fx?.({ cr8fd_balance: 25 })).toBe(false);
    expect(js?.({ cr8fd_balance: 25 })).toBe(false);
  });

  test("the old single-= behaviour is gone (it assigned and returned falsy 0)", () => {
    const rule = compileRule("cr8fd_balance = 0");
    // Under the old compiler this returned false for EVERY row, because `balance = 0`
    // assigned 0 and 0 is falsy. It must now be a comparison.
    expect(rule?.({ cr8fd_balance: 0 })).toBe(true);
  });

  test("literal true / false short-circuit", () => {
    expect(compileRule("true")?.({})).toBe(true);
    expect(compileRule("false")?.({})).toBe(false);
    expect(compileRule("TRUE")?.({})).toBe(true);
  });

  test("an unknown column is undefined, not a thrown ReferenceError", () => {
    const onError = jest.fn();
    const rule = compileRule("cr8fd_missing = 5", onError);
    expect(rule?.({ cr8fd_present: 1 })).toBe(false);
    // Resolving to undefined is a clean false; it must not be reported as a failure.
    expect(onError).not.toHaveBeenCalled();
  });

  test("a null value compares as the maker expects", () => {
    expect(compileRule("approver <> null")?.({ approver: null })).toBe(false);
    expect(compileRule("approver <> null")?.({ approver: "Kiran" })).toBe(true);
  });

  test("compound conditions over several columns", () => {
    const rule = compileRule("amount > 1000 And status = 'Approved'");
    expect(rule?.({ amount: 2500, status: "Approved" })).toBe(true);
    expect(rule?.({ amount: 500, status: "Approved" })).toBe(false);
    expect(rule?.({ amount: 2500, status: "Draft" })).toBe(false);
  });

  test("real globals still resolve inside a rule", () => {
    expect(compileRule("Math.abs(delta) > 5")?.({ delta: -9 })).toBe(true);
    expect(compileRule("Math.abs(delta) > 5")?.({ delta: -2 })).toBe(false);
  });

  test("blank and undefined expressions compile to nothing (caller treats as always true)", () => {
    expect(compileRule(undefined)).toBeUndefined();
    expect(compileRule("")).toBeUndefined();
    expect(compileRule("   ")).toBeUndefined();
  });

  test("a syntactically broken rule reports instead of failing silently", () => {
    const onError = jest.fn();
    const rule = compileRule("amount >>> ", onError);
    if (rule) expect(rule({ amount: 1 })).toBe(false);
    expect(onError).toHaveBeenCalled();
  });

  test("a rule that throws at runtime is reported and treated as false", () => {
    const onError = jest.fn();
    const rule = compileRule("customer.name = 'x'", onError);
    // `customer` is undefined, so reading `.name` throws — reported, not swallowed.
    expect(rule?.({})).toBe(false);
    expect(onError).toHaveBeenCalled();
  });
});

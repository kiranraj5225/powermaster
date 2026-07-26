import { nextSorting, type SortEntry } from "../sorting";

const asc = (name: string): SortEntry => ({ name, sortDirection: 0 });
const desc = (name: string): SortEntry => ({ name, sortDirection: 1 });

describe("nextSorting — plain click (single-column cycle)", () => {
  test("unsorted column → ascending, replacing any other sorts", () => {
    expect(nextSorting([asc("a"), desc("b")], "c", false)).toEqual([asc("c")]);
  });

  test("ascending → descending", () => {
    expect(nextSorting([asc("a")], "a", false)).toEqual([desc("a")]);
  });

  test("descending → unsorted", () => {
    expect(nextSorting([desc("a")], "a", false)).toEqual([]);
  });

  test("clicking a column that was one level of a multi-sort collapses to just it", () => {
    // 'b' was ascending inside a two-column sort; a plain click drops 'a' and cycles 'b'.
    expect(nextSorting([asc("a"), asc("b")], "b", false)).toEqual([desc("b")]);
  });
});

describe("nextSorting — shift click (additive multi-sort)", () => {
  test("adds a new column as a trailing ascending level", () => {
    expect(nextSorting([asc("a")], "b", true)).toEqual([asc("a"), asc("b")]);
  });

  test("cycles an existing level ascending → descending in place", () => {
    expect(nextSorting([asc("a"), asc("b")], "b", true)).toEqual([asc("a"), desc("b")]);
  });

  test("removes a level on the third shift-click (descending → gone), keeping order", () => {
    expect(nextSorting([asc("a"), desc("b"), asc("c")], "b", true)).toEqual([asc("a"), asc("c")]);
  });

  test("priority order is preserved as levels accrue", () => {
    let s = nextSorting([], "a", true);
    s = nextSorting(s, "b", true);
    s = nextSorting(s, "c", true);
    expect(s).toEqual([asc("a"), asc("b"), asc("c")]);
  });
});

describe("nextSorting — purity", () => {
  test("does not mutate the input array or its entries", () => {
    const input = [asc("a")];
    const snapshot = JSON.parse(JSON.stringify(input));
    nextSorting(input, "a", false);
    nextSorting(input, "b", true);
    expect(input).toEqual(snapshot);
  });
});

// ============================================================================
// Sort-state reducer — pure function, no React/PCF-runtime deps, so it can be unit-tested
// (index.ts, the control entry, may export only the control class). Consumed by index.ts'
// toggleSort, which applies the returned array onto the live dataset.sorting.
// ============================================================================

// sortDirection mirrors ComponentFramework SortDirection: 0 = ascending, 1 = descending.
export interface SortEntry {
  name: string;
  sortDirection: number;
}

/**
 * The sort array after a header interaction, supporting multi-column sort.
 *
 * - **Plain click** (`additive = false`): sort by this column alone, cycling
 *   unsorted → ascending → descending → unsorted. Any other active sorts are dropped, so a
 *   single click always yields a one-column order the user can reason about.
 * - **Shift+click** (`additive = true`): keep the existing sorts and fold this column in as
 *   an additional level — appended ascending, then cycled ascending → descending → removed on
 *   repeat shift-clicks. The array order is the sort priority the server receives.
 *
 * Never mutates `current`; returns a fresh array of fresh entries.
 */
export function nextSorting(current: SortEntry[], sortName: string, additive: boolean): SortEntry[] {
  const sorting = current.map((s) => ({ ...s }));
  const idx = sorting.findIndex((s) => s.name === sortName);

  if (additive) {
    if (idx < 0) {
      sorting.push({ name: sortName, sortDirection: 0 });
    } else if (sorting[idx].sortDirection === 0) {
      sorting[idx].sortDirection = 1;
    } else {
      sorting.splice(idx, 1);
    }
    return sorting;
  }

  const prevDir = idx >= 0 ? sorting[idx].sortDirection : undefined;
  if (prevDir === undefined) return [{ name: sortName, sortDirection: 0 }];
  if (prevDir === 0) return [{ name: sortName, sortDirection: 1 }];
  return [];
}

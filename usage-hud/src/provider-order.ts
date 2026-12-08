/**
 * Helpers for persisting, normalizing, sorting, and reordering providers.
 */

export function parseProviderIdList(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return Array.from(
          new Set(
            parsed
              .filter((v): v is string => typeof v === "string")
              .map((v) => v.trim())
              .filter(Boolean),
          ),
        );
      }
    } catch {
      // fall through to comma-separated parse
    }
  }
  return Array.from(
    new Set(
      trimmed
        .split(",")
        .map((v) => v.trim())
        .filter(Boolean),
    ),
  );
}

export function serializeProviderIdList(ids: string[]): string {
  return Array.from(new Set(ids.map((v) => v.trim()).filter(Boolean))).join(
    ",",
  );
}

/**
 * Sort items using a user-defined provider order first, falling back to a
 * default rank map and preserving relative order for any remaining items.
 */
export function sortByProviderOrder<T>(
  items: readonly T[],
  getProviderId: (item: T) => string,
  customOrder: readonly string[],
  fallbackOrder?: ReadonlyMap<string, number>,
): T[] {
  const customRank = new Map<string, number>();
  for (const id of customOrder) {
    const trimmed = id.trim();
    if (trimmed && !customRank.has(trimmed)) {
      customRank.set(trimmed, customRank.size);
    }
  }

  return items
    .map((item, idx) => ({ item, idx }))
    .sort((a, b) => {
      const idA = getProviderId(a.item);
      const idB = getProviderId(b.item);
      const rankA = customRank.get(idA);
      const rankB = customRank.get(idB);
      if (rankA !== undefined && rankB !== undefined) {
        if (rankA !== rankB) return rankA - rankB;
        return a.idx - b.idx;
      }
      if (rankA !== undefined) return -1;
      if (rankB !== undefined) return 1;

      if (fallbackOrder) {
        const fbA = fallbackOrder.get(idA) ?? Number.MAX_SAFE_INTEGER;
        const fbB = fallbackOrder.get(idB) ?? Number.MAX_SAFE_INTEGER;
        if (fbA !== fbB) return fbA - fbB;
      }
      return a.idx - b.idx;
    })
    .map((entry) => entry.item);
}

/**
 * Move an element from `fromIndex` to `toIndex`, returning a new array.
 */
export function reorderIds(
  ids: readonly string[],
  fromIndex: number,
  toIndex: number,
): string[] {
  if (
    fromIndex === toIndex ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= ids.length ||
    toIndex >= ids.length
  ) {
    return [...ids];
  }
  const next = [...ids];
  const [moved] = next.splice(fromIndex, 1);
  if (moved === undefined) return [...ids];
  next.splice(toIndex, 0, moved);
  return next;
}

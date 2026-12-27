import { useCallback, useLayoutEffect, useState } from 'react';

const ITEM_SELECTOR = '[data-select-id]';

const EMPTY_IDS: ReadonlySet<string> = new Set<string>();

function sameIds(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const id of a) {
    if (!b.has(id)) return false;
  }
  return true;
}

/**
 * Card-content gate for the scrollable `.lh-atlas-grid`.
 *
 * The grid renders a shell `<button data-select-id=...>` for every filtered item;
 * callers only mount a shell's inner content when `nearIds.has(id)`. Items intersecting
 * the grid viewport or the one-screen preload area below it are near. The grid element
 * itself is the IntersectionObserver root, so window scroll is never involved.
 *
 * `itemsKey` must change whenever the set or order of card ids changes.
 */
export function useLazyAtlas(itemsKey: string): {
  gridRef: (node: HTMLDivElement | null) => void;
  nearIds: ReadonlySet<string>;
} {
  const [grid, setGrid] = useState<HTMLDivElement | null>(null);
  const [nearIds, setNearIds] = useState<ReadonlySet<string>>(() => EMPTY_IDS);
  const gridRef = useCallback((node: HTMLDivElement | null) => {
    setGrid(node);
  }, []);

  useLayoutEffect(() => {
    if (grid === null) {
      setNearIds((previous) => (previous.size === 0 ? previous : EMPTY_IDS));
      return;
    }

    const items = Array.from(grid.querySelectorAll<HTMLElement>(ITEM_SELECTOR));
    const idOf = (element: Element): string | null => {
      const id = element.getAttribute('data-select-id');
      return id !== null && id.length > 0 ? id : null;
    };

    if (typeof IntersectionObserver === 'undefined') {
      // Without the observer the only safe fallback is to load everything.
      const all = new Set<string>();
      for (const item of items) {
        const id = idOf(item);
        if (id !== null) all.add(id);
      }
      setNearIds((previous) => (sameIds(previous, all) ? previous : all));
      return;
    }

    // Seed synchronously from geometry so visible cards are never blank for a frame:
    // the grid viewport plus one grid-height of preload below it, never from above.
    const gridRect = grid.getBoundingClientRect();
    const preloadBottom = gridRect.bottom + grid.clientHeight;
    const seeded = new Set<string>();
    for (const item of items) {
      const id = idOf(item);
      if (id === null) continue;
      const rect = item.getBoundingClientRect();
      if (rect.top < preloadBottom && rect.bottom > gridRect.top) seeded.add(id);
    }
    setNearIds((previous) => (sameIds(previous, seeded) ? previous : seeded));

    // The observer callback compares against its own low-cost copy of the near set,
    // so scroll events that do not change membership never cause a React render.
    const near = new Set<string>(seeded);
    let active = true;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!active) return;
        let changed = false;
        for (const entry of entries) {
          const id = idOf(entry.target);
          if (id === null) continue;
          if (entry.isIntersecting) {
            if (!near.has(id)) {
              near.add(id);
              changed = true;
            }
          } else if (near.delete(id)) {
            changed = true;
          }
        }
        if (!changed) return;
        const next = new Set(near);
        setNearIds((previous) => (sameIds(previous, next) ? previous : next));
      },
      { root: grid, rootMargin: '0px 0px 100% 0px', threshold: 0 },
    );
    for (const item of items) observer.observe(item);

    return () => {
      active = false;
      observer.disconnect();
    };
  }, [grid, itemsKey]);

  return { gridRef, nearIds };
}

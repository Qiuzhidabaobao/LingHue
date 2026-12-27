// Pure helpers for player-mode duplicate conflict detection.
//
// A duplicate conflict exists only when the player has selected two or more
// pack versions of the same content group. Selecting a single version never
// produces a duplicate marker, filter or reminder.

import type { PlayerCatalogGroup } from '@shared/player';
import { selectedPackIdsOf } from '@shared/player';

/** True when the same content has more than one selected pack version. */
export function isSelectedDuplicate(group: PlayerCatalogGroup): boolean {
  return selectedPackIdsOf(group).length > 1;
}

/** True only for a selected version inside an unresolved duplicate conflict. */
export function isSelectedDuplicateVersion(group: PlayerCatalogGroup, packId: string): boolean {
  return isSelectedDuplicate(group) && selectedPackIdsOf(group).includes(packId);
}

/** Block groups carry ':block:' in their grouped resource id. */
export function isBlockGroup(group: PlayerCatalogGroup): boolean {
  return group.group.includes(':block:');
}

/** Selected duplicate conflict groups split by kind, in catalog order. */
export interface SelectedDuplicates {
  blocks: PlayerCatalogGroup[];
  others: PlayerCatalogGroup[];
}

/** Every unresolved conflict in the global catalog, split by kind. */
export function selectedDuplicates(groups: readonly PlayerCatalogGroup[]): SelectedDuplicates {
  const blocks: PlayerCatalogGroup[] = [];
  const others: PlayerCatalogGroup[] = [];
  for (const group of groups) {
    if (!isSelectedDuplicate(group)) continue;
    if (isBlockGroup(group)) blocks.push(group);
    else others.push(group);
  }
  return { blocks, others };
}

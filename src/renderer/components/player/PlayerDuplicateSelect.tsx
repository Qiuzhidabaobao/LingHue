import type { PlayerCatalogCandidate, PlayerCatalogGroup } from '@shared/player';
import { selectedPackIdsOf } from '@shared/player';

/** No source is confirmed yet. The primary selection must remain a valid choice. */
export function PlayerDuplicateSelect({
  group,
  disabled,
  onChoose,
}: {
  group: PlayerCatalogGroup;
  disabled: boolean;
  onChoose(groupKey: string, packId: string): void;
}): React.ReactElement {
  const choices = selectedPackIdsOf(group)
    .map((packId) => group.candidates.find((candidate) => candidate.packId === packId))
    .filter((candidate): candidate is PlayerCatalogCandidate => candidate !== undefined);
  return (
    <select
      value=""
      disabled={disabled}
      aria-label={`为 ${group.label} 选择要保留的版本`}
      onChange={(event) => {
        const packId = event.target.value;
        if (packId) onChoose(group.group, packId);
      }}
    >
      <option value="" disabled>请选择保留版本</option>
      {choices.map((candidate) => (
        <option key={candidate.packId} value={candidate.packId}>
          {candidate.packName}
        </option>
      ))}
    </select>
  );
}

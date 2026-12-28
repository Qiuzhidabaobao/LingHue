import { useEffect, useMemo, useRef, useState } from 'react';
import { atlasCategories } from '@shared/atlas';
import type {
  PlayerCatalogCandidate,
  PlayerCatalogGroup,
  PlayerImportProgress,
  PlayerPackInfo,
} from '@shared/player';
import { selectedPackIdsOf } from '@shared/player';
import { api } from '../../api';
import { applyGridClickSelection, selectAllGridSelection } from '../../utils/gridSelection';
import { isSelectedDuplicateVersion, selectedDuplicates } from '../../utils/playerDuplicates';
import {
  DEFAULT_PLAYER_DETAIL_WIDTH,
  DEFAULT_PLAYER_PACK_WIDTH,
  PLAYER_DETAIL_WIDTH_MAX,
  PLAYER_DETAIL_WIDTH_MIN,
  PLAYER_PACK_WIDTH_MAX,
  PLAYER_PACK_WIDTH_MIN,
  clampPlayerDetailWidth,
  clampPlayerPackWidth,
  usePlayerLayoutStore,
} from '../../store/playerLayoutStore';
import { usePlayerStore } from '../../store/playerStore';
import { useProjectStore } from '../../store/projectStore';
import { GridMarqueeOverlay } from '../selection/GridMarqueeOverlay';
import { useGridMarquee } from '../selection/useGridMarquee';
import { ResizeSplitter, type ResizeSplitterController } from '../workspace/ResizeSplitter';
import { useLazyAtlas } from '../atlas/useLazyAtlas';
import { PlayerExportDialog } from './PlayerExportDialog';
import { PlayerDuplicateSelect } from './PlayerDuplicateSelect';
import { PlayerHeader } from './PlayerHeader';
import { PlayerAtlasThumb } from './PlayerAtlasThumb';
import '../launch/launch.css';
import '../../editors/atlas/atlas.css';
import './playerWorkspace.css';

const ALL_CATEGORIES = '全部';
const CONTENT_FILTER_ALL = 'all';
const CONTENT_FILTER_DUPLICATES = 'duplicates';
const CONTENT_FILTER_SELECTED = 'selected';
type ContentFilter =
  | typeof CONTENT_FILTER_ALL
  | typeof CONTENT_FILTER_DUPLICATES
  | typeof CONTENT_FILTER_SELECTED;

/** One catalog group as it exists in the active pack, with that pack's candidate. */
interface ActiveEntry {
  group: PlayerCatalogGroup;
  candidate: PlayerCatalogCandidate;
}

function ownedGroupIds(entries: readonly ActiveEntry[], packId: string): string[] {
  return entries
    .filter(({ group }) => selectedPackIdsOf(group).includes(packId))
    .map(({ group }) => group.group);
}

const EMPTY_GROUPS: PlayerCatalogGroup[] = [];
const EMPTY_PACKS: PlayerPackInfo[] = [];
const EMPTY_NAMES: string[] = [];
const EMPTY_ENTRIES: ActiveEntry[] = [];

function sourceKindLabel(kind: PlayerPackInfo['sourceKind']): string {
  return kind === 'archive' ? 'ZIP' : '文件夹';
}

function selectedSourceName(group: PlayerCatalogGroup): string {
  if (group.selectedPackId === null) return '';
  return (
    group.candidates.find((candidate) => candidate.packId === group.selectedPackId)?.packName ??
    group.selectedPackId
  );
}

function sourceStatusOf(
  group: PlayerCatalogGroup,
  activePackId: string,
): { kind: 'active' | 'other' | 'none'; text: string } {
  const selected = selectedPackIdsOf(group);
  if (selected.length > 1) {
    return { kind: 'none', text: `重复待选择：已选 ${selected.length} 个材质包版本` };
  }
  if (group.selectedPackId === null) return { kind: 'none', text: '尚未选入导出' };
  if (group.selectedPackId === activePackId) {
    return { kind: 'active', text: '已选入导出 · 使用当前材质包' };
  }
  return { kind: 'other', text: `最终导出使用：${selectedSourceName(group)}` };
}

function cardStatusOf(group: PlayerCatalogGroup, activePackId: string, selected: boolean): string {
  if (selected) return '已选';
  if (selectedPackIdsOf(group).length > 1) return '重复待处理';
  if (group.selectedPackId !== null && group.selectedPackId !== activePackId) {
    return `由 ${selectedSourceName(group)} 提供`;
  }
  return '未选';
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, value));
}

/**
 * Minimal selection patch for the active pack inside the filtered view. A
 * card click toggles this pack's membership in the group's selected versions;
 * it never removes versions selected from other packs. A group left with one
 * selected version is emitted as that string; two or more become a conflict
 * array. Groups outside the view are untouched.
 */
function buildActivePackPatch(
  entries: readonly ActiveEntry[],
  nextSelected: readonly string[],
  activePackId: string,
): Record<string, string | string[] | null> {
  if (!activePackId) return {};
  const selected = new Set(nextSelected);
  const patch: Record<string, string | string[] | null> = {};
  for (const { group } of entries) {
    const current = selectedPackIdsOf(group);
    const ownsCurrent = current.includes(activePackId);
    const wantsOwn = selected.has(group.group);
    if (ownsCurrent === wantsOwn) continue;
    const next = wantsOwn
      ? [...current, activePackId]
      : current.filter((id) => id !== activePackId);
    const unique = [...new Set(next)];
    patch[group.group] = unique.length <= 1 ? (unique[0] ?? null) : unique;
  }
  return patch;
}

/** Selected duplicate reminder list for one duplicate kind. */
function DuplicateGroup({
  title,
  hint,
  groups,
  disabled,
  onChoose,
}: {
  title: string;
  hint: string;
  groups: readonly PlayerCatalogGroup[];
  disabled: boolean;
  onChoose(groupKey: string, packId: string): void;
}): React.ReactElement {
  return (
    <div className="lh-player-duplicate-group">
      <div className="lh-player-duplicate-head">
        <h3>{title}</h3>
        <span className="lh-player-duplicate-count">{groups.length} 项</span>
      </div>
      <p className="lh-player-duplicate-hint">{hint}</p>
      <ul className="lh-player-duplicate-list">
        {groups.map((group) => (
          <li key={group.group} className="lh-player-duplicate-item">
            <div className="lh-player-duplicate-item-head">
              <strong title={group.label}>{group.label}</strong>
              <code title={group.id}>{group.id}</code>
            </div>
            <label className="lh-player-duplicate-source">
              <span>使用版本</span>
              <PlayerDuplicateSelect group={group} disabled={disabled} onChoose={onChoose} />
            </label>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Player-mode independent-pack atlas: imported packs on the left (one is the
 * active pack whose content fills the centre), duplicate resolution plus the
 * current group on the right, import progress in the footer and resizable
 * columns. Export inclusion is the catalog selectedPackId of each group, so
 * picks made in different packs can still be mixed.
 */
export function PlayerWorkspace(): React.ReactElement {
  const state = usePlayerStore((s) => s.state);
  const catalog = usePlayerStore((s) => s.catalog);
  const loading = usePlayerStore((s) => s.loading);
  const importing = usePlayerStore((s) => s.importing);
  const busy = usePlayerStore((s) => s.busy);
  const savingSelection = usePlayerStore((s) => s.selectionQueue !== null);
  const error = usePlayerStore((s) => s.error);
  const refresh = usePlayerStore((s) => s.refresh);
  const importDialog = usePlayerStore((s) => s.importDialog);
  const applySelectionPatch = usePlayerStore((s) => s.applySelectionPatch);
  const removePack = usePlayerStore((s) => s.removePack);
  const clearWorkspace = usePlayerStore((s) => s.clearWorkspace);
  const appVersion = useProjectStore((s) => s.appInfo?.appVersion ?? '');

  const packWidth = usePlayerLayoutStore((s) => s.packWidth);
  const detailWidth = usePlayerLayoutStore((s) => s.detailWidth);
  const setPackWidth = usePlayerLayoutStore((s) => s.setPackWidth);
  const setDetailWidth = usePlayerLayoutStore((s) => s.setDetailWidth);

  const [activePackId, setActivePackId] = useState('');
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState(ALL_CATEGORIES);
  const [contentFilter, setContentFilter] = useState<ContentFilter>(CONTENT_FILTER_ALL);
  const [currentGroup, setCurrentGroup] = useState('');
  const [exportOpen, setExportOpen] = useState(false);
  const anchor = useRef<string | null>(null);
  const [dragSelected, setDragSelected] = useState<string[] | null>(null);
  const [importProgress, setImportProgress] = useState<PlayerImportProgress | null>(null);
  const [vanillaReferenceVersion, setVanillaReferenceVersion] = useState('');

  const groups = catalog?.groups ?? EMPTY_GROUPS;
  const packs = state?.packs ?? EMPTY_PACKS;
  const selectedGroupCount = catalog?.selectedGroupCount ?? 0;
  const selectedFileCount = catalog?.selectedFileCount ?? 0;
  const mixedPackIds = state?.mixedPackIds ?? EMPTY_NAMES;
  const mixedPackNames = state?.mixedPackNames ?? EMPTY_NAMES;
  const defaultPackName = state?.defaultPackName ?? '';

  // The explicit state follows the imported packs; falling back to the first
  // pack in the same render avoids a blank atlas frame after import or removal.
  const activePack = packs.find((pack) => pack.id === activePackId) ?? packs[0] ?? null;
  const activePackKey = activePack?.id ?? '';

  const activeEntries = useMemo(() => {
    if (!activePackKey) return EMPTY_ENTRIES;
    const entries: ActiveEntry[] = [];
    for (const group of groups) {
      const candidate = group.candidates.find((item) => item.packId === activePackKey);
      if (candidate) entries.push({ group, candidate });
    }
    return entries;
  }, [groups, activePackKey]);

  const presentCategories = useMemo(() => {
    const present = new Set<string>();
    for (const entry of activeEntries) present.add(entry.group.category);
    const ordered = atlasCategories.filter((item) => present.has(item));
    for (const entry of activeEntries) {
      if (!ordered.includes(entry.group.category)) ordered.push(entry.group.category);
    }
    return ordered;
  }, [activeEntries]);

  const effectiveCategory =
    category === ALL_CATEGORIES || presentCategories.includes(category) ? category : ALL_CATEGORIES;

  // Duplicate conflicts are groups where the player selected two or more pack
  // versions. The filter is scoped to the active pack; the right panel covers
  // all conflicts.
  const hasActiveSelectedDuplicates = useMemo(
    () =>
      groups.some((group) => isSelectedDuplicateVersion(group, activePackKey)),
    [groups, activePackKey],
  );
  const effectiveContentFilter =
    contentFilter === CONTENT_FILTER_DUPLICATES && !hasActiveSelectedDuplicates
      ? CONTENT_FILTER_ALL
      : contentFilter;

  const result = useMemo(() => {
    const terms = query
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .filter((term) => term.length > 0);
    return activeEntries.filter(({ group, candidate }) => {
      if (effectiveCategory !== ALL_CATEGORIES && group.category !== effectiveCategory) return false;
      if (
        effectiveContentFilter === CONTENT_FILTER_DUPLICATES &&
        !isSelectedDuplicateVersion(group, activePackKey)
      ) {
        return false;
      }
      if (
        contentFilter === CONTENT_FILTER_SELECTED &&
        !selectedPackIdsOf(group).includes(activePackKey)
      ) {
        return false;
      }
      if (terms.length === 0) return true;
      const haystack = [
        group.label,
        group.id,
        group.group,
        group.category,
        ...candidate.files.flatMap((file) => [file.search, file.path]),
      ]
        .join('\n')
        .toLowerCase();
      return terms.every((term) => haystack.includes(term));
    });
  }, [activeEntries, effectiveCategory, effectiveContentFilter, activePackKey, query]);

  const viewIds = useMemo(() => result.map((entry) => entry.group.group), [result]);
  const ownedInViewIds = useMemo(
    () => ownedGroupIds(result, activePackKey),
    [result, activePackKey],
  );
  const itemsKey = useMemo(() => viewIds.join('\n'), [viewIds]);
  const { gridRef, nearIds } = useLazyAtlas(itemsKey);

  const currentEntry =
    result.find((entry) => entry.group.group === currentGroup) ?? result[0] ?? null;
  const currentSource = currentEntry
    ? sourceStatusOf(currentEntry.group, activePackKey)
    : { kind: 'none' as const, text: '尚未选入导出' };

  // Only multi-version selections are conflicts. The panel ignores center
  // filters so resolving one never depends on the current search/category.
  const selectedDuplicateGroups = useMemo(() => selectedDuplicates(groups), [groups]);
  const blockDuplicates = selectedDuplicateGroups.blocks;
  const otherDuplicates = selectedDuplicateGroups.others;
  const duplicateGroupCount = blockDuplicates.length + otherDuplicates.length;

  const selectionDisabled = busy || importing;
  const cardDisabled = importing || (busy && !savingSelection);
  const hasSelection = selectedGroupCount > 0;
  const mixSummary = hasSelection
    ? defaultPackName.trim() || mixedPackNames.join('+') || '已选内容'
    : '尚未选择内容';
  const mixPillClass = hasSelection ? 'lh-player-mix-pill' : 'lh-player-mix-pill is-empty';
  const progressMessage =
    importProgress && importProgress.message.trim().length > 0
      ? importProgress.message
      : '正在导入材质包…';
  const progressPercent = clampPercent(importProgress?.percent ?? 0);

  function resetAtlasView(): void {
    setCurrentGroup('');
    anchor.current = null;
    setDragSelected(null);
    setQuery('');
    setCategory(ALL_CATEGORIES);
    setContentFilter(CONTENT_FILTER_ALL);
  }

  // Keep the explicit active id in sync with the imported packs.
  useEffect(() => {
    setActivePackId((current) => {
      if (current && packs.some((pack) => pack.id === current)) return current;
      return packs[0]?.id ?? '';
    });
  }, [packs]);

  // Switching the active pack starts a fresh atlas view.
  useEffect(() => {
    resetAtlasView();
  }, [activePackKey]);

  // Player icons have no project reference. Load the same official Java
  // reference creator projects use so parent models and base textures resolve;
  // the first load may download the client jar according to the user's
  // vanillaSource setting. Icons render immediately and refresh when ready.
  useEffect(() => {
    if (packs.length === 0) {
      setVanillaReferenceVersion('');
      return;
    }
    let cancelled = false;
    void api.player
      .vanillaReferenceInfo()
      .then((info) => {
        if (!cancelled) setVanillaReferenceVersion(info?.version ?? '');
      })
      .catch(() => {
        if (!cancelled) setVanillaReferenceVersion('');
      });
    return () => {
      cancelled = true;
    };
  }, [packs.length]);

  // A stale duplicate filter should not keep the list empty after the last
  // selected duplicate is removed.
  useEffect(() => {
    if (contentFilter === CONTENT_FILTER_DUPLICATES && !hasActiveSelectedDuplicates) {
      setContentFilter(CONTENT_FILTER_ALL);
    }
  }, [contentFilter, hasActiveSelectedDuplicates]);

  // Import progress events are renderer-wide; the workspace footer observes
  // them only while mounted and drops the state once importing is over.
  useEffect(() => {
    const unsubscribe = api.events.subscribe((event) => {
      if (event.type !== 'player:import-progress') return;
      // Late progress events can arrive after the store finished importing;
      // dropping them keeps a stale bar out of the next import.
      if (!usePlayerStore.getState().importing) return;
      setImportProgress(event.progress);
    });
    return unsubscribe;
  }, []);

  useEffect(() => {
    if (!importing) setImportProgress(null);
  }, [importing]);

  // A marquee aborted by a busy/importing transition must not leave a preview.
  useEffect(() => {
    if (selectionDisabled) setDragSelected(null);
  }, [selectionDisabled]);

  function commitSelection(nextSelected: readonly string[], entries = result): void {
    const patch = buildActivePackPatch(entries, nextSelected, activePackKey);
    if (Object.keys(patch).length > 0) void applySelectionPatch(patch);
  }

  function handleSelectAll(): void {
    if (selectionDisabled || viewIds.length === 0) return;
    const next = selectAllGridSelection(viewIds);
    anchor.current = next.anchor;
    setDragSelected(null);
    commitSelection(next.selected);
  }

  const { rect: marqueeRect } = useGridMarquee({
    surfaceSelector: '.lh-player-atlas .lh-atlas-grid',
    itemSelector: '[data-select-id]',
    orderIds: viewIds,
    getSelectedIds: () => ownedInViewIds,
    onChange: (nextSelected, info) => {
      if (!info.final) {
        setDragSelected(nextSelected);
        return;
      }
      // Right-drag deselection is not a click, so it must keep the last-click
      // Shift anchor instead of falling back to the first selected item.
      const previousAnchor = anchor.current;
      const nextAnchor =
        info.operation === 'deselect'
          ? previousAnchor
          : info.additive && previousAnchor !== null && nextSelected.includes(previousAnchor)
            ? previousAnchor
            : (nextSelected[0] ?? null);
      setDragSelected(null);
      anchor.current = nextAnchor;
      commitSelection(nextSelected);
    },
    // Plain selection adds to the mix and blank clicks never clear it. Only
    // clicking a selected card again or right-dragging removes membership.
    additiveSelection: true,
    rightDragDeselect: true,
    clearOnBlankClick: false,
    onSelectAll: handleSelectAll,
    disabled: selectionDisabled || viewIds.length === 0,
  });

  function activatePack(packId: string): void {
    if (packId !== activePackKey) resetAtlasView();
    setActivePackId(packId);
  }

  function handleQuery(next: string): void {
    setQuery(next);
  }

  function chooseCategory(next: string): void {
    setCategory(next);
  }

  function chooseContentFilter(next: string): void {
    setContentFilter(
      next === CONTENT_FILTER_DUPLICATES || next === CONTENT_FILTER_SELECTED
        ? next
        : CONTENT_FILTER_ALL,
    );
  }

  function handleCardClick(event: React.MouseEvent<HTMLButtonElement>, groupKey: string): void {
    if (cardDisabled) return;
    // React can batch several clicks into one render. Read the latest choices
    // synchronously so a second click toggles the first, even across packs.
    const latest = usePlayerStore.getState().catalog;
    let entries = result;
    let selected = ownedInViewIds;
    if (latest && latest !== catalog) {
      const byKey = new Map(latest.groups.map((group) => [group.group, group]));
      entries = result.map((entry) => ({ ...entry, group: byKey.get(entry.group.group) ?? entry.group }));
      selected = ownedGroupIds(entries, activePackKey);
    }
    const next = applyGridClickSelection(
      viewIds,
      { selected, anchor: anchor.current },
      groupKey,
      { shiftKey: event.shiftKey, ctrlKey: event.ctrlKey, metaKey: event.metaKey },
      true,
    );
    anchor.current = next.anchor;
    setCurrentGroup(groupKey);
    setDragSelected(null);
    commitSelection(next.selected, entries);
  }

  function handleDuplicateChoice(groupKey: string, packId: string): void {
    void applySelectionPatch({ [groupKey]: packId });
  }

  function handleRemovePack(pack: PlayerPackInfo, event: React.MouseEvent<HTMLButtonElement>): void {
    event.stopPropagation();
    if (busy || importing) return;
    if (!window.confirm(`移除材质包「${pack.name}」？它参与的选择也会被清除。`)) return;
    void removePack(pack.id);
  }

  function handleClear(): void {
    if (busy || importing) return;
    if (!window.confirm('清空全部玩家材质包和混搭选择？')) return;
    void clearWorkspace();
  }

  const packController: ResizeSplitterController = {
    width: packWidth,
    otherWidth: detailWidth,
    setWidth: setPackWidth,
    minWidth: PLAYER_PACK_WIDTH_MIN,
    maxWidth: PLAYER_PACK_WIDTH_MAX,
    defaultWidth: DEFAULT_PLAYER_PACK_WIDTH,
    clampWidth: clampPlayerPackWidth,
  };

  const detailController: ResizeSplitterController = {
    width: detailWidth,
    otherWidth: packWidth,
    setWidth: setDetailWidth,
    minWidth: PLAYER_DETAIL_WIDTH_MIN,
    maxWidth: PLAYER_DETAIL_WIDTH_MAX,
    defaultWidth: DEFAULT_PLAYER_DETAIL_WIDTH,
    clampWidth: clampPlayerDetailWidth,
  };

  let emptyTitle: string;
  let emptyHint: string;
  if (loading && activeEntries.length === 0) {
    emptyTitle = '正在读取玩家工作区…';
    emptyHint = '材质包与可混搭内容即将显示。';
  } else if (activeEntries.length === 0) {
    emptyTitle = '这个材质包里没有可混搭的图鉴内容';
    emptyHint =
      packs.length > 0 && activePack !== null
        ? '换一个材质包，或确认包内包含贴图、模型等资源。'
        : '从左侧导入 ZIP 或文件夹，开始组装材质包。';
  } else {
    emptyTitle = '没有符合筛选条件的图鉴内容';
    emptyHint = '试试清除搜索词，或切换分类与内容筛选。';
  }

  return (
    <div className="lh-player lh-player-workspace-page">
      <PlayerHeader>
        <span className={mixPillClass} title={mixSummary}>
          {mixSummary}
        </span>
        <div className="lh-launch-header-actions" role="group" aria-label="导入与导出">
          <button
            type="button"
            className="lh-launch-hot"
            disabled={importing || busy}
            onClick={() => void importDialog('archive')}
          >
            {importing ? '导入中…' : '导入材质包'}
          </button>
          <button
            type="button"
            className="lh-launch-export"
            disabled={selectedGroupCount === 0 || duplicateGroupCount > 0 || selectionDisabled}
            title={
              duplicateGroupCount > 0
                ? '请先在右侧选择重复内容要使用的版本'
                : selectedGroupCount
                  ? '导出材质包'
                  : '请先选择要导出的内容'
            }
            onClick={() => setExportOpen(true)}
          >
            导出材质包
          </button>
        </div>
      </PlayerHeader>

      <div
        className="lh-player-body"
        style={
          {
            '--lh-tree-width': `${packWidth}px`,
            '--lh-sidebar-width': `${detailWidth}px`,
          } as React.CSSProperties
        }
      >
        <aside className="lh-player-packs" aria-label="我的材质包">
          <div className="lh-player-panel-head">
            <strong>我的材质包</strong>
            <small>{packs.length} 个</small>
          </div>
          <div className="lh-player-pack-list">
            {packs.length === 0 ? (
              <p className="lh-player-pack-empty">还没有导入材质包。使用下方按钮导入 ZIP 或文件夹。</p>
            ) : (
              packs.map((pack) => {
                const used = mixedPackIds.includes(pack.id);
                const isActive = pack.id === activePackKey;
                const packClass = ['lh-player-pack', used ? 'is-used' : '', isActive ? 'is-active' : '']
                  .filter((token) => token.length > 0)
                  .join(' ');
                const ariaCurrent = isActive ? 'true' : undefined;
                return (
                  <div
                    key={pack.id}
                    className={packClass}
                    aria-current={ariaCurrent}
                    title={pack.description || pack.name}
                  >
                    <button
                      type="button"
                      className="lh-player-pack-main"
                      aria-pressed={isActive}
                      onClick={() => activatePack(pack.id)}
                    >
                      <span className="lh-player-pack-name">{pack.name}</span>
                      {pack.description.trim().length > 0 && (
                        <span className="lh-player-pack-desc">{pack.description}</span>
                      )}
                      <span className="lh-player-pack-meta">
                        <span>{sourceKindLabel(pack.sourceKind)}</span>
                        <span aria-hidden="true">·</span>
                        <span>{pack.fileCount} 个资源</span>
                        {used && <span className="lh-player-pack-used">已参与</span>}
                      </span>
                    </button>
                    <button
                      type="button"
                      className="lh-player-pack-remove"
                      title={`移除材质包「${pack.name}」`}
                      aria-label={`移除材质包 ${pack.name}`}
                      disabled={busy || importing}
                      onClick={(event) => handleRemovePack(pack, event)}
                    >
                      ✕
                    </button>
                  </div>
                );
              })
            )}
          </div>
          <div className="lh-player-side-actions">
            <button
              type="button"
              className="lh-btn lh-player-import lh-player-import-primary"
              disabled={importing || busy}
              onClick={() => void importDialog('archive')}
            >
              导入 ZIP 材质包
            </button>
            <button
              type="button"
              className="lh-btn ghost lh-player-import"
              disabled={importing || busy}
              onClick={() => void importDialog('folder')}
            >
              导入文件夹
            </button>
            <button
              type="button"
              className="lh-btn ghost lh-player-clear"
              disabled={busy || importing}
              onClick={handleClear}
            >
              清空工作区
            </button>
          </div>
        </aside>

        <ResizeSplitter side="left" label="调整材质包列表宽度" controller={packController} />

        <section className="lh-atlas lh-player-atlas" aria-label="独立材质包图鉴">
          <header>
            <div className="lh-player-atlas-title">
              <h2 title={activePack?.name ?? undefined}>
                {activePack ? activePack.name : '独立材质包图鉴'}
              </h2>
              <small
                title={`独立图鉴：${activePack?.name ?? '未选择材质包'} · 本包 ${result.length} 组内容 · 全部材质包已选 ${selectedGroupCount} 组`}
              >
                独立图鉴 · 本包 {result.length} 组内容 · 已选 {selectedGroupCount} 组
                {duplicateGroupCount > 0 ? ` · 重复待选 ${duplicateGroupCount} 项` : ''}
              </small>
            </div>
            <input
              type="search"
              value={query}
              placeholder="搜索名称、拼音或资源 ID"
              aria-label="搜索图鉴内容"
              onChange={(event) => handleQuery(event.target.value)}
            />
            <select
              value={effectiveContentFilter}
              aria-label="筛选内容"
              onChange={(event) => chooseContentFilter(event.target.value)}
            >
              <option value={CONTENT_FILTER_ALL}>全部内容</option>
              {hasActiveSelectedDuplicates && (
                <option value={CONTENT_FILTER_DUPLICATES}>仅看重复</option>
              )}
              <option value={CONTENT_FILTER_SELECTED}>仅看已选</option>
            </select>
            <button
              type="button"
              className="lh-player-select-all"
              disabled={selectionDisabled || viewIds.length === 0}
              title="选择当前列表中的全部内容（其他材质包已选的内容保持不变）"
              onClick={handleSelectAll}
            >
              全选
            </button>
          </header>
          <nav aria-label="图鉴分类">
            {[ALL_CATEGORIES, ...presentCategories].map((item) => (
              <button
                key={item}
                type="button"
                aria-pressed={effectiveCategory === item}
                onClick={() => chooseCategory(item)}
              >
                {item}
              </button>
            ))}
          </nav>
          {result.length === 0 ? (
            <div
              className="lh-player-empty"
              role={loading && activeEntries.length === 0 ? 'status' : undefined}
            >
              <strong>{emptyTitle}</strong>
              <span>{emptyHint}</span>
              {!loading && activeEntries.length === 0 && error && (
                <button
                  type="button"
                  className="lh-player-empty-action"
                  onClick={() => void refresh()}
                >
                  重试读取
                </button>
              )}
            </div>
          ) : (
            <div
              className="lh-atlas-grid"
              ref={gridRef}
              key={`${activePackKey}|${effectiveCategory}|${effectiveContentFilter}|${query}`}
              onContextMenu={(event) => event.preventDefault()}
            >
              {result.map(({ group, candidate }) => {
                const isSelected =
                  dragSelected !== null
                    ? dragSelected.includes(group.group)
                    : selectedPackIdsOf(group).includes(activePackKey);
                const isSelectedDuplicate = isSelectedDuplicateVersion(group, candidate.packId);
                const contentMounted = nearIds.has(group.group);
                const cardClass = ['lh-player-card', isSelected ? 'is-selected' : '']
                  .filter((token) => token.length > 0)
                  .join(' ');
                return (
                  <button
                    key={group.group}
                    type="button"
                    className={cardClass}
                    data-select-id={group.group}
                    aria-pressed={isSelected}
                    disabled={cardDisabled}
                    aria-label={contentMounted ? undefined : group.label}
                    title={group.id}
                    onClick={(event) => handleCardClick(event, group.group)}
                  >
                    {contentMounted && (
                      <>
                        <PlayerAtlasThumb
                          group={group}
                          candidate={candidate}
                          variant="card"
                          referenceVersion={vanillaReferenceVersion}
                        />
                        <strong>{group.label}</strong>
                        <small>{group.id.split(':').at(-1) ?? group.id}</small>
                        <em>{cardStatusOf(group, activePackKey, isSelected)}</em>
                        {isSelectedDuplicate && (
                          <span className="lh-player-card-badge">重复</span>
                        )}
                      </>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </section>

        <aside className="lh-player-detail" aria-label="混搭详情">
          {(blockDuplicates.length > 0 || otherDuplicates.length > 0) && (
            <section className="lh-player-duplicates" aria-label="已选重复内容">
              {blockDuplicates.length > 0 && (
                <DuplicateGroup
                  title="重复方块提醒"
                  hint="同一方块选择了多个材质包版本。请选择要使用的一个；其余已选版本会自动排除，提醒随即消失。"
                  groups={blockDuplicates}
                  disabled={selectionDisabled}
                  onChoose={handleDuplicateChoice}
                />
              )}
              {otherDuplicates.length > 0 && (
                <DuplicateGroup
                  title="其他重复内容"
                  hint="同一内容选择了多个材质包版本。请选择要使用的一个；其余已选版本会自动排除，提醒随即消失。"
                  groups={otherDuplicates}
                  disabled={selectionDisabled}
                  onChoose={handleDuplicateChoice}
                />
              )}
            </section>
          )}

          {currentEntry ? (
            <>
              <div className="lh-player-detail-head">
                <span className="lh-player-detail-eyebrow">当前材质包内容</span>
                <h2>{currentEntry.group.label}</h2>
                <code>{currentEntry.group.id}</code>
                <span className="lh-player-detail-category">{currentEntry.group.category}</span>
              </div>

              <div className="lh-player-detail-hero">
                <PlayerAtlasThumb
                  group={currentEntry.group}
                  candidate={currentEntry.candidate}
                  variant="hero"
                  referenceVersion={vanillaReferenceVersion}
                />
              </div>

              <section className="lh-player-source" aria-label="导出使用情况">
                <h3>导出使用</h3>
                <p className={`lh-player-source-status is-${currentSource.kind}`}>
                  {currentSource.text}
                </p>
                <p className="lh-player-source-meta">
                  {currentEntry.candidate.packName} · {currentEntry.candidate.files.length} 个文件
                </p>
                {selectedPackIdsOf(currentEntry.group).length > 1 && (
                  <p className="lh-player-source-hint">
                    已同时选择 {selectedPackIdsOf(currentEntry.group).length} 个材质包版本；请在右侧重复列表中选定要保留的一个。
                  </p>
                )}
                <div className="lh-player-source-actions">
                  {currentSource.kind !== 'active' && (
                    <button
                      type="button"
                      className="lh-player-source-button is-primary"
                      disabled={selectionDisabled}
                      onClick={() => void applySelectionPatch({ [currentEntry.group.group]: activePackKey })}
                    >
                      {currentSource.kind === 'other' ? '改用当前材质包版本' : '使用当前材质包内容'}
                    </button>
                  )}
                  {currentEntry.group.selectedPackId !== null && (
                    <button
                      type="button"
                      className="lh-player-source-button is-remove"
                      disabled={selectionDisabled}
                      onClick={() => void applySelectionPatch({ [currentEntry.group.group]: null })}
                    >
                      从导出移除
                    </button>
                  )}
                </div>
              </section>

              <section className="lh-player-mix-summary" aria-label="当前混搭">
                <h3>当前混搭</h3>
                <p className="lh-player-mix-count">
                  已选 {selectedGroupCount} 组内容 · {selectedFileCount} 个文件
                </p>
                <div className="lh-player-chips">
                  {mixedPackNames.length > 0 ? (
                    mixedPackNames.map((name, index) => (
                      <span key={`${name}-${index}`} className="lh-player-chip" title={name}>
                        {name}
                      </span>
                    ))
                  ) : (
                    <span className="lh-player-mix-empty">还没有选择内容</span>
                  )}
                </div>
                <div className="lh-player-mix-name">
                  <span>默认材质包名</span>
                  {hasSelection ? (
                    <>
                      <strong title={defaultPackName}>{defaultPackName || '—'}</strong>
                      <small>以 + 连接，导出时可修改。</small>
                    </>
                  ) : (
                    <>
                      <strong>—</strong>
                      <small>选择内容后自动生成材质包名。</small>
                    </>
                  )}
                </div>
                <p className="lh-player-mix-note">导出时会弹出材质包名与兼容版本设置。</p>
              </section>
            </>
          ) : (
            <div className="lh-player-empty">
              <strong>
                {activeEntries.length === 0 ? '当前材质包没有可预览的内容' : '当前筛选下没有可预览的内容'}
              </strong>
              <span>
                {activeEntries.length === 0
                  ? '导入包含贴图或模型的材质包后，就能在这里选择来源并组装。'
                  : '调整搜索、分类或内容筛选，再选择想混搭的内容。'}
              </span>
            </div>
          )}
        </aside>

        <ResizeSplitter side="right" label="调整属性栏宽度" controller={detailController} />
      </div>

      <footer className="lh-launch-footer lh-player-footer">
        {importing && (
          <div
            className="lh-player-import-progress"
            role="status"
            aria-live="polite"
            title={progressMessage}
          >
            <span className="lh-player-import-progress-message">{progressMessage}</span>
            <span
              className="lh-player-import-progress-track"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(progressPercent)}
              aria-label={progressMessage}
            >
              <span
                className="lh-player-import-progress-fill"
                style={{ width: `${progressPercent}%` }}
              />
            </span>
          </div>
        )}
        <span className="lh-player-footer-version">
          {appVersion ? `玩家工作区 · LingHue ${appVersion}` : '玩家工作区 · LingHue'}
        </span>
      </footer>

      <GridMarqueeOverlay rect={marqueeRect} />

      {exportOpen && <PlayerExportDialog onClose={() => setExportOpen(false)} />}
    </div>
  );
}

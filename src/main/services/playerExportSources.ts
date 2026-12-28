import type { PlayerExportPlanFile, PlayerExportPlanItem, PlayerPackFile } from '@shared/player';

interface Source {
  item: PlayerExportPlanItem;
  paths: string[];
  direct: boolean;
  conflict?: PlayerExportPlanItem;
}

/** Choose one source per archive path, keeping a PNG and its metadata together. */
export class PlayerExportSources {
  private readonly picked = new Map<string, Source>();

  constructor(private readonly filesByPack: ReadonlyMap<string, ReadonlyMap<string, PlayerPackFile>>) {}

  add(item: PlayerExportPlanItem, related: readonly string[], direct: ReadonlySet<string>): void {
    const bundles = new Map<string, string[]>();
    for (const file of related) {
      const key = file.replace(/(\.png)\.mcmeta$/i, '$1');
      const paths = bundles.get(key);
      if (paths) paths.push(file);
      else bundles.set(key, [file]);
    }

    for (const [key, paths] of bundles) {
      const explicit = paths.some(file => direct.has(file));
      const current = this.picked.get(key);
      if (!current || (explicit && !current.direct)) {
        this.picked.set(key, { item, paths, direct: explicit });
        continue;
      }
      if (current.direct !== explicit || current.item.packId === item.packId) continue;

      // Equal sources count once, against the first item. A direct choice later
      // in the plan can still resolve a disagreement between two dependencies.
      const first = this.filesByPack.get(current.item.packId)!;
      const incoming = this.filesByPack.get(item.packId)!;
      const equal = paths.length === current.paths.length &&
        paths.every(file => current.paths.includes(file) && first.get(file)!.hash === incoming.get(file)!.hash);
      if (!equal) current.conflict = item;
    }
  }

  files(): PlayerExportPlanFile[] {
    const result: PlayerExportPlanFile[] = [];
    for (const [path, { item, paths, conflict }] of this.picked) {
      if (conflict) {
        throw new Error(
          `文件冲突：${path}。来自「${item.packName}」的「${item.label}」与「${conflict.packName}」的「${conflict.label}」` +
          '使用了不同版本。请指定该资源的来源，或调整上述选择后再导出。',
        );
      }
      for (const file of paths) {
        result.push({ path: file, packId: item.packId, packName: item.packName, group: item.group });
      }
    }
    return result;
  }
}

import { afterEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { zipSync } from 'fflate';
import { ProjectStore } from '../src/main/services/projectStore';
import { maintainSync } from '../src/main/services/maintenanceSync';
import { maintainMerge } from '../src/main/services/maintenanceMerge';
import { maintainUpgrade } from '../src/main/services/maintenanceUpgrade';
import { listMaintenanceHistory, undoMaintenance } from '../src/main/services/maintenanceBackup';
import { readMaintenancePack } from '../src/main/services/maintenanceSource';
import { readReferenceFile } from '../src/main/services/referenceService';
import { mirrorRootFor } from '../src/main/services/workMode';
import { BUILTIN_VERSION_DATA as versions } from '../src/shared/data/versions';
import { mergeWarnings, type SyncPlan, type MergePlan, type UpgradePlan } from '../src/shared/maintenance';

const dir: string[] = [];
const stores: ProjectStore[] = [];
const bytes = (s: string) => Buffer.from(s);
const text = (u: Uint8Array) => Buffer.from(u).toString();
const j = 'assets/minecraft/textures/block/demo.png';
const b = 'textures/blocks/demo.png';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
const variant = (n: number) => Buffer.concat([png, Buffer.from([n])]);
async function create(mode: 'java' | 'bedrock' = 'java') {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'linghue-maint-'));
  dir.push(tmp);
  const project = await ProjectStore.create(path.join(tmp, 'pack'), 'Test', 46, { workMode: mode });
  stores.push(project);
  async function archive(name: string, files: Record<string, Uint8Array>) {
    const file = path.join(tmp,name);
    await fs.writeFile(file, zipSync(files));
    return file;
  }
  return { project, archive, tmp };
}
afterEach(async () => {
  while (stores.length) await stores.pop()!.close();
  while (dir.length) {
    const target = dir.pop()!;
    if (path.dirname(target) === path.resolve(os.tmpdir()) && path.basename(target).startsWith('linghue-maint-')) {
      await fs.rm(target, { recursive: true, force: true });
    }
  }
});
const scan = async (project: ProjectStore) => await maintainSync(project, { type: 'scanSync' }, versions) as SyncPlan;

describe('dual workspace maintenance', () => {
  it('tracks both directions, conflict decisions and independent files without bumping a version', async () => {
    const { project } = await create();
    const version = project.config.packVersion;
    await project.writeFile(j,png);
    await project.writeFile('assets/minecraft/lang/en_us.json',bytes('{"x":"Hello"}'));
    const initial = await scan(project);
    expect(initial.rows.find(r => r.java === j)?.state).toBe('same');
    expect(initial.rows.find(r => r.java.includes('/lang/'))?.state).toBe('same');
    const remote = mirrorRootFor(project.root, 'bedrock');
    const target = path.join(remote,b);
    await project.writeFile(j,variant(2));
    const changed = await scan(project);
    expect(changed.rows.find(r => r.java === j)?.state).toBe('java');
    await fs.writeFile(target,variant(3));
    await expect(maintainSync(project, { type: 'sync', revision: changed.revision, choices: [{ java: j, choice: 'java' }] }, versions)).rejects.toThrow('重新扫描');
    const conflict = await scan(project);
    expect(conflict.rows.find(r => r.java === j)?.state).toBe('conflict');
    await maintainSync(project, { type: 'sync', revision: conflict.revision, choices: [{ java: j, choice: 'java' }] }, versions);
    expect(await fs.readFile(target)).toEqual(variant(2));
    const peer = await ProjectStore.open(remote);
    stores.push(peer);
    await peer.writeFile(b,variant(4));
    const reverse = await scan(peer);
    expect(reverse.rows.find(r => r.java === j)?.state).toBe('bedrock');
    await maintainSync(peer, { type: 'sync', revision: reverse.revision, choices: [{ java: j, choice: 'bedrock' }] }, versions);
    expect(Buffer.from(await project.readFile(j))).toEqual(variant(4));
    const plan = await scan(project);
    await maintainSync(project, { type: 'sync', revision: plan.revision, choices: [{ java: j, choice: 'independent' }] }, versions);
    await project.writeFile(j,variant(5));
    expect((await scan(project)).rows.find(r => r.java === j)?.state).toBe('independent');
    expect(await fs.readFile(target)).toEqual(variant(4));
    expect(project.config.packVersion).toBe(version);
    expect((await listMaintenanceHistory(peer))[0].count).toBe(1);
  });
  it('supports a Bedrock origin, converts language files and never silently propagates a deletion', async () => {
    const { project } = await create('bedrock');
    await project.writeFile('texts/en_US.lang', bytes('demo=Demo\n'));
    await scan(project);
    await project.writeFile('texts/en_US.lang', bytes('demo=Name\n'));
    const java = 'assets/minecraft/lang/en_us.json';
    const plan = await scan(project);
    expect(plan.rows.find(r => r.java === java)?.state).toBe('bedrock');
    await maintainSync(project, { type: 'sync', revision: plan.revision, choices: [{ java, choice: 'bedrock' }] }, versions);
    const target = path.join(mirrorRootFor(project.root, 'java'), java);
    expect(JSON.parse(await fs.readFile(target,'utf8'))).toEqual({ demo:'Name' });
    await fs.unlink(target);
    expect((await scan(project)).rows.find(r => r.java === java)?.state).toBe('conflict');
  });
});

describe('pack merge', () => {
  it('previews collisions, animation and model references, then records the selected source and restores safely', async () => {
    const { project, archive } = await create();
    await project.writeFile(j,png);
    const model = 'assets/minecraft/models/block/demo.json';
    const sources = [{ file: await archive('a.zip', { [j]:variant(2), [j+'.mcmeta']:bytes('{"animation":{"frames":[9]}}'),
      [model]: bytes('{"textures":{"all":"block/demo"}}') }), author: 'LingHue', license: 'demo' },
      { file: await archive('b.zip', { [j]:variant(3), 'pack.mcmeta':bytes('{}') }) }];
    const plan = await maintainMerge(project,{ type:'scanMerge', sources }) as MergePlan;
    expect(plan.rows.find(r => r.path === j)?.status).toBe('conflict');
    expect(plan.rows.find(r => r.path === j+'.mcmeta')?.candidates[0].warnings.join()).toContain('动画帧');
    expect(mergeWarnings(plan, new Map([[model,0],[j,1]])).get(model)?.join()).toContain('不同版本');
    expect(project.getFileEntry(model)).toBeUndefined();
    await maintainMerge(project,{ type:'merge', sources, revision:plan.revision, choices:[{ path:j,index:1 },{ path:model,index:0 }] });
    expect(Buffer.from(await project.readFile(j))).toEqual(variant(3));
    const [record] = await listMaintenanceHistory(project);
    expect(record.details.join()).toContain('LingHue');
    expect(record.details.join()).toContain('许可 demo');
    await project.writeFile(j,variant(4));
    await expect(undoMaintenance(project, record.id)).rejects.toThrow('文件已变化');
    expect(project.getFileEntry(model)).toBeDefined();
    await project.writeFile(j,variant(3));
    await undoMaintenance(project, record.id);
    expect(project.getFileEntry(model)).toBeUndefined();
    expect(Buffer.from(await project.readFile(j))).toEqual(png);
  });
  it('rejects unsafe or ambiguous packages including wrapped Bedrock behavior packs',async () => {
    const { archive } = await create();
    const unsafe = await archive('unsafe.mcpack', { ['wrap/'+b]:png, 'wrap/manifest.json':bytes('{"modules":[{"type":"script"}]}') });
    await expect(readMaintenancePack(unsafe,'bedrock')).rejects.toThrow('安全检查');
    const wrong = await archive('invalid.zip', { [j]:png, [j.toUpperCase()]:png });
    await expect(readMaintenancePack(wrong,'java')).rejects.toThrow('重复路径');
  });
});

describe('reference upgrade', () => {
  it('finds moves and model structure changes, copies customized content and appends a queue without overwriting',async () => {
    const { project, archive } = await create();
    await project.writeFile(j,variant(6));
    const moved = j.replace('demo','new');
    const added = j.replace('demo','added');
    const model = 'assets/minecraft/models/block/demo.json';
    const before = await archive('before.zip', { [j]:png, [model]:bytes('{"elements":[]}') });
    const after = await archive('after.zip', { [moved]:png, [added]:variant(2), [model]:bytes('{"elements":[{}]}') });
    const inspect = async () => await maintainUpgrade(project,{ type:'scanUpgrade', before, after }) as UpgradePlan;
    const plan = await inspect();
    expect(plan.rows.find(r => r.path === moved)).toMatchObject({ previous: j, canCopy:true });
    expect(plan.rows.find(r => r.path === model)?.note).toContain('结构变化');
    await maintainUpgrade(project,{ type:'upgrade', before, after, revision:plan.revision, operation:'copy', paths:[moved] });
    expect(Buffer.from(await project.readFile(moved))).toEqual(variant(6));
    expect(Buffer.from(await project.readFile(j))).toEqual(variant(6));
    const next = await inspect();
    expect(next.rows.find(r => r.path === moved)?.canCopy).toBe(false);
    await project.updateConfig({ drawQueue:{ items:[j], index:0, createdAt:'2020', compareFolder:'textures',visibleInTree:true,
      source:{ kind:'project', folder:'textures',scope:'all' } } });
    await maintainUpgrade(project,{ type:'upgrade', before, after, revision:next.revision, operation:'queue', paths:[added] });
    expect(project.config.drawQueue?.items).toEqual([j,added]);
    expect(project.getFileEntry(added)).toBeUndefined();
    project.setReferenceCache(null);
    expect(Buffer.from(await readReferenceFile(project,added))).toEqual(variant(2));
  });
  it('preserves Bedrock native paths when reopening a queued reference',async () => {
    const { project, archive } = await create('bedrock');
    const before = await archive('old.mcpack', { [b]:png });
    const after = await archive('updated.mcpack', { [b]:variant(2), 'ui/hud_screen.json':bytes('{}') });
    const plan = await maintainUpgrade(project,{ type:'scanUpgrade', before, after }) as UpgradePlan;
    expect(plan.rows.find(r => r.path === 'ui/hud_screen.json')?.note).toContain('界面');
    await maintainUpgrade(project,{ type:'upgrade', before, after, revision:plan.revision, operation:'queue', paths:[b] });
    project.setReferenceCache(null);
    expect(Buffer.from(await readReferenceFile(project,b))).toEqual(variant(2));
    expect(project.config.drawQueue?.items).toEqual([b]);
  });
});

it('reports duplicate bytes and static-reference candidates without deleting resources',async () => {
  const { analyzePackSize } = await import('../src/main/services/maintenanceSize');
  const { project } = await create();
  const texture = 'assets/my_pack/textures/block/known.png';
  const other = 'assets/my_pack/textures/block/unknown.png';
  await project.writeFile(texture,variant(1));
  await project.writeFile(other,variant(1));
  await project.writeFile('assets/my_pack/models/block/cube.json',bytes('{"textures":{"wall":"my_pack:block/known"}}'));
  const report = await analyzePackSize(project);
  expect(report.groups).toBeGreaterThan(0);
  expect(report.repeatedBytes).toBeGreaterThanOrEqual(png.length);
  expect(report.rows.find(f => f.path === texture)).toMatchObject({ copies:2, reason:'' });
  expect(report.rows.find(f => f.path === other)?.reason).toContain('未发现');
  expect(Buffer.from(await project.readFile(other))).toEqual(variant(1));
});

it('protects persisted drafts on the other edition even when that editor is closed',async () => {
  const { project } = await create();
  const { textureSource } = await import('../src/main/services/textureSources');
  await project.writeFile(j,png);
  await scan(project);
  const peer = await ProjectStore.open(mirrorRootFor(project.root, 'bedrock'));
  stores.push(peer);
  await textureSource(peer,peer.root,b,'draft',bytes('LHS1draft'));
  await project.writeFile(j,variant(2));
  const plan = await scan(project);
  await expect(maintainSync(project,{ type:'sync', revision:plan.revision, choices:[{ java:j, choice:'java' }] },versions))
    .rejects.toThrow('未保存草稿');
  expect(Buffer.from(await peer.readFile(b))).toEqual(png);
});

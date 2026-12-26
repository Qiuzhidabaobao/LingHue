import { describe, expect, it, vi, afterEach } from 'vitest';
import { createRecovery, draftKey } from '../src/renderer/utils/recoveryStore';
import { projectProgress } from '../src/shared/projectProgress';

function store() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => map.set(k, v),
    removeItem: (k: string) => map.delete(k),
  } as unknown as Storage;
}
afterEach(() => { vi.useRealTimers(); });
describe('local editor recovery', () => {
  it('checkpoints continuous input and restores only the same project and editor', () => {
    vi.useFakeTimers();
    const storage = store();
    const open = (root = 'p', kind = 'text') => createRecovery(draftKey(root,'a',kind),'base',storage,vi.fn());
    const writer = open();
    writer.edit('one');
    vi.advanceTimersByTime(900);
    writer.edit('two');
    vi.advanceTimersByTime(300);
    expect(open().restore(changed => !changed, false)).toBe('two');
    expect(open('q').restore(()=>true,false)).toBe('base');
    expect(open('p','json').restore(()=>true,true)).toBe('base');
    writer.saved('two');
    expect(storage.getItem(draftKey('p','a','text'))).toBeNull();
  });
  it('signals an external edit and respects discard', () => {
    const storage = store();
    const source = createRecovery('k','{}',storage,vi.fn());
    source.edit('{"a":1}');
    source.flush();
    const ask = vi.fn(()=>false);
    expect(createRecovery('k','[]',storage,vi.fn()).restore(ask,true)).toBe('[]');
    expect(ask).toHaveBeenCalledWith(true,expect.any(Number));
    expect(storage.getItem('k')).toBeNull();
  });
  it('keeps edits made during save and cancels stale timers after undo', () => {
    vi.useFakeTimers();
    const storage = store();
    const writer = createRecovery('k','base',storage,vi.fn());
    writer.edit('a'); writer.edit('b'); writer.saved('a');
    expect(createRecovery('k','a',storage,vi.fn()).restore(changed=>!changed,false)).toBe('b');
    writer.edit('a'); vi.runAllTimers();
    expect(storage.getItem('k')).toBeNull();
  });
  it('warns once on quota failure without interrupting edits', () => {
    const storage = store();
    storage.setItem = () => {throw Error('full');};
    const warn = vi.fn();
    const writer = createRecovery('k','base',storage,warn);
    writer.edit('a'); writer.flush(); writer.flush();
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
describe('project progress', () => {
  const file = (path: string) => ({path,size:1,hash:path});
  it('deduplicates paths, excludes metadata and distinguishes missing files and vanilla choices', () => {
    const a = file('assets/minecraft/textures/block/a.png'), b = file('textures/blocks/b.png');
    const c = file('textures/items/c.png');
    const groups = projectProgress([a,file(a.path+'.mcmeta')],[a,b,c],{
      [a.path]:{state:'finished'},[b.path]:{state:'finished'},[c.path]:{state:'vanilla'}});
    expect(groups[0]).toMatchObject({finished:1,vanilla:1,remaining:1,percent:66.7});
    expect(groups.find(g=>g.name==='方块')).toMatchObject({percent:50,remaining:1});
    expect(groups.find(g=>g.name==='物品')?.percent).toBe(100);
  });
  it('includes entries beyond the old row limit and handles an empty project', () => {
    expect(projectProgress([],[],{})[0]?.percent).toBe(0);
    const files = Array.from({length:10000},(_,i)=>file('textures/ui/'+i+'.png'));
    expect(projectProgress(files,[],{})[0]?.remaining).toBe(10000);
  });
});

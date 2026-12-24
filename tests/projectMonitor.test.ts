import { describe,it,expect,vi,beforeEach,afterEach } from 'vitest';
import { ProjectMonitor,isPackChange } from '@main/services/projectMonitor';
import { emptyCheck } from '@main/services/projectIndex';
import { randomUUID } from 'node:crypto';

function fixture() {
  const emit=vi.fn(), ready=vi.fn();
  const target={root:'./missing-test-'+randomUUID(),partialIndex:true,indexCheckPending:true,
    reconcileIndex:vi.fn(async (_force?:boolean)=>{
      target.indexCheckPending=false;
      target.partialIndex=false;
      return emptyCheck();
    })};
  const monitor=new ProjectMonitor(target,emit,ready);
  monitor.start();
  return {target,emit,ready,monitor};
}
describe('background project monitor',()=>{
  beforeEach(()=>{vi.useFakeTimers();});
  afterEach(()=>{vi.useRealTimers();});
  it('does not poll its own cache and UI saves',()=>{
    expect(isPackChange('.linghue\\project.json')).toBe(false);
    expect(isPackChange('.linghue/file-index.v1.json')).toBe(false);
    expect(isPackChange('assets/pack/a.png')).toBe(true);
    expect(isPackChange(null)).toBe(true);
  });
  it('defers opening checks and debounces a burst of external changes',async()=>{
    const {monitor,emit,target,ready}=fixture();
    await vi.advanceTimersByTimeAsync(150);
    expect(emit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(20);
    expect(emit.mock.calls[1][0]).toMatchObject({state:'ready',changed:true});
    monitor.schedule(); monitor.schedule(); monitor.schedule();
    await vi.advanceTimersByTimeAsync(849);
    expect(target.reconcileIndex).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2);
    expect(target.reconcileIndex).toHaveBeenCalledTimes(2);
    expect(target.reconcileIndex).toHaveBeenLastCalledWith(true);
    expect(ready).toHaveBeenCalledOnce();
    monitor.close();
  });
  it('gates whole-pack requests, coalesces callers and rechecks edits made during the scan',async()=>{
    const {monitor,target}=fixture();
    let release!:()=>void;
    target.reconcileIndex.mockImplementationOnce(()=>new Promise(resolve=>{release=()=>resolve(emptyCheck());}));
    const wait=Promise.all([monitor.verify(),monitor.verify()]);
    expect(target.reconcileIndex).toHaveBeenCalledOnce();
    monitor.schedule();
    release();
    await wait;
    expect(target.reconcileIndex).toHaveBeenCalledTimes(2);
    monitor.close();
  });
  it('retries failed checks and suppresses late events after close',async()=>{
    const {monitor,target,emit}=fixture();
    target.reconcileIndex.mockRejectedValueOnce(Error('file busy'));
    await expect(monitor.verify()).rejects.toThrow('file busy');
    expect(emit.mock.calls.at(-1)?.[0].state).toBe('error');
    await monitor.verify();
    expect(emit.mock.calls.at(-1)?.[0].state).toBe('ready');
    monitor.schedule();
    monitor.close();
    await vi.advanceTimersByTimeAsync(1000);
    expect(target.reconcileIndex).toHaveBeenCalledTimes(2);
    await expect(monitor.verify()).rejects.toThrow();
  });
});

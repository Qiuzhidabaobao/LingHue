export function draftKey(root: string, path: string, kind: string) {
  return 'LingHue.recovery.1.' + JSON.stringify([root, path, kind]);
}

// Each open document owns its timer. A late write must never land in another file.
export function createRecovery(key: string, base: string, storage: Storage, warn: () => void) {
  let latest = base;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let warned = false;
  function attempt(task: () => void) {
    try { task(); } catch { if (!warned) warn(); warned = true; }
  }
  function stop() {
    clearTimeout(timer);
    timer = undefined;
  }
  function clear() {
    stop();
    latest = base;
    attempt(() => storage.removeItem(key));
  }
  function flush() {
    stop();
    if (latest !== base) attempt(() => storage.setItem(key, JSON.stringify({ base, text: latest, time: Date.now() })));
  }
  return {
    restore(ask: (changed: boolean, time: number) => boolean, json: boolean) {
      attempt(() => {
        const data = storage.getItem(key);
        if (!data) return;
        const record = JSON.parse(data);
        if (typeof record.text !== 'string' || typeof record.base !== 'string') throw Error('Invalid recovery');
        if (json) JSON.parse(record.text);
        if (record.text === base) return clear();
        if (ask(record.base !== base, record.time)) latest = record.text;
        else clear();
      });
      return latest;
    },
    edit(text: string) {
      if (text === latest) return;
      latest = text;
      if (text === base) clear();
      else timer ??= setTimeout(flush, 1200);
    },
    saved(text: string) {
      base = text;
      if (latest === base) clear();
      else flush();
    },
    clear, flush,
  };
}

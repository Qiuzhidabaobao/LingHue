/**
 * Start inside a trusted click/dblclick. Unlocked mouse movement stays scoped to the viewport.
 * The returned disposer is silent; only user-initiated exits invoke the exit callback.
 */
export function attachMouseLook(el: HTMLElement, move: (dx: number, dy: number)=>void, exit: ()=>void): ()=>void {
  const doc=el.ownerDocument;
  const host=doc.defaultView ?? window;
  const previousCursor=el.style.cursor;
  let active=true;
  let locked=doc.pointerLockElement===el;
  let previous: {x:number; y:number} | undefined;
  const mouse=(event: MouseEvent)=>{
    if (!active || (doc.pointerLockElement && doc.pointerLockElement!==el)) return;
    const dx=event.movementX ?? (previous ? event.clientX-previous.x : 0);
    const dy=event.movementY ?? (previous ? event.clientY-previous.y : 0);
    previous={x:event.clientX,y:event.clientY};
    if ((dx || dy) && Number.isFinite(dx) && Number.isFinite(dy)) move(dx,dy);
  };
  const leave=()=>{ previous=undefined; };
  const finish=()=>{
    if (!active) return;
    cleanup();
    exit();
  };
  const change=()=>{
    if (doc.pointerLockElement===el) locked=true;
    else if (locked || doc.pointerLockElement) finish();
  };
  const key=(event: KeyboardEvent)=>{
    if (event.key!=='Escape') return;
    event.preventDefault();
    event.stopPropagation();
    finish();
  };
  function cleanup() {
    if (!active) return;
    active=false;
    el.removeEventListener('mousemove',mouse);
    el.removeEventListener('mouseleave',leave);
    el.removeEventListener('blur',finish);
    host.removeEventListener('blur',finish);
    doc.removeEventListener('keydown',key,true);
    doc.removeEventListener('pointerlockchange',change);
    el.style.cursor=previousCursor;
    if (doc.pointerLockElement===el) doc.exitPointerLock?.();
  }
  if (el.tabIndex<0 && !el.hasAttribute('tabindex')) el.tabIndex=-1;
  el.focus({preventScroll:true});
  el.style.cursor='crosshair';
  el.addEventListener('mousemove',mouse);
  el.addEventListener('mouseleave',leave);
  el.addEventListener('blur',finish);
  host.addEventListener('blur',finish);
  doc.addEventListener('keydown',key,true);
  doc.addEventListener('pointerlockchange',change);
  if (!locked && el.requestPointerLock) {
    try {
      const pending=el.requestPointerLock();
      // Pointer lock can be denied by the embedder. The same mouse handler works without it.
      void pending?.then(()=>{
        if (!active && doc.pointerLockElement===el) doc.exitPointerLock?.();
      }).catch(()=>{});
    } catch { /* Unsupported/denied: use motion within the viewport. */ }
  }
  return cleanup;
}

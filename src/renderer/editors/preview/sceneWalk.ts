import * as THREE from 'three';
import type { ThreeViewport } from '../../three/viewport';
import { attachMouseLook } from './mouseLook';

export function enableSceneWalk(view: ThreeViewport, onChange: (active:boolean)=>void) {
  const { host, controls, camera } = view;
  let stop: (()=>void) | undefined;
  const enter = (event:MouseEvent) => {
    if (stop || event.button !== 0) return;
    event.preventDefault();
    const position = camera.position.clone();
    const target = controls.target.clone();
    const min = controls.minDistance;
    const angles = new THREE.Euler().setFromQuaternion(camera.quaternion,'YXZ');
    const keys = new Set<string>();
    const direction = new THREE.Vector3();
    controls.minDistance = .03;
    controls.enabled = false;
    const apply = () => {
      controls.target.copy(camera.position).add(direction.set(0,0,-1).applyEuler(angles));
      controls.update();
      view.invalidate();
    };
    const look = (dx:number,dy:number) => {
      angles.y -= dx*.0025;
      angles.x = THREE.MathUtils.clamp(angles.x-dy*.0025,-Math.PI/2+.01,Math.PI/2-.01);
      apply();
    };
    let frame = 0, previous = performance.now();
    const advance = (now:number) => {
      const speed = Math.min(50,now-previous)*.003;
      previous = now;
      const axis = (plus:string, minus:string) => Number(keys.has(plus))-Number(keys.has(minus));
      camera.position.add(direction.set(axis('d','a'),axis('e','q'),axis('s','w')).normalize()
        .applyAxisAngle(camera.up,angles.y).multiplyScalar(speed));
      apply();
      frame = keys.size ? requestAnimationFrame(advance) : 0;
    };
    const key = (e:KeyboardEvent) => {
      const k=e.key.toLowerCase();
      if (!/^[wasdqe]$/.test(k) || e.ctrlKey || e.altKey || e.metaKey) return;
      e.stopPropagation();
      e.preventDefault();
      if (e.type === 'keydown') keys.add(k); else keys.delete(k);
      if (!frame && keys.size) { previous=performance.now(); frame=requestAnimationFrame(advance); }
    };
    const release = attachMouseLook(host,look,()=>stop?.());
    host.ownerDocument.addEventListener('keydown',key,true);
    host.ownerDocument.addEventListener('keyup',key,true);
    stop = () => {
      release();
      cancelAnimationFrame(frame);
      host.ownerDocument.removeEventListener('keydown',key,true);
      host.ownerDocument.removeEventListener('keyup',key,true);
      controls.enabled=true;
      controls.minDistance=min;
      controls.target.copy(target);
      camera.position.copy(position);
      controls.update();
      view.invalidate();
      stop = undefined;
      onChange(false);
    };
    apply();
    onChange(true);
  };
  host.addEventListener('dblclick',enter);
  return () => { stop?.(); host.removeEventListener('dblclick',enter); };
}

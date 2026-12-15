import { create } from 'zustand';
import type { ElementBox, Rect } from './layout';

export interface PaintSession {
  project:string;
  file:string;
  texture:string;
  title:string;
  viewport:Rect;
  boxes:ElementBox[];
  images:Map<string,string>;
  scene:boolean;
  whole:boolean;
  values:Record<string,string>;
}
export const useUiPaint=create<{session:PaintSession|null}>(()=>({session:null}));

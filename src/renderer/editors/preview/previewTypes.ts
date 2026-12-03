import type { ParsedAnimation } from '@shared/animation';
import type { LoadedTexture } from '../../utils/texture';
import type { FramePlan } from './previewMath';

export type PreviewMode = 'texture' | 'tile' | 'animation' | 'block';

export type ComparePresentation = 'side-by-side' | 'overlay' | 'blink';

export type LightingMode = 'bright' | 'dim' | 'unlit';

export interface TextureModeProps {
  texture: LoadedTexture;
  path: string;
  referenceAvailable: boolean;
  compareMode: ComparePresentation;
}

export interface TileModeProps {
  texture: LoadedTexture;
  path: string;
  referenceAvailable: boolean;
  compareMode: ComparePresentation;
}

export interface AnimationModeProps {
  texture: LoadedTexture;
  path: string;
  animation: ParsedAnimation;
  frames: HTMLCanvasElement[];
  plan: FramePlan;
}

export interface BlockModeProps {
  texture: LoadedTexture;
  path: string;
}

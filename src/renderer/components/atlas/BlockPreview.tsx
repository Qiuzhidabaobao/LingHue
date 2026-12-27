import type { CSSProperties, ReactElement } from 'react';
import './blockPreview.css';

/** Already-loaded texture URLs (object or data URLs) for the three visible cube faces. */
export interface BlockPreviewFaces {
  top?: string | null;
  front?: string | null;
  right?: string | null;
}

export interface BlockPreviewProps {
  faces: BlockPreviewFaces;
  /** Edge length of one cube face in CSS pixels; defaults to the `--lh-block-face` token (42px). */
  faceSize?: number;
  className?: string;
  /** Accessible name; omit (or pass `decorative`) when the preview sits next to equivalent text. */
  label?: string;
  decorative?: boolean;
}

type FaceName = keyof BlockPreviewFaces;

const FACE_NAMES: readonly FaceName[] = ['top', 'front', 'right'];

/** Inline face background; CSS supplies the neutral patterned fallback when no URL exists. */
function faceStyle(url: string | null | undefined): CSSProperties | undefined {
  if (typeof url !== 'string') return undefined;
  const trimmed = url.trim();
  if (trimmed.length === 0) return undefined;
  const escaped = trimmed.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return {
    backgroundImage: `url("${escaped}")`,
    backgroundSize: '100% 100%',
    backgroundRepeat: 'no-repeat',
    backgroundPosition: 'center',
  };
}

/**
 * CSS-only isometric block: a 42px cube by default whose faces are plain background images.
 * The root is a <span> so it can sit inside atlas card buttons. No 3D library is involved.
 */
export function BlockPreview({
  faces,
  faceSize,
  className,
  label,
  decorative = false,
}: BlockPreviewProps): ReactElement {
  const sizeStyle =
    typeof faceSize === 'number' && Number.isFinite(faceSize) && faceSize > 0
      ? ({ '--lh-block-face': `${faceSize}px` } as CSSProperties)
      : undefined;
  const accessible = !decorative && typeof label === 'string' && label.trim().length > 0;
  const rootClassName = className ? `lh-block-preview ${className}` : 'lh-block-preview';

  return (
    <span
      className={rootClassName}
      style={sizeStyle}
      role={accessible ? 'img' : undefined}
      aria-label={accessible ? label : undefined}
      aria-hidden={accessible ? undefined : true}
    >
      <span className="lh-block-preview__shadow" aria-hidden="true" />
      <span className="lh-block-preview__cube" aria-hidden="true">
        {FACE_NAMES.map((face) => (
          <span
            key={face}
            className={`lh-block-preview__face lh-block-preview__face--${face}`}
            style={faceStyle(faces[face])}
            aria-hidden="true"
          />
        ))}
      </span>
    </span>
  );
}

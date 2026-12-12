/** Image helpers built on Chromium's native decoders (no image library, §2). */

export async function decodePng(bytes: Uint8Array): Promise<ImageBitmap> {
  return createImageBitmap(imageBlob(bytes, 'image/png'));
}

export async function decodeImageElement(bytes: Uint8Array): Promise<HTMLImageElement> {
  const url = bytesToObjectUrl(bytes);
  try {
    const image = new Image();
    image.decoding = 'async';
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error('图片解码失败'));
      image.src = url;
    });
    return image;
  } finally {
    // The element keeps its own decoded copy after load.
    URL.revokeObjectURL(url);
  }
}

function imageBlob(bytes: Uint8Array, type: string): Blob {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Blob([copy], { type });
}

export function bytesToObjectUrl(bytes: Uint8Array, type = 'image/png'): string {
  return URL.createObjectURL(imageBlob(bytes, type));
}

export async function encodePng(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('PNG 编码失败');
  return new Uint8Array(await blob.arrayBuffer());
}

export function isPowerOfTwo(value: number): boolean {
  return value > 0 && (value & (value - 1)) === 0;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

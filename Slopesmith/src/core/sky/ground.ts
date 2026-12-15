import { SKY_TIERS } from './ring';

/** The ground travels inside the document, including offline exports. Check size before decoding. */
export function groundBytes(base64: string): Uint8Array {
  if (typeof base64 !== 'string' || base64.length > 400000 || !base64.startsWith('iVBORw0KGgo'))
    throw new Error('Invalid ground PNG');
  const bytes = Uint8Array.from(atob(base64), ch => ch.charCodeAt(0));
  const view = new DataView(bytes.buffer);
  const size = SKY_TIERS.high.ground;
  if (
    bytes.length < 33 ||
    view.getUint32(12) !== 0x49484452 ||
    view.getUint32(16) !== size ||
    view.getUint32(20) !== size
  )
    throw new Error('Expected a square 256px ground PNG');
  return bytes;
}

export function groundUrl(png?: string): string | undefined {
  return png ? 'data:image/png;base64,' + png : undefined;
}

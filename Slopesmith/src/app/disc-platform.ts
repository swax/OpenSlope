/** Preserve an actionable reason before the importer worker serializes the error. */
export function discAccessError(error: unknown): string {
  if (error instanceof DOMException) {
    if (error.name === 'QuotaExceededError')
      return 'Browser storage is full. Unload unused maps or remove a saved disc, then try again.';
    if (error.name === 'NotReadableError')
      return 'The browser lost access to this image. Choose the disc again. If you’re in a private window, try a regular window.';
  }
  return error instanceof Error ? error.message : String(error);
}

/** Quick platform hints for the two different disc pickers. These are never
 * a substitute for the importer and the player's own game/region checks. */
export async function discPlatform(image: Blob): Promise<'Xbox' | 'PlayStation' | undefined> {
  const magic = 'MICROSOFT*XBOX*MEDIA';
  for (const partition of [0, 0x18300000, 0x0fd90000, 0x02080000, 0x1fb20000]) {
    const pos = partition + 32 * 2048;
    if (pos + 2048 > image.size) continue;
    const block = new Uint8Array(await image.slice(pos, pos + 2048).arrayBuffer());
    const matches = (at: number) => [...magic].every((c, i) => block[at + i] === c.charCodeAt(0));
    if (matches(0) && matches(2048 - magic.length)) return 'Xbox';
  }
  for (const pos of [16 * 2048, 16 * 2352 + 24, 16 * 2352 + 16]) {
    if (pos + 19 > image.size) continue;
    const header = new TextDecoder().decode(await image.slice(pos, pos + 19).arrayBuffer());
    if (header.slice(1, 6) === 'CD001' && header.slice(8) === 'PLAYSTATION') return 'PlayStation';
  }
}

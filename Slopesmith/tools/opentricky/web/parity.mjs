// Optional smoke check. The editor never sends the course to a server.
// Retain immutable output blobs in the test page until the game has closed.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export async function observeCourse(page) {
  await page.evaluate(() => {
    const NativeWorker = globalThis.Worker;
    globalThis.Worker = class extends NativeWorker {
      constructor(url, options) {
        super(url, options);
        if (new URL(url, globalThis.location.href).pathname === '/__opentricky/web/convert.worker.mjs') {
          this.addEventListener('message', ({ data }) => {
            if (data.type === 'course') globalThis.playTestCourse = data;
          });
        }
      }
    };
  });
}

export async function compareCourse(page, zip) {
  const sample = await page.evaluate(async () => {
    const output = globalThis.playTestCourse;
    delete globalThis.playTestCourse;
    if (!output) throw new Error('No converted course captured');
    const bytes = await output.detail.arrayBuffer();
    const view = new DataView(bytes);
    const u = p => view.getUint32(p, true);
    const sha = async data => {
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
      return Array.from(digest, c => c.toString(16).padStart(2, '0')).join('');
    };
    const draws = [];
    const images = [];
    let p = u(4);
    // Both exporters write OTD1. Compact draw identifiers can differ.
    // Compare model, flags, topology, and every vertex including normals and UVs.
    for (let i = 0; i < u(12); ++i, p += 64) {
      const n = u(p + 12);
      const count = u(p + 20);
      const points = new Uint32Array(bytes, u(p + 16), n * 8);
      for (let j = 0; j < points.length; ++j) if (points[j] === 0x80000000) points[j] = 0;
      const indices = new Uint8Array(bytes, u(p + 24), count * 4);
      draws.push([n, count, u(p + 28), await sha(points), await sha(indices)]);
    }
    for (let i = 0; i < u(16); ++i, p += 40) {
      const pixels = new Uint8Array(bytes, u(p + 32), u(p + 36));
      images.push([u(p + 16), u(p + 20), u(p + 24), u(p + 28), pixels.length, await sha(pixels)]);
    }
    const file = new globalThis.FileReader();
    const big = await new Promise((resolve, reject) => {
      file.onload = () => resolve(file.result.split(',')[1]);
      file.onerror = () => reject(file.error);
      file.readAsDataURL(output.archive);
    });
    return { draws, images, big };
  });
  // The ISO and game never cross this boundary. Pipe compact course bytes
  // and HD digests into a local checker, leaving no extracted files on disk.
  const file = fileURLToPath(new URL('../compare_play.py', import.meta.url));
  const result = spawnSync(process.env.OPENTRICKY_PYTHON || 'python', ['-B', file, zip], {
    input: JSON.stringify(sample),
    stdio: ['pipe', 'inherit', 'inherit'],
    windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error('The browser course differs from the desktop export. See comparison above.');
}

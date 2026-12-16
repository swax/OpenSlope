import * as THREE from 'three';
import type { NativeSkyPayload } from '../../shared/map-sky';
import { textFile, type ExportFile } from '../../core/export/files';
import { createNativeSkyBackdrop } from '../viewport/scene/native-sky';

const SIZE = 512;

/** Other games can use a kilometre-wide dome, transparent cloud layers,
 * inward or outward winding and many more draws than Tricky. Capture the
 * view from the origin with the very same backdrop as the public player.
 * Six camera-local faces also retain the sky underneath a jump. */
export async function discSkyFiles(payload: NativeSkyPayload, signal: AbortSignal): Promise<ExportFile[]> {
  signal.throwIfAborted();
  const sky = await createNativeSkyBackdrop(payload, new THREE.TextureLoader());
  let renderer: THREE.WebGLRenderer | undefined;
  try {
    signal.throwIfAborted();
    renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    renderer.setSize(SIZE, SIZE, false);
    renderer.setClearColor(sky.topColor);
    const scene = new THREE.Scene();
    scene.add(sky.group);
    // One extra texel past each edge lets the linear sampler cross a seam.
    const camera = new THREE.PerspectiveCamera((2 * Math.atan(SIZE / (SIZE - 2)) * 180) / Math.PI, 1, 0.005, 100000);
    const files: ExportFile[] = [];
    const materials = [],
      meshes = [];
    for (const [i, dir] of [
      [1, 0, 0],
      [-1, 0, 0],
      [0, 0, 1],
      [0, 0, -1],
      [0, 1, 0],
      [0, -1, 0],
    ].entries()) {
      signal.throwIfAborted();
      camera.up.set(0, dir[1] ? 0 : 1, dir[1] ? -dir[1] : 0);
      camera.lookAt(dir[0], dir[1], dir[2]);
      renderer.render(scene, camera);
      const png = await new Promise<Blob>((resolve, reject) =>
        renderer!.domElement.toBlob(blob =>
          blob ? resolve(blob) : reject(new Error('Could not capture the course sky.')),
        ),
      );
      const name = 'sky-' + i;
      files.push({ path: 'Skybox/Textures/' + name + '.png', bytes: new Uint8Array(await png.arrayBuffer()) });
      materials.push({ TexturePath: name + '.png' });
      meshes.push({ MeshPath: name + '.obj', MaterialID: i });
      // Inverse of the native backdrop's raw centimetres -> camera space.
      const lines: string[] = [];
      for (const [u, v] of [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 1],
      ]) {
        const p = new THREE.Vector3(2 * u - 1, 2 * v - 1, -1).applyQuaternion(camera.quaternion);
        lines.push(`v ${Math.round(-p.x * 100)} ${Math.round(p.z * 100)} ${Math.round(p.y * 100)}`);
        lines.push(`vt ${u ? 1 - 1 / SIZE : 1 / SIZE} ${v ? 1 - 1 / SIZE : 1 / SIZE}`);
      }
      lines.push(`vn ${dir[0]} ${-dir[2]} ${-dir[1]}`, 'f 1/1/1 2/2/1 3/3/1', 'f 1/1/1 3/3/1 4/4/1');
      files.push(textFile('Skybox/Meshes/' + name + '.obj', lines.join('\n') + '\n'));
    }
    const model = { ModelName: 'Course sky', ModelObjects: [{ ParentID: -1, MeshData: meshes }] };
    files.push(textFile('Skybox/Materials.json', JSON.stringify({ Materials: materials })));
    files.push(textFile('Skybox/Models.json', JSON.stringify({ Models: [model] })));
    files.push(textFile('Skybox/Sky.json', JSON.stringify({ Source: 'custom' })));
    return files;
  } finally {
    sky.dispose();
    renderer?.dispose();
    renderer?.forceContextLoss();
  }
}

import { Matrix4, Quaternion, Vector3 } from 'three';

/** Some disc importers store a column-major matrix instead of TRS fields.
 * Both live scenery and editable instances must place these models alike. */
export function instanceTransform(matrix: unknown) {
  if (!Array.isArray(matrix) || matrix.length !== 16 || !matrix.every(Number.isFinite)) return;
  const position = new Vector3();
  const rotation = new Quaternion();
  const scale = new Vector3();
  new Matrix4().fromArray(matrix).decompose(position, rotation, scale);
  return { Location: position.toArray(), Rotation: rotation.toArray(), Scale: scale.toArray() };
}

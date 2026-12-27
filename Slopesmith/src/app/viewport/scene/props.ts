import * as THREE from 'three';
import { createPropDrawCull } from './range-cull';
import { propLoadState, watchAssetLoads } from '../../state/asset-loads';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import type { AuthoredLight, PlacedProp, V3 } from '../../../core/doc/types';
import type { EffectsDocument } from '../../../core/effects/document';
import {
  authoredPropHasEffectCircumstance,
  authoredRollerMasses,
  authoredPropHoldsAtEnd,
  authoredPropMaterialControl,
  authoredPropMaterialEffects,
  effectAttachments,
} from '../../../core/effects/authoring';
import {
  animComboFromNode,
  animObjectFromNode,
  createAnimComboPlayback,
  createAnimDeltaPlayback,
  grantAnimDeltaPlayback,
  createAnimObjectPlayback,
  createTriggeredAnimObjectPlayback,
  isAnimComboEffect,
  isTextureFlipPulse,
  retriggerTriggeredAnimObjectPlayback,
  stepAnimComboPlayback,
  stepAnimDeltaPlayback,
  stepAnimObjectPlayback,
  stepTriggeredAnimObjectPlayback,
  triggerAnimComboPlayback,
  type AnimComboPlayback,
  type AnimComboSample,
  type AnimDeltaPlayback,
  type AnimObjectEffect,
  type AnimObjectPlayback,
  type MaterialControl,
  type TriggeredAnimObjectPlayback,
} from '../../../core/effects/world-effects';
import {
  isPropModelAnimation,
  samplePropModelCurve,
  samplePropModelRotation,
  samplePropModelTranslation,
  type PropModelAnimation,
  type PropModelClip,
} from '../../../core/reference/props';
import { facingArrowMaterial, facingArrowSegments } from './facing-arrows';
import type { GroupDef } from '../../../core/reference/groups';
import { expandGroupProps } from '../../../core/reference/groups';
import { placedPropOccluders, type ModelGeometry, type GeomSub } from '../../../core/export/props';
import { createPropShadowMasks } from '../../props/shadow-masks';
import type { ShadowMask } from '../../../core/lighting/shadow-mask';
import type { LightingOccluder } from '../../../core/lighting/occluders';
import { propLocalLightMix, propLocalLightPoint } from '../../../core/lighting/prop-lights';
import { EFFECT_PROP_OVERLAY_RENDER_ORDER } from '../constants';
import { placementQuat } from '../../../core/props/pose';
import type { PasteGhostPlacement } from '../../../core/props/clipboard';
import { authoredRig, freeLightToPlaced } from '../../../core/lighting/sign-lights';
import { addLightGizmo } from '../gizmo/geometry';
import type { PropAssets } from './prop-assets';
import type { LightsLayer } from './lights';
import type { Stage } from '../stage';
import type { ShadeMode } from '../types';
import { applyPropShade, disposePropShade, propContactTint, PROP_SHADE_TINT } from './prop-shade';
import type { RideObstacleSource } from '../../ride/physics';
import {
  authoredAmbientEmitter,
  authoredAmbientEvent,
  AUTHORED_AMBIENT_DEFAULT_M,
} from '../../../core/effects/external-sound';
import { soundRangeMaterial, soundRangeObject } from './sound-ranges';
import { clampEffectTriggerSize, isEffectTriggerProp } from '../../../core/effects/trigger-volume';
import { NATIVE_COLLISION_MODE, nativeContactState } from '../../../core/collision/native';
import { collisionProfileContactState, placedPropCollisionProfile, placedPropSolid } from '../../../core/props/contact';
import { groupMemberKey, groupMemberProp } from '../../../core/props/defaults';
import { createCollisionOverlay, UNITY_COLLISION_OVERLAY_COLOR } from './collision-overlay';
import type { EffectPieceMotion } from './reference-effects';

/** What placement mode holds: one model (or group), or — with `paste` — a copied SET posed about the anchor
 *  the cursor carries (core/props/clipboard.ts). A clipboard containing only lights has no model to load. */
export type PropArm = {
  level: string;
  model: number;
  baseOffset: number;
  group?: string;
  groupDefinition?: GroupDef;
  paste?: readonly PasteGhostPlacement[];
  pasteLights?: readonly Omit<AuthoredLight, 'id'>[];
};
type AnimatedPropMesh = { mesh: THREE.Mesh; object: number | null; pivot?: V3 };
type RuntimePropPiece = { mesh: THREE.Mesh; piece: number; pivot?: V3 };
interface AnimatedPropTrack {
  clip: PropModelClip;
  meshes: AnimatedPropMesh[];
  ambient: { effect: AnimObjectEffect; playback: AnimObjectPlayback } | null;
  runtime: { effect: AnimObjectEffect; playback: AnimObjectPlayback } | null;
  preview: TriggeredAnimObjectPlayback | null;
  /** An explicit frame held by the Effects inspector's clip timeline. It outranks every player — scrubbing
   *  is the author asking to see one pose, so nothing may advance it out from under them. */
  scrub: number | null;
}
function isBudgeted(playback: AnimObjectPlayback): playback is AnimDeltaPlayback {
  return 'budgetSeconds' in playback;
}

interface RuntimeProp {
  group: THREE.Group;
  base: THREE.Matrix4;
  tracks: AnimatedPropTrack[];
  pieces: RuntimePropPiece[];
  poseVersion: number;
}

/**
 * Authored placed props (Props mode): one Group per placement (a per-member child Group of textured submeshes)
 * under `stage.worldRoot` in data coords, plus the armed model's translucent ghost, the single/multi selection
 * handles and the identify flash. Submesh geometry / group defs / outline edges come from the shared PropAssets
 * cache; the authored light rig (LightsLayer) lights the placed props. The shell owns the input dispatch
 * (pickOrPlaceProp / the MMB prop-copy / the wheel-turn), reading this layer's public ghost + selection state.
 */
export function createPropsLayer(stage: Stage, assets: PropAssets, lights: LightsLayer, onLightingChanged = () => {}) {
  const shadowMask = createPropShadowMasks(assets.propTex);
  let lightingOccluders: LightingOccluder[] = [];
  let lightingGeometryVersion = '';
  function refreshLightingOccluders(props: readonly PlacedProp[]) {
    shadowMask.begin();
    const models = new Map<string, ModelGeometry | null>();
    const masks = new Map<GeomSub, ShadowMask | null | undefined>();
    let geometryVersion = '';
    const expanded = props
      .filter(p => p.visible !== false && !isEffectTriggerProp(p))
      .flatMap(p => {
        const def = p.group ? (p.groupDefinition ?? assets.groupDefs.get(`${p.level}:${p.group}`)) : undefined;
        return def ? expandGroupProps(p, def) : [p];
      });
    const next = placedPropOccluders(
      expanded,
      (level, model) => {
        const key = `${level}:${model}`;
        if (!models.has(key))
          models.set(
            key,
            assets.propGeom.has(key)
              ? {
                  subs: assets.propGeom.get(key)!.map(sub => {
                    const positions = sub.geometry.getAttribute('position') as THREE.BufferAttribute;
                    const indices = sub.geometry.index;
                    geometryVersion += `${sub.geometry.uuid}:${positions.version}:${indices?.version}:${
                      (sub.geometry.getAttribute('uv') as THREE.BufferAttribute | undefined)?.version
                    };`;
                    const geometry = {
                      mat: sub.mat,
                      positions: positions.array,
                      indices: indices?.array ?? new Uint32Array(),
                      uvs: sub.geometry.getAttribute('uv')?.array ?? [],
                    };
                    masks.set(
                      geometry,
                      shadowMask.read(sub.level, sub.frames[0] ?? sub.tex, {
                        mode: sub.alphaMode,
                        alphaPass: sub.blend,
                        priority: sub.prio,
                        pixelAlpha: sub.pixelAlpha,
                      }),
                    );
                    return geometry;
                  }),
                }
              : null,
          );
        return models.get(key)!;
      },
      (_prop, sub) => masks.get(sub),
    );
    const changed =
      geometryVersion !== lightingGeometryVersion ||
      next.length !== lightingOccluders.length ||
      next.some((mesh, i) => {
        const prior = lightingOccluders[i];
        return (
          mesh.positions !== prior.positions ||
          mesh.indices !== prior.indices ||
          mesh.mask !== prior.mask ||
          (mesh.mask && mesh.uvs !== prior.uvs) ||
          mesh.matrix!.some((value, j) => value !== prior.matrix![j])
        );
      });
    lightingOccluders = next;
    lightingGeometryVersion = geometryVersion;
    if (changed) onLightingChanged();
  }
  async function prepareLightingOccluders(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    if (shadowMask.ready) return;
    await new Promise<void>((resolve, reject) => {
      const finish = () => {
        if (!signal?.aborted && !shadowMask.ready) return;
        stop();
        signal?.removeEventListener('abort', finish);
        if (signal?.aborted) reject(signal.reason);
        else resolve();
      };
      const stop = watchAssetLoads(finish);
      signal?.addEventListener('abort', finish, { once: true });
      finish();
    });
  }
  const triangleMeshes = (meshes: THREE.Mesh[]) => {
    const proxyOwners = new Set(
      meshes
        .filter(mesh => mesh.userData.authoredCollision instanceof THREE.BufferGeometry)
        .map(mesh => mesh.userData.authoredCollisionOwner),
    );
    return meshes.filter(
      mesh =>
        mesh.userData.authoredCollision instanceof THREE.BufferGeometry ||
        !proxyOwners.has(mesh.userData.authoredCollisionOwner),
    );
  };
  const collisionGeometry = (mesh: THREE.Mesh): THREE.BufferGeometry =>
    mesh.userData.authoredCollision ?? mesh.geometry;
  function triangleColliderPieces(
    meshes: THREE.Mesh[],
    model: number,
    source: NonNullable<PlacedProp['nativeCollision']>['instanceSource'],
  ) {
    const proxies = source ? assets.nativeCollisionGeometries(source.level, source.index, model) : [];
    if (!meshes.length || !proxies.length)
      return triangleMeshes(meshes).map(mesh => ({ mesh, geometry: collisionGeometry(mesh) }));
    // Both the raw proxies and the render geometry use model-local centimetres. Match their object transforms.
    const pieces = [...new Map(meshes.map(mesh => [Number(mesh.userData.nativeCollisionObject), mesh])).entries()]
      .sort(([a], [b]) => a - b)
      .map(([, mesh]) => mesh);
    return proxies.map((geometry, index) => ({ mesh: pieces[index] ?? meshes[0], geometry }));
  }
  const placedPropGroup = new THREE.Group();
  const drawCull = createPropDrawCull();
  const collisionOverlay = createCollisionOverlay(stage.worldRoot);
  const unityCollisionOverlay = createCollisionOverlay(stage.worldRoot, {
    name: 'Selected Unity collider',
    activeColor: UNITY_COLLISION_OVERLAY_COLOR,
    inactiveColor: UNITY_COLLISION_OVERLAY_COLOR,
    unity: true,
  });
  let collisionOverlayWanted = true;
  let propsVisible = true;
  const soundRangeGroup = new THREE.Group(); // selected type-0 ambient listener radius (display only)
  const soundRangeMat = soundRangeMaterial();
  // A SURFACELESS model (an authored model with every quad carved away, or a retail model with no renderable
  // submeshes) would place as nothing — invisible and unclickable. Its placements render this stand-in
  // wireframe box instead (the Effects trigger-volume look, in a neutral grey), base-seated at the placement
  // origin in editor metres so the pose's yaw/scale apply like real geometry. Wireframe is a render mode
  // only — raycasts still hit the box faces, so the mesh carries userData.propIndex and picking/selection
  // work; it is never a Play collider.
  const placeholderGeo = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  const placeholderMat = new THREE.MeshBasicMaterial({
    color: 0x9fb3c8,
    wireframe: true,
    transparent: true,
    opacity: 0.55,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const placeholderEdgeGeo = new LineSegmentsGeometry().fromEdgesGeometry(new THREE.EdgesGeometry(placeholderGeo));
  const missingPropMat = new THREE.MeshBasicMaterial({
    color: 0xff00ff,
    wireframe: true,
    transparent: true,
    opacity: 0.9,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  let loadSignature = '';
  const propLoadSignature = (props: PlacedProp[]) =>
    props
      .map(prop =>
        assets
          .membersOf(prop.level, prop.model, prop.name, prop.group, prop.groupDefinition)
          .map(member => propLoadState(member.level ?? prop.level, member.model))
          .join(','),
      )
      .join(';');
  const stopAssetWatching = watchAssetLoads(propsChanged => {
    if (!lastPlacedArgs) return;
    const { props, selIdx, multiSel, effects, hiddenIndices } = lastPlacedArgs;
    // Texture completions can't change which models are installed. Revisit the placements once
    // when all required cutout images have settled, before prepareLightingOccluders resolves.
    if (propsChanged && propLoadSignature(props) !== loadSignature)
      setPlacedProps(props, selIdx, multiSel, effects, hiddenIndices);
    else if (shadowMask.settledBatch) refreshLightingOccluders(props);
  });
  // Effects-authored trigger volumes are real generated box geometry (unlike the surfaceless-model stand-in):
  // the viewport uses it for selection and Test-mode contact, and export bakes the same centred unit box at
  // the authored size. Purple keeps it in the Effects visual language while the packed instance stays hidden.
  const effectTriggerGeo = new THREE.BoxGeometry(1, 1, 1);
  const effectTriggerMat = new THREE.MeshBasicMaterial({
    color: 0x9b63ff,
    wireframe: true,
    transparent: true,
    opacity: 0.72,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const effectTriggerEdgeGeo = new LineSegmentsGeometry().fromEdgesGeometry(new THREE.EdgesGeometry(effectTriggerGeo));
  // Effects-mode decoration is deliberately outside placedPropGroup. Props-mode picking raycasts only
  // placedPropGroup, so showing/hiding effect hosts can never replace or intercept the normal prop meshes.
  const effectPropOutlineGroup = new THREE.Group();
  const effectRuntimeOutlines = new Map<string, { group: THREE.Group; base: THREE.Matrix4 }>();
  let placedPropMeshes: THREE.Object3D[] = []; // per placement: its Group (sparse until geom loads)
  const runtimeProps = new Map<string, RuntimeProp>();
  const runtimePropVisibility = new Map<string, boolean>();
  // Mesh-throw is authored against native model-object ids. Keep its transient offsets outside the document
  // and outside userData: rebuilding Props discards these weak keys, while a Test reset can restore the exact
  // animation pose each shard had before the collision.
  const runtimePieceMotions = new WeakMap<THREE.Mesh, EffectPieceMotion>();
  const runtimePieceBases = new WeakMap<THREE.Mesh, THREE.Matrix4>();
  // Placements whose graph installs a material receiver, and the private material variants built for them.
  // A control message must reach only the prop it was sent to, so these never share the ambient cache entry.
  let controlledProps = new Map<string, MaterialControl>();
  const controlledPropMaterials = new Map<string, Set<THREE.Material>>();
  // Every placement's animated materials, controlled or shared. Preview needs to reach the shared ones too:
  // an ordinary scrolling prop keeps the ambient cache entry, and that entry is what its clock lives on.
  const effectPropMaterials = new Map<string, Set<THREE.Material>>();
  const stoppedPropEffects = new Set<string>();
  let worldEffectsEnabled = false;
  let selectedProp: number | null = null;
  let multiSelProps: number[] = [];
  let lastPlacedProps: PlacedProp[] = []; // the doc props last rendered (marquee projection + centroid)
  /** The mountain's hit-gated claim order, so an uploaded WAV's region is drawn for the event it took over
   *  rather than for the -1 a file-backed emitter would otherwise read as. */
  let hitGatedClaims: readonly string[] = [];
  let effectPropsVisible = false;
  let triggerPropsVisible = false;
  let effectPropIds = new Set<string>();
  let selectedEffectPropIds = new Set<string>();
  let effectTriggerMeshes: THREE.Mesh[] = []; // authored trigger boxes draw only in Effects mode
  const multiHandleLast = new THREE.Vector3(); // the centre handle's data-space pos at the last gizmo report

  // Props placement mode: the armed model + a translucent ghost of it under the cursor, seated at the exact
  // pose a click will commit. Alt+wheel or ← / → turns the ghost (Shift+wheel resizes) while the plain wheel
  // keeps zooming; a click places and the tool stays armed (stamp more). Null = select mode.
  let propArm: PropArm | null = null;
  let propGhost: THREE.Group | null = null; // the ghost meshes (under worldRoot, data coords)
  let propGhostHit: THREE.Vector3 | null = null; // last terrain hit under the ghost (world coords)
  let highlightedLine: string | null = null; // the selected prop line, whose members wear the outline
  let pendingYaw = 0; // ghost turn — random per arm / drop, turnPending adjusts
  let pendingScale = 1; // ghost size — Shift+wheel adjusts, kept across drops
  let yawManual = false; // turned by hand: keep the yaw across drops (no re-roll)

  let propGhostMats: THREE.Material[] = []; // translucent material clones, disposed on rebuild
  let propGhostGeos: THREE.BufferGeometry[] = []; // owned light-preview buffers, disposed on rebuild
  const propMoveHandle = new THREE.Object3D(); // scene-root gizmo anchor for the selected prop
  let localLightMats: THREE.Material[] = []; // per-placement lighting variants, disposed on rebuild
  // Where a prop reads the light on the ground beneath it; null = sun preview off, props on the studio rig.
  let groundLightAt: ((p: V3) => number | null) | null = null;
  // The last full rebuild's arguments, so a re-light can reproduce it without the caller re-supplying
  // selection / effects state it has no reason to still be holding.
  let lastPlacedArgs: {
    props: PlacedProp[];
    selIdx: number | null;
    multiSel: number[];
    effects?: EffectsDocument | null;
    hiddenIndices?: ReadonlySet<number>;
  } | null = null;
  let flashBox: THREE.Box3Helper | null = null; // the identify flash (a white box around one placement)
  let flashTimer = 0;

  // Face-normal arrows on the SELECTED placement (facing-arrows.ts) — the orientation instrument for
  // authored models AND the parity reference for retail ones. They ride the tile-orientation F toggle
  // (setNormalArrows): arrows are still built with each selection, only their visibility follows the flag,
  // so toggling F never forces a placement rebuild.
  const normalArrowMat = facingArrowMaterial();
  let normalArrowGeos: THREE.BufferGeometry[] = []; // per-rebuild line buffers, disposed on rebuild
  let normalArrowObjs: THREE.Object3D[] = []; // the live arrow objects, for the F-toggle flip
  let normalArrowsOn = false;

  /** The tile-orientation F toggle's prop half: facing arrows on the selected placement. */
  function setNormalArrows(on: boolean) {
    normalArrowsOn = on;
    for (const o of normalArrowObjs) o.visible = on;
  }

  /**
   * Arm placement mode with a model (or put it down with null). While armed, a translucent ghost of the
   * model rides the cursor over the terrain — seated by `baseOffset`×scale like the real drop — and a click
   * commits it at the ghost's exact pose (onPlaceProp). The turn starts random and re-rolls per drop until a
   * hand turn (turnPending) takes manual control; the size persists across drops. A pasted set arrives as it was
   * copied — unturned, full size — and holds that turn, since its placements' own turns are what it carries.
   * (The shell drops the read-only ref selection.)
   */
  function setArmed(arm: PropArm | null) {
    const rearming =
      !!arm &&
      (!propArm ||
        propArm.paste !== arm.paste ||
        propArm.pasteLights !== arm.pasteLights ||
        propArm.level !== arm.level ||
        propArm.model !== arm.model ||
        propArm.group !== arm.group ||
        propArm.groupDefinition !== arm.groupDefinition);
    propArm = arm;
    if (rearming && arm.paste) {
      pendingYaw = 0;
      yawManual = true;
      pendingScale = 1;
    } else if (rearming) {
      pendingYaw = Math.random() * 360;
      yawManual = false;
      pendingScale = 1;
    }
    disposePropGhost();
    if (arm) buildPropGhost(); // hidden until the cursor hovers the terrain (seatPropGhost)
  }

  /** Build the armed model's ghost: its cached submeshes under translucent clones of their real materials,
   *  so the preview is the textured prop at half strength — for a group, the whole assembly; for a pasted set,
   *  every placement at its pose about the anchor. Never pickable. */
  function buildPropGhost() {
    if (!propArm) return;
    const g = new THREE.Group();
    g.matrixAutoUpdate = false;
    g.visible = false;
    if (propArm.paste) {
      for (const placement of propArm.paste) {
        const placed = new THREE.Group();
        placed.matrixAutoUpdate = false;
        placed.matrix.copy(placementPose(placement));
        if (addGhostModel(placed, placement.level, placement.model, placement.group, placement.groupDefinition))
          g.add(placed);
      }
      const positions: number[] = [],
        colors: number[] = [];
      const rig = authoredRig((propArm.pasteLights ?? []).map(freeLightToPlaced));
      for (const light of rig.lights) addLightGizmo(positions, colors, light, new THREE.Color());
      if (positions.length) {
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
        geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
        const material = new THREE.LineBasicMaterial({
          vertexColors: true,
          transparent: true,
          opacity: 0.55,
          depthWrite: false,
        });
        const lines = new THREE.LineSegments(geometry, material);
        lines.raycast = () => {
          /* preview never intercepts placement */
        };
        propGhostGeos.push(geometry);
        propGhostMats.push(material);
        g.add(lines);
      }
    } else addGhostModel(g, propArm.level, propArm.model, propArm.group, propArm.groupDefinition);
    if (!g.children.length) return;
    stage.worldRoot.add(g);
    propGhost = g;
    propGhostHit = null;
  }

  /** One model's (or group's) ghost meshes under `parent`, in the placement's own frame. False when none of
   *  its geometry is cached — the host loads geometry before arming, so a miss just means no ghost for it. */
  function addGhostModel(
    parent: THREE.Group,
    level: string,
    model: number,
    group?: string,
    definition?: GroupDef,
  ): boolean {
    let tris = 0; // renderable triangles across the members — 0 with cached geometry = surfaceless model
    let added = false;
    for (const member of assets.membersOf(level, model, '', group, definition)) {
      const subs = assets.propGeom.get(`${member.level ?? level}:${member.model}`);
      if (!subs) continue;
      const child = new THREE.Group();
      child.matrixAutoUpdate = false;
      child.matrix.copy(assets.memberLocalMatrix(member));
      for (const sub of subs) {
        tris += sub.geometry.index?.count ?? 0;
        // A ghost deliberately owns translucent/no-depth state; do not let a later texture-alpha decode
        // replace that overlay state with the source material's opaque/cutout state.
        const m = assets.propTex.variant(
          assets.propTex.material(sub.level, sub.tex, undefined, [], undefined, {
            blend: sub.blend,
            priority: sub.prio,
            pixelAlpha: sub.pixelAlpha,
            alphaMode: sub.alphaMode,
            sheet: sub.sheet,
          }),
          false,
        ); // shares the (maybe still loading) map
        m.transparent = true;
        m.opacity = 0.55;
        m.depthWrite = false;
        m.alphaHash = false; // opacity belongs to the ghost blend, not to cutout coverage
        m.needsUpdate = true;
        propGhostMats.push(m);
        const mesh = new THREE.Mesh(sub.geometry, m);
        mesh.raycast = () => {
          /* the ghost is never a pick target */
        };
        child.add(mesh);
      }
      parent.add(child);
      added = true;
    }
    if (added && !tris) {
      // the model has no surfaces — preview the same stand-in box its placement will render
      const m = placeholderMat.clone();
      m.opacity = 0.3;
      propGhostMats.push(m);
      const mesh = new THREE.Mesh(placeholderGeo, m);
      mesh.raycast = () => {
        /* the ghost is never a pick target */
      };
      parent.add(mesh);
    }
    return added;
  }

  function disposePropGhost() {
    if (propGhost) {
      stage.worldRoot.remove(propGhost);
      propGhost = null;
    }
    for (const m of propGhostMats) m.dispose();
    propGhostMats = [];
    for (const geometry of propGhostGeos) geometry.dispose();
    propGhostGeos = [];
    propGhostHit = null;
  }

  /** Seat the ghost at the last terrain hit under the cursor with the pending turn / size — the exact
   *  pose the committed placement will render with (its members already carry their local matrices). */
  function seatPropGhost() {
    const g = propGhost,
      arm = propArm,
      hit = propGhostHit;
    if (!g) return;
    if (!arm || !hit) {
      g.visible = false;
      return;
    }
    g.matrix.copy(placementPose({ pos: seatedDropPos(hit), yaw: pendingYaw, scale: pendingScale }));
    g.visible = true;
  }

  /** Turn the held prop's pending drop by `deg` (Alt+wheel, ← / →; + = clockwise seen from above, through
   *  the world's chirality flip) and re-seat the ghost. A hand turn takes manual control, so the turn now holds
   *  across drops instead of re-rolling. False when nothing is held. */
  function turnPending(deg: number): boolean {
    if (!propArm) return false;
    pendingYaw = (((pendingYaw + deg) % 360) + 360) % 360;
    yawManual = true;
    seatPropGhost();
    return true;
  }

  /** The seated data-space origin a drop at this terrain hit (world coords) commits: the click point with
   *  the model's base offset (scaled) taken out of the height, Z negated back to data. */
  function seatedDropPos(hit: THREE.Vector3): V3 {
    return stage.snapDataPoint([hit.x, hit.y - (propArm?.baseOffset ?? 0) * pendingScale, -hit.z]);
  }

  /** Props-mode hover (pointer already cast): track the terrain under the cursor and re-seat the ghost. */
  function updateGhost() {
    if (!propArm || !propGhost || !stage.terrainMesh) return;
    propGhostHit = stage.groundHit(); // BVH-accelerated: this runs on every pointer move (see Stage.groundHit)
    seatPropGhost();
  }

  // The placed props' materials follow the shade view — textured, neutral clay in Surface, triangle wires
  // in Wireframe. Visibility stays with the global props toggle alone, so wireframe view shows wire props.
  let shade: ShadeMode = 'textured';
  let placedPropDrawCount = 0;

  /** Show / hide the authored placed props (the global props toggle drives this alongside the reference props). */
  function setVisible(on: boolean) {
    propsVisible = on;
    placedPropGroup.visible = on;
    soundRangeGroup.visible = on;
    collisionOverlay.setVisible(on && collisionOverlayWanted);
    unityCollisionOverlay.setVisible(on && collisionOverlayWanted);
  }

  /** Visible authored prop submeshes; each is currently one ordinary draw object. */
  const currentRenderStats = { draws: 0 };
  function renderStats() {
    currentRenderStats.draws = placedPropGroup.visible ? placedPropDrawCount : 0;
    return currentRenderStats;
  }

  /** Props follow the shade view like the terrain: textured / neutral solid / triangle wires. */
  function setShadeMode(m: ShadeMode) {
    if (m === shade) return;
    shade = m;
    applyPropShade(placedPropGroup, shade);
    placedPropGroup.traverse(object => {
      const topology = object.userData.propSelectionTopology;
      if (topology === 'feature' || topology === 'wire')
        object.visible = topology === (shade === 'none' ? 'wire' : 'feature');
    });
  }

  /** A placement's authored pose (position + rotation + uniform scale) in data space, rendered under
   *  worldRoot. The rotation comes from the shared resolver (core/props/pose), the same one the export bake
   *  and the canonical instance read, so a tilted prop draws where it ships. */
  function placementPose(pp: { pos: V3; yaw: number; pitch?: number; roll?: number; scale: number }): THREE.Matrix4 {
    const [qx, qy, qz, qw] = placementQuat(pp);
    return new THREE.Matrix4().compose(
      new THREE.Vector3(pp.pos[0], pp.pos[1], pp.pos[2]),
      new THREE.Quaternion(qx, qy, qz, qw),
      new THREE.Vector3(pp.scale, pp.scale, pp.scale),
    );
  }

  function propAnimObjectEffect(
    document: EffectsDocument | null | undefined,
    propId: string | undefined,
  ): AnimObjectEffect | null {
    if (!document || !propId) return null;
    const attachment = effectAttachments(document).find(item => item.enabled && item.target.id === propId);
    const slot = attachment ? document.slots.find(item => item.id === attachment.slot) : null;
    const graphId = slot?.circumstances.persistent;
    const graph = graphId ? document.graphs.find(item => item.id === graphId) : null;
    for (const node of graph?.nodes ?? []) {
      // A combo's idle window is an ordinary ambient clip; what makes it a combo is the SECOND window, which
      // waits for control command 3 [Trailmap: 230-level-ssf sub 258]. So it installs down the same path.
      const effect = animObjectFromNode(node) ?? animComboFromNode(node);
      if (effect) return effect;
    }
    return null;
  }

  interface HierarchyPoseCache {
    restInverse: THREE.Matrix4[];
    frame: number | null;
    deltas: THREE.Matrix4[];
  }
  const hierarchyPoseCache = new WeakMap<PropModelAnimation, HierarchyPoseCache>();

  function hierarchyLocalMatrix(
    animation: PropModelAnimation,
    objectIndex: number,
    frame: number | null,
  ): THREE.Matrix4 {
    const object = animation.objects[objectIndex];
    if (!object) return new THREE.Matrix4();
    if (frame === null || !object.channels?.some(curve => !!curve?.length))
      return new THREE.Matrix4().compose(
        new THREE.Vector3(...object.restPosition),
        new THREE.Quaternion(...object.restRotation),
        new THREE.Vector3(...object.restScale),
      );
    // An animated object's ROTATION comes from its channels alone: a component with no curve is ZERO, not
    // its base value and not its rest value [Trailmap: 120-objects]. Translation still starts from the base.
    const position = new THREE.Vector3(...(object.basePosition ?? object.restPosition));
    const euler = new THREE.Vector3();
    for (let axis = 0; axis < 3; axis++) {
      const translation = object.channels[axis],
        rotation = object.channels[axis + 3];
      if (translation?.length) position.setComponent(axis, samplePropModelCurve(translation, frame));
      if (rotation?.length) euler.setComponent(axis, samplePropModelCurve(rotation, frame));
    }
    return new THREE.Matrix4().compose(
      position,
      new THREE.Quaternion().setFromEuler(
        new THREE.Euler(
          THREE.MathUtils.degToRad(euler.x),
          THREE.MathUtils.degToRad(euler.y),
          THREE.MathUtils.degToRad(euler.z),
          'ZYX',
        ),
      ),
      new THREE.Vector3(...object.restScale),
    );
  }

  function hierarchyWorldMatrices(
    animation: PropModelAnimation,
    frame: number | null,
    basis?: readonly THREE.Matrix4[],
  ): THREE.Matrix4[] {
    const world: (THREE.Matrix4 | undefined)[] = new Array(animation.objects.length);
    const visiting = new Set<number>();
    const resolve = (index: number): THREE.Matrix4 => {
      if (world[index]) return world[index]!;
      // An AnimCombo composes its triggered pose onto the one each part was holding when it fired, per part
      // and before the hierarchy is walked, exactly as the engine rewrites each part matrix in place.
      const own = hierarchyLocalMatrix(animation, index, frame);
      const held = basis?.[index];
      const local = held ? held.clone().multiply(own) : own;
      if (visiting.has(index)) return local;
      visiting.add(index);
      const parent = animation.objects[index]?.parent ?? -1;
      const result =
        parent >= 0 && parent < animation.objects.length && parent !== index
          ? resolve(parent).clone().multiply(local)
          : local;
      visiting.delete(index);
      return (world[index] = result);
    };
    return animation.objects.map((_, index) => resolve(index));
  }

  function hierarchyDeltas(animation: PropModelAnimation, frame: number): THREE.Matrix4[] {
    let cache = hierarchyPoseCache.get(animation);
    if (!cache) {
      const rest = hierarchyWorldMatrices(animation, null);
      cache = {
        restInverse: rest.map(matrix => matrix.clone().invert()),
        frame: null,
        deltas: rest.map(() => new THREE.Matrix4()),
      };
      hierarchyPoseCache.set(animation, cache);
    }
    if (cache.frame !== frame) {
      cache.frame = frame;
      cache.deltas = hierarchyWorldMatrices(animation, frame).map((matrix, index) =>
        matrix.clone().multiply(cache!.restInverse[index]),
      );
    }
    return cache.deltas;
  }

  /** The one (frame, basis) pair a running combo is drawing. Combos are one-shots, so this holds a single
   *  pair per clip rather than growing the table `hierarchyDeltas` keeps for ambient motion. */
  const comboDeltaCache = new WeakMap<PropModelAnimation, { frame: number; basis: number; deltas: THREE.Matrix4[] }>();

  function hierarchyComboDeltas(animation: PropModelAnimation, frame: number, basis: number): THREE.Matrix4[] {
    const cached = comboDeltaCache.get(animation);
    if (cached && cached.frame === frame && cached.basis === basis) return cached.deltas;
    hierarchyDeltas(animation, basis); // seeds restInverse
    const restInverse = hierarchyPoseCache.get(animation)!.restInverse;
    const held = animation.objects.map((_, index) => hierarchyLocalMatrix(animation, index, basis));
    const deltas = hierarchyWorldMatrices(animation, frame, held).map((matrix, index) =>
      matrix.clone().multiply(restInverse[index]),
    );
    comboDeltaCache.set(animation, { frame, basis, deltas });
    return deltas;
  }

  const animationAxes = [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)] as const;
  function animationDelta(
    clip: PropModelClip,
    object: number | null,
    frame: number,
    basis: number | null = null,
  ): THREE.Matrix4 | null {
    if (isPropModelAnimation(clip)) {
      if (object === null) return null;
      const deltas = basis === null ? hierarchyDeltas(clip, frame) : hierarchyComboDeltas(clip, frame, basis);
      return deltas[object] ?? null;
    }
    const pose = (at: number) => {
      const translation = samplePropModelTranslation(clip, at);
      const move = new THREE.Matrix4().makeTranslation(translation[0], translation[1], translation[2]);
      return clip.axis === undefined
        ? move
        : move.multiply(
            new THREE.Matrix4().makeRotationAxis(
              animationAxes[clip.axis],
              THREE.MathUtils.degToRad(samplePropModelRotation(clip, at)),
            ),
          );
    };
    return basis === null ? pose(frame) : pose(basis).multiply(pose(frame));
  }

  function applyAnimationTrack(track: AnimatedPropTrack, frame: number | null, basis: number | null = null) {
    for (const entry of track.meshes) {
      const base =
        frame === null
          ? new THREE.Matrix4()
          : (animationDelta(track.clip, entry.object, frame, basis) ?? new THREE.Matrix4());
      const motion = runtimePieceMotions.get(entry.mesh);
      if (motion) {
        runtimePieceBases.set(entry.mesh, base.clone());
        applyRuntimePieceMotion(entry.mesh, base, motion, entry.pivot);
      } else entry.mesh.matrix.copy(base);
      entry.mesh.matrixWorldNeedsUpdate = true;
    }
  }

  /** Apply one mesh-throw sample in world space, then bring it back under the placed prop's parent. Geometry
   * stays authored in model coordinates, so rotating around its bounds centre makes a shard tumble around
   * itself instead of orbiting the placement origin. The full matrix conversion also preserves arbitrary
   * placement yaw and scale. */
  function applyRuntimePieceMotion(mesh: THREE.Mesh, base: THREE.Matrix4, motion: EffectPieceMotion, pivotHint?: V3) {
    const parent = mesh.parent;
    if (!parent) {
      mesh.matrix.copy(base);
      return;
    }
    const geometry = mesh.geometry as THREE.BufferGeometry;
    if (!pivotHint && !geometry.boundingSphere) geometry.computeBoundingSphere();
    const localCentre = pivotHint
      ? new THREE.Vector3().fromArray(pivotHint)
      : (geometry.boundingSphere?.center ?? new THREE.Vector3());
    parent.updateWorldMatrix(true, false);
    const parentWorld = parent.matrixWorld.clone();
    const baseWorld = parentWorld.clone().multiply(base);
    const pivot = localCentre.clone().applyMatrix4(baseWorld);
    const effect = new THREE.Matrix4()
      .makeTranslation(motion.offset.x, motion.offset.y, motion.offset.z)
      .multiply(new THREE.Matrix4().makeTranslation(pivot.x, pivot.y, pivot.z))
      .multiply(new THREE.Matrix4().makeRotationFromQuaternion(motion.rotation))
      .multiply(new THREE.Matrix4().makeTranslation(-pivot.x, -pivot.y, -pivot.z));
    mesh.matrix.copy(parentWorld.invert().multiply(effect).multiply(baseWorld));
  }

  /** Drop only the lightweight decoration attached to the existing placement meshes. The amber edge
   *  geometry comes from PropAssets and stays cached; only selected-facing arrow buffers are owned here. */
  function clearSelectionVisuals() {
    for (const root of placedPropMeshes) {
      if (!root) continue;
      for (const child of [...root.children]) {
        if (child.userData.propSelectionDecoration) root.remove(child);
      }
    }
    for (const g of normalArrowGeos) g.dispose();
    normalArrowGeos = [];
    normalArrowObjs = [];
    soundRangeGroup.clear();
    collisionOverlay.clear();
    unityCollisionOverlay.clear();
  }

  /** Draw the selected authored placement's configured contact shape using the same resources as Test mode.
   *  A group whose members carry behaviour of their own (docs/069) draws each member's shape by its own profile,
   *  exactly as Test collides with it. */
  function rebuildSelectedCollisionOverlay() {
    collisionOverlay.clear();
    unityCollisionOverlay.clear();
    if (selectedProp === null) return;
    const placed = lastPlacedProps[selectedProp],
      root = placedPropMeshes[selectedProp];
    if (!placed || !root) return;
    const effects = lastPlacedArgs?.effects;
    stage.worldRoot.updateWorldMatrix(true, false);
    root.updateWorldMatrix(true, true);
    const parentInverse = stage.worldRoot.matrixWorld.clone().invert();
    const relativeMatrix = (world: THREE.Matrix4) => parentInverse.clone().multiply(world);
    const members = new Set<number>();
    if (placed.memberBehaviour)
      root.traverse(object => {
        if (typeof object.userData.propMember === 'number') members.add(object.userData.propMember);
      });
    // Both overlays were cleared above, so every unit adds to them.
    drawUnit(placed, undefined);
    for (const model of members) drawUnit(groupMemberProp(placed, model), model);

    /** The unit's render meshes, outlines and the empty-model stand-in excluded. */
    function unitMeshes(member: number | undefined): THREE.Mesh[] {
      const meshes: THREE.Mesh[] = [];
      root!.traverse(object => {
        if (
          !(object instanceof THREE.Mesh) ||
          !(object.geometry instanceof THREE.BufferGeometry) ||
          (object as THREE.Mesh & { isLineSegments2?: boolean }).isLineSegments2 ||
          object.userData.propPlaceholder ||
          memberOf(object, root!) !== member
        )
          return;
        object.updateWorldMatrix(true, false);
        meshes.push(object);
      });
      return meshes;
    }

    function drawUnit(prop: PlacedProp, member: number | undefined) {
      const collisionEffect = authoredPropHasEffectCircumstance(effects, prop.id, 'collision');
      const hitSound = typeof prop.collisionSound === 'number' || !!prop.collisionSoundFile;
      const profile = placedPropCollisionProfile(prop, collisionEffect, hitSound);
      const active = profile.playerCollision;
      if (profile.mode === NATIVE_COLLISION_MODE.none) return;
      const meshes = unitMeshes(member);
      if (!meshes.length) return;
      const append = true;

      if (profile.mode === NATIVE_COLLISION_MODE.triangleProxy) {
        collisionOverlay.showMeshes(
          triangleColliderPieces(meshes, prop.model, profile.instanceSource).map(({ mesh, geometry }) => ({
            geometry,
            matrix: relativeMatrix(mesh.matrixWorld),
          })),
          active,
          append,
        );
        return;
      }
      if (profile.mode === NATIVE_COLLISION_MODE.boundingBox) {
        // Mode 2 tests each model object's bounds in its local frame [Trailmap: 130-mode2-oriented].
        for (const mesh of meshes) {
          if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
          const local = mesh.geometry.boundingBox;
          if (!local || local.isEmpty()) continue;
          collisionOverlay.showPrimitives(
            {
              boxes: [
                {
                  center: local.getCenter(new THREE.Vector3()).toArray() as V3,
                  size: local.getSize(new THREE.Vector3()).toArray() as V3,
                },
              ],
              capsules: [],
            },
            relativeMatrix(mesh.matrixWorld),
            active,
            append,
          );
        }
        return;
      }
      if (profile.mode === NATIVE_COLLISION_MODE.physicsBodySpheres && profile.physicsSource) {
        const spheres = assets.physicsBody(profile.physicsSource.level, profile.physicsSource.body);
        if (spheres?.length)
          collisionOverlay.showSpheres(spheres, relativeMatrix(meshes[0].matrixWorld), active, append);
        if (active) {
          // Unity represents this mode-3 placement with the baked visual bounds as an explicit proxy. Match its
          // 20 cm minimum thickness in the editor overlay.
          const box = new THREE.Box3();
          for (const mesh of meshes) {
            if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
            if (mesh.geometry.boundingBox)
              box.union(mesh.geometry.boundingBox.clone().applyMatrix4(relativeMatrix(mesh.matrixWorld)));
          }
          if (!box.isEmpty()) {
            const center = box.getCenter(new THREE.Vector3()),
              size = box.getSize(new THREE.Vector3());
            size.set(Math.max(size.x, 0.2), Math.max(size.y, 0.2), Math.max(size.z, 0.2));
            unityCollisionOverlay.showBox(new THREE.Box3().setFromCenterAndSize(center, size), true, append);
          }
        }
      }
    }
  }

  function setCollisionOverlayVisible(on: boolean) {
    collisionOverlayWanted = on;
    collisionOverlay.setVisible(propsVisible && on);
    unityCollisionOverlay.setVisible(propsVisible && on);
    if (on && !collisionOverlay.group.children.length && !unityCollisionOverlay.group.children.length)
      rebuildSelectedCollisionOverlay();
  }

  /** Add the amber outline (and, for the single selection, facing arrows) beneath an already-built
   *  placement. Keeping this as a decoration child means it follows live gizmo movement without forcing the
   *  prop's textured submeshes or the rest of the mountain to be recreated. */
  function decorateSelection(index: number, single: boolean) {
    const pp = lastPlacedProps[index],
      root = placedPropMeshes[index];
    if (!pp || !root) return;
    const decoration = new THREE.Group();
    decoration.userData.propSelectionDecoration = true;
    if (isEffectTriggerProp(pp)) {
      const size = clampEffectTriggerSize(pp.effectTrigger.size);
      const line = new LineSegments2(effectTriggerEdgeGeo, assets.propOutlineMat);
      line.scale.set(size[0], size[1], size[2]);
      line.raycast = () => {
        /* clicks resolve on the trigger box, never its outline */
      };
      decoration.add(line);
    }
    for (const m of isEffectTriggerProp(pp)
      ? []
      : assets.membersOf(pp.level, pp.model, pp.name, pp.group, pp.groupDefinition)) {
      const subs = assets.propGeom.get(`${m.level ?? pp.level}:${m.model}`);
      if (!subs) continue;
      const child = new THREE.Group();
      child.matrixAutoUpdate = false;
      child.matrix.copy(assets.memberLocalMatrix(m));
      const geoms = subs.map(s => s.geometry);
      const featureEdges = assets.propEdges(m.level ?? pp.level, m.model, geoms);
      const triangleWires = assets.propWireEdges(m.level ?? pp.level, m.model, geoms);
      for (let i = 0; i < Math.max(featureEdges.length, triangleWires.length); i++) {
        for (const [geometry, topology] of [
          [featureEdges[i], 'feature'],
          [triangleWires[i], 'wire'],
        ] as const) {
          if (!geometry) continue;
          const line = new LineSegments2(geometry, assets.propOutlineMat);
          line.userData.propSelectionTopology = topology;
          line.visible = topology === (shade === 'none' ? 'wire' : 'feature');
          line.raycast = () => {
            /* clicks resolve on the prop meshes, never their outline */
          };
          child.add(line);
        }
      }
      if (single) {
        const pts = facingArrowSegments(
          subs.map(s => s.geometry),
          assets.propLocalBox(m.level ?? pp.level, m.model),
        );
        if (pts.length) {
          const g = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
          normalArrowGeos.push(g);
          const arrows = new THREE.LineSegments(g, normalArrowMat);
          arrows.renderOrder = 3;
          arrows.visible = normalArrowsOn;
          arrows.raycast = () => {
            /* never a pick target */
          };
          normalArrowObjs.push(arrows);
          child.add(arrows);
        }
      }
      if (child.children.length) decoration.add(child);
    }
    for (const placeholder of root.children.filter(child => child.userData.propPlaceholder)) {
      // a surfaceless model has no mesh edges to outline — the amber selection edge rides its stand-in box
      const line = new LineSegments2(placeholderEdgeGeo, assets.propOutlineMat);
      line.position.copy(placeholder.position);
      line.quaternion.copy(placeholder.quaternion);
      line.raycast = () => {
        /* clicks resolve on the box mesh, never its outline */
      };
      decoration.add(line);
    }
    if (decoration.children.length) root.add(decoration);
  }

  /** Change only prop-selection state and decoration. Selection is editor state, not a document mutation, so
   *  it must not enter renderDoc (which rebuilds terrain, every prop, lighting, persistence, and undo state). */
  function setSelection(
    selIdx: number | null,
    multiSel: number[] = [],
    selectedLights: readonly AuthoredLight[] = lights.selectedSetLights ?? [],
  ) {
    clearSelectionVisuals();
    selectedProp = selIdx !== null && selIdx >= 0 && selIdx < lastPlacedProps.length ? selIdx : null;
    multiSelProps = [...new Set(multiSel.filter(i => i >= 0 && i < lastPlacedProps.length && i !== selectedProp))];
    lights.setPropSelection?.(lastPlacedProps, [...(selectedProp === null ? [] : [selectedProp]), ...multiSelProps]);
    for (const i of multiSelProps) decorateSelection(i, false);
    // A selected prop line's members wear the selection outline too — the line is what the click selected —
    // but carry no gizmo of their own: the line moves them by its nodes (docs/070).
    if (highlightedLine !== null) {
      lastPlacedProps.forEach((pp, i) => {
        if (pp.line === highlightedLine && i !== selectedProp && !multiSelProps.includes(i))
          decorateSelection(i, false);
      });
    }
    if (selectedProp !== null) {
      decorateSelection(selectedProp, true);
      showAuthoredSoundRange(lastPlacedProps[selectedProp]);
      rebuildSelectedCollisionOverlay();
    }
    if (multiSelProps.length || selectedLights.length > 0) {
      // Don't yank the handle mid-drag — the gizmo owns its position until the document render catches up.
      // A mixed Edit marquee owns a different shared centroid even between render frames; keep its prop
      // outlines current without letting the ordinary Props-family anchor replace it.
      if (stage.gizmoKind !== 'editmixed' && !(stage.gizmoKind === 'props' && stage.gizmo.dragging)) {
        placeMultiHandle(selectedLights);
        propMoveHandle.visible = true;
        if (stage.gizmoKind !== 'props') stage.attachGizmo(propMoveHandle, 'props', -1);
        else stage.reframeGizmo(); // the handle moved under a seated gizmo: a Surface frame re-reads its slope
      }
    } else if (selectedProp !== null && placedPropMeshes[selectedProp]) {
      if (stage.gizmoKind !== 'editmixed' && !(stage.gizmoKind === 'prop' && stage.gizmo.dragging)) {
        placePropHandle(selectedProp);
        propMoveHandle.visible = true;
        if (stage.gizmoKind !== 'prop') stage.attachGizmo(propMoveHandle, 'prop', selectedProp);
        else stage.reframeGizmo();
      }
    } else {
      propMoveHandle.visible = false;
      if (stage.gizmoKind === 'prop' || stage.gizmoKind === 'props') stage.detachGizmo();
    }
  }

  /**
   * Re-read every placed prop's ground light and re-pick its material — the cheap path, so that dragging a
   * sun slider (which re-lights the terrain every frame) keeps props in step without rebuilding the scene.
   * Swapping to an already-cached bucket material is a pointer assignment; the rebuild it replaces would
   * re-walk every member model's submeshes.
   */
  function relightGround() {
    const placed = lastPlacedArgs?.props;
    if (!placed) return;
    for (const g of placedPropMeshes) {
      if (!g) continue;
      const pp = placed[g.userData.propIndex as number];
      if (!pp) continue;
      const gl = groundLightAt?.(pp.pos) ?? null;
      g.traverse(o => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh) return;
        if (mesh.userData.propFullBright) return; // emits; there is no key on it to re-scale
        const base = mesh.userData.propGroundBase as THREE.MeshLambertMaterial | null | undefined;
        if (base) mesh.material = gl !== null ? assets.propTex.groundLit(base, gl) : base;
        // A locally lit prop keeps its private variant. 1 is the studio rig's unattenuated key.
        else assets.propTex.setKeyScale(mesh.material as THREE.Material, gl ?? 1);
      });
    }
  }

  /** Rebuild the placed-prop meshes from the doc, and keep the selected prop's gizmo + glow in sync. A prop
   *  whose model geometry isn't cached yet is skipped (the host re-renders once registerPropModels lands).
   *  A GROUP placement builds every member model under the one pose (docs/015). */
  function setPlacedProps(
    props: PlacedProp[],
    selIdx: number | null,
    multiSel: number[] = [],
    effects?: EffectsDocument | null,
    hiddenIndices?: ReadonlySet<number>,
  ) {
    clearSelectionVisuals();
    lastPlacedProps = props;
    lastPlacedArgs = { props, selIdx, multiSel, effects, hiddenIndices };
    loadSignature = propLoadSignature(props);
    disposePropShade(placedPropGroup);
    for (const m of placedPropMeshes) if (m) placedPropGroup.remove(m);
    placedPropMeshes = [];
    drawCull.clear();
    placedPropDrawCount = 0;
    effectTriggerMeshes = [];
    runtimeProps.clear();
    runtimePropVisibility.clear();
    const attached = new Set(
      effects &&
        effectAttachments(effects)
          .filter(attachment => attachment.enabled)
          .map(attachment => attachment.target.id),
    );
    const potentialControls = new Set(attached);
    for (const instance of effects?.instances ?? []) {
      const extension = instance.extensions?.slopesmith;
      if (
        extension &&
        typeof extension === 'object' &&
        !Array.isArray(extension) &&
        typeof extension.placement === 'string'
      )
        potentialControls.add(extension.placement);
    }
    controlledProps = new Map(
      [...potentialControls].flatMap(id => {
        const control = authoredPropMaterialControl(effects, id);
        return control ? [[id, control] as const] : [];
      }),
    );
    controlledPropMaterials.clear();
    effectPropMaterials.clear();
    for (const m of localLightMats) m.dispose();
    localLightMats = [];
    const signTargets = new Map<number, V3>();
    const rig = lights.authoredLightsVisible ? lights.authoredRigData : null;
    if (rig) {
      for (const L of lights.authoredLights) if (L.ofProp !== undefined && L.aimAt) signTargets.set(L.ofProp, L.aimAt);
    }
    for (let i = 0; i < props.length; i++) {
      const pp = props[i];
      if (hiddenIndices?.has(i)) continue; // e.g. the edited model's own placements, which the substrate shows
      const hasEffect = !!pp.id && attached.has(pp.id);
      const worldEffect = hasEffect ? authoredPropMaterialEffects(effects, pp.id) : null;
      const members = assets.membersOf(pp.level, pp.model, pp.name, pp.group, pp.groupDefinition);
      // a placement is a pose Group of per-member child Groups of textured submeshes; the selected prop
      // keeps its tiles and gains an amber edge outline over them (lines ride the gizmo drag / rebuilds)
      const group = new THREE.Group();
      group.matrixAutoUpdate = false;
      group.matrix.copy(placementPose(pp));
      // Flagged so `updateWorldMatrix` takes the pose before the next render: three only recomputes a hand-set
      // matrix's world when told to, and the selection below reads it at once — unflagged, the collision overlay
      // and the move handle of a just-rebuilt (just-moved) prop were built from an identity world at the origin.
      group.matrixWorldNeedsUpdate = true;
      group.userData.propIndex = i;
      group.visible = pp.visible !== false;
      const pieces: RuntimePropPiece[] = [];
      // The Surface view's contact colour for this placement, stamped once here so every submesh under it
      // follows (prop-shade.ts). Read straight off the authored profile: attachments only ever influenced
      // the LEGACY inference for documents saved before placements carried one, and re-deriving them per
      // frame here would cost an effects walk per prop to change nothing on a modern map.
      group.userData[PROP_SHADE_TINT] = propContactTint(
        collisionProfileContactState(placedPropCollisionProfile(pp)),
        pp.surface,
      );
      // Sample signs where their light aims. Other models and assemblies sample their leader's bounds.
      const leader = members[0];
      const box = rig && leader ? assets.propLocalBox(leader.level ?? pp.level, leader.model) : null;
      const lightPoint = signTargets.get(i) ?? (box ? propLocalLightPoint(pp, box, leader) : pp.pos);
      const localLight = rig ? propLocalLightMix(lightPoint, rig) : null;
      const hasLocalLight = !!localLight?.some(channel => channel > 0);
      const localVariants = hasLocalLight ? new Map<THREE.MeshLambertMaterial, THREE.MeshLambertMaterial>() : null;
      // The light on the ground this prop stands on — the same field the export reads its per-instance key
      // from (docs/032 · lighting), so a prop in a cliff's shade previews as it ships. Null when the sun
      // preview is off, which leaves every prop on the studio rig.
      //
      // Sampled at `pos`, the model's ORIGIN, rather than the standing point the export seats probes at.
      // The two agree wherever the ground is a single sheet, because the sampler takes the nearest terrain
      // vertex in 3D rather than casting down: a tree whose origin sits 15 m inside the mountain still
      // resolves to the surface vertex above it. They can only diverge where the quilt folds over itself.
      const groundLight = groundLightAt?.(pp.pos) ?? null;
      let tris = 0; // renderable triangles across the members — 0 with cached geometry = surfaceless model
      const tracksByClip = new Map<PropModelClip, AnimatedPropMesh[]>();
      if (isEffectTriggerProp(pp)) {
        const size = clampEffectTriggerSize(pp.effectTrigger.size);
        const box = new THREE.Mesh(effectTriggerGeo, effectTriggerMat);
        box.scale.set(size[0], size[1], size[2]);
        box.userData.propIndex = i;
        box.userData.effectTrigger = true;
        box.visible = effectPropsVisible || triggerPropsVisible;
        effectTriggerMeshes.push(box);
        group.userData.effectTrigger = true;
        group.add(box);
        tris = 12;
      }
      for (const m of isEffectTriggerProp(pp) ? [] : members) {
        const modelKey = `${m.level ?? pp.level}:${m.model}`;
        const subs = assets.propGeom.get(modelKey);
        if (!subs) {
          const box = new THREE.Mesh(
            placeholderGeo,
            propLoadState(m.level ?? pp.level, m.model) === 'missing' ? missingPropMat : placeholderMat,
          );
          box.position.fromArray(m.relPos);
          box.rotation.y = (m.relYaw * Math.PI) / 180;
          box.userData.propIndex = i;
          box.userData.propPlaceholder = true;
          if (pp.group) box.userData.propMember = m.model;
          group.add(box);
          continue;
        }
        const clip = assets.propClips.get(modelKey);
        const child = new THREE.Group();
        child.matrixAutoUpdate = false;
        child.matrix.copy(assets.memberLocalMatrix(m));
        child.matrixWorldNeedsUpdate = true;
        // A node scoped to one material means a material of the placement's own model, not of a group's others.
        const scoped = m.model === pp.model && (m.level ?? pp.level) === pp.level;
        // A group member with behaviour of its own (docs/069) shades and lights by it, not by the placement's.
        const own = pp.memberBehaviour?.[String(m.model)];
        const fullBright = (own ?? pp).fullBright === true;
        if (own) {
          child.userData.propMember = m.model;
          child.userData[PROP_SHADE_TINT] = propContactTint(
            collisionProfileContactState(placedPropCollisionProfile({ level: m.level ?? pp.level, ...own })),
            own.surface,
          );
        }
        for (const sub of subs) {
          tris += sub.geometry.index?.count ?? 0;
          const frames = worldEffect?.crowd ? sub.crowdFrames : sub.frames;
          const texture = frames[0] ?? sub.tex;
          const opts = {
            blend: sub.blend,
            priority: sub.prio,
            pixelAlpha: !!worldEffect?.crowd || sub.pixelAlpha,
            alphaMode: sub.alphaMode,
            sheet: sub.sheet,
          };
          let mat: THREE.Material;
          // Resolved per MATERIAL, not per placement: a graph node may name the material it drives, which
          // is how one submesh of a multi-material prop scrolls while the rest stay still. An unscoped node
          // still covers everything, so every retail graph behaves exactly as before.
          // The ambient law first; failing that, the law of a receiver a graph installs on contact. A
          // ride-over button has only the latter, and it still needs the frames its pulse selects between.
          const control = pp.id ? (controlledProps.get(pp.id) ?? null) : null;
          const subEffect =
            (hasEffect ? authoredPropMaterialEffects(effects, pp.id, scoped ? sub : undefined) : null) ??
            control?.effect ??
            null;
          // A controlled placement takes a material of its own, so a frame select paints the button that was
          // crossed rather than every prop that happens to share its texture — retail's per-node override.
          const base = assets.propTex.material(
            sub.level,
            texture,
            subEffect,
            frames,
            control ? pp.id : undefined,
            opts,
          );
          if (control && pp.id) {
            const owned = controlledPropMaterials.get(pp.id);
            if (owned) owned.add(base);
            else controlledPropMaterials.set(pp.id, new Set([base]));
          }
          if (subEffect && pp.id) {
            const animated = effectPropMaterials.get(pp.id);
            if (animated) animated.add(base);
            else effectPropMaterials.set(pp.id, new Set([base]));
          }
          // Self-lit surfaces emit their texture. All other surfaces use the same authored light blend,
          // including animated materials and the cutout cards of a crowd box.
          if (fullBright) mat = assets.propTex.fullBright(base);
          else if (localVariants && localLight) {
            let variant = localVariants.get(base);
            if (!variant) {
              variant = assets.propTex.variant(base);
              assets.propTex.setLocalLight(variant, localLight);
              if (groundLight !== null) assets.propTex.setKeyScale(variant, groundLight);
              localVariants.set(base, variant);
              localLightMats.push(variant);
            }
            mat = variant;
          } else mat = groundLight !== null ? assets.propTex.groundLit(base, groundLight) : base;
          const mesh = new THREE.Mesh(sub.geometry, mat);
          mesh.userData.authoredCollisionOwner = child.uuid;
          mesh.userData.nativeCollisionObject = sub.object ?? 0;
          if (sub === subs[0] && assets.propCollision.has(modelKey))
            mesh.userData.authoredCollision = assets.propCollision.get(modelKey);
          if (clip) {
            mesh.matrixAutoUpdate = false;
            const animated = tracksByClip.get(clip) ?? [];
            animated.push({ mesh, object: sub.object ?? null, pivot: sub.piecePivot });
            tracksByClip.set(clip, animated);
          }
          const piece = sub.piece ?? (clip ? sub.object : undefined);
          if (piece !== undefined) {
            mesh.matrixAutoUpdate = false;
            pieces.push({ mesh, piece, pivot: sub.piecePivot });
          }
          // The SHARED material this submesh would wear unlit, so a re-light can re-pick its ground-light
          // bucket without rebuilding the scene. A locally lit prop owns its variant
          // privately, and re-lighting it means setting its own key scale rather than swapping materials.
          mesh.userData.propGroundBase = hasLocalLight || fullBright ? null : base;
          mesh.userData.propFullBright = fullBright; // a re-light must leave a self-lit surface alone
          mesh.userData.propIndex = i; // a raycast hit resolves the placement straight off the mesh
          mesh.userData.propTex = texture ?? null; // this submesh's frame-zero texture file — the paint
          mesh.userData.propTexLevel = sub.level; // the paint sampler reads both straight off a raycast hit
          mesh.userData.propSurface = {
            tex: texture ?? null,
            blend: !!sub.blend,
            ...(sub.alphaMode ? { alphaMode: sub.alphaMode } : {}),
            prio: !!sub.prio,
            frames: frames.length,
            ...(frames.length ? { frameFiles: [...frames] } : {}),
            ...(subEffect?.textureFlip ? { flipbook: { ...subEffect.textureFlip } } : {}),
            // This describes the SUBMESH under the cursor, so it reports the submesh's own effect: on a
            // multi-material prop the plume scrolls and the bodywork does not, and clicking each should say so.
            scroll: !!subEffect?.uvScroll,
          }; // appearance identity for inspection
          child.add(mesh);
        }
        group.add(child);
      }
      if (!group.children.length) continue; // geometry not cached yet — the host re-renders once it lands
      if (!tris && !group.children.some(child => child.userData.propPlaceholder)) {
        // the model IS registered but has no surfaces — the stand-in box keeps the placement present:
        // visible, pickable (propIndex rides the mesh), flashable, and focusable like any other prop
        const box = new THREE.Mesh(placeholderGeo, placeholderMat);
        box.userData.propIndex = i;
        box.userData.propPlaceholder = true;
        group.userData.propPlaceholder = true;
        group.add(box);
      }
      placedPropGroup.add(group);
      if (!tracksByClip.size && !pieces.length) drawCull.add(group);
      placedPropMeshes[i] = group;
      if (pp.id) {
        const effect = hasEffect ? propAnimObjectEffect(effects, pp.id) : null;
        const tracks: AnimatedPropTrack[] = [...tracksByClip].map(([clip, meshes]) => ({
          clip,
          meshes,
          preview: null,
          runtime: null,
          scrub: null,
          ambient: effect
            ? {
                effect,
                playback: isAnimComboEffect(effect)
                  ? createAnimComboPlayback(effect, clip.clipFrames, i + 1)
                  : createAnimObjectPlayback(effect, clip.clipFrames, i + 1),
              }
            : null,
        }));
        runtimeProps.set(pp.id, { group, base: group.matrix.clone(), tracks, pieces, poseVersion: 0 });
      }
    }
    placedPropGroup.traverse(object => {
      if ((object as THREE.Mesh).isMesh) placedPropDrawCount++;
    });
    if (shade !== 'textured') applyPropShade(placedPropGroup, shade); // fresh meshes arrive textured
    rebuildEffectPropOutlines(props);
    setSelection(selIdx, multiSel);
    refreshLightingOccluders(props);
  }

  /** The authored region, drawn from the authored numbers directly: `authoredAmbientEmitter` reads in editor
   *  metres, which is the space `prop.pos` is already in, so this needs no unit conversion (`unitScale` 1) and
   *  an ellipsoid's half-extents cannot land on the wrong axes on the way to the screen. */
  function showAuthoredSoundRange(prop: PlacedProp | undefined) {
    if (!prop || (!(typeof prop.ambientSound === 'number' && prop.ambientSound >= 0) && !prop.ambientSoundFile)) return;
    const emitter = authoredAmbientEmitter({
      event: authoredAmbientEvent(prop.ambientSound, prop.ambientSoundFile, hitGatedClaims),
      radius: prop.ambientRadius ?? AUTHORED_AMBIENT_DEFAULT_M,
      falloff: prop.ambientFalloff,
      halfExtents: prop.ambientHalfExtents,
      offset: prop.ambientOffset,
    });
    const range = soundRangeObject(emitter, prop.pos, 1, soundRangeMat);
    if (range) soundRangeGroup.add(range);
  }

  /** Seat the scene-root gizmo handle at the multi-selection's centroid (data positions, Z negated onto the
   *  flip) and reset the delta baseline the next gizmo drag measures from. */
  function placeMultiHandle(selectedLights: readonly AuthoredLight[]) {
    const sel = [
      ...multiSelProps.flatMap(index => (lastPlacedProps[index] ? [lastPlacedProps[index].pos] : [])),
      ...selectedLights.map(light => light.pos),
    ];
    if (!sel.length) return;
    let x = 0,
      y = 0,
      z = 0;
    for (const p of sel) {
      x += p[0];
      y += p[1];
      z += p[2];
    }
    x /= sel.length;
    y /= sel.length;
    z /= sel.length;
    propMoveHandle.position.set(x, y, -z);
    multiHandleLast.set(x, y, z);
  }

  /** Seat the scene-root gizmo handle on placed prop `i`'s origin (its data pos, Z negated onto the flip). */
  function placePropHandle(i: number) {
    const m = placedPropMeshes[i];
    if (!m) return;
    m.updateWorldMatrix(true, false);
    propMoveHandle.position.setFromMatrixPosition(m.matrixWorld); // world origin = (pos.x, pos.y, -pos.z)
  }

  /** Seat the translate gizmo on placed prop `i` and tell the host (which outlines it). The shell has
   *  cleared the other scene-object selections. */
  function seatProp(i: number) {
    setSelection(i, [], []);
    stage.cb.onSelectProp?.(i);
  }

  /** Outline every member of prop line `id` as selected, or none with null (docs/070). */
  function setLineHighlight(id: string | null) {
    if (id === highlightedLine) return; // setPlacedProps re-applies it on every rebuild
    highlightedLine = id;
    setSelection(selectedProp, multiSelProps);
  }

  /** Drop any placed-prop selection (single or multi): hide the handle and release the gizmo if it was on it. */
  function clearSelection() {
    if (selectedProp === null && !multiSelProps.length && stage.gizmoKind !== 'prop' && stage.gizmoKind !== 'props')
      return;
    setSelection(null, [], []);
  }

  /** Identify flash: box placed prop `index` in white for a moment, so a click in the multi-selection list
   *  points out which placement in 3D it is. A new flash replaces the previous one. */
  function flashProp(index: number) {
    clearFlash();
    const m = placedPropMeshes[index];
    if (!m) return; // geometry not cached yet — nothing to box
    const box = new THREE.Box3().setFromObject(m); // world space, so the helper sits at scene root
    if (box.isEmpty()) return;
    flashBox = new THREE.Box3Helper(box, new THREE.Color(0xffffff));
    (flashBox.material as THREE.LineBasicMaterial).depthTest = false; // always readable, even into the slope
    flashBox.renderOrder = 15;
    stage.scene.add(flashBox);
    flashTimer = window.setTimeout(() => clearFlash(), 900);
  }

  function clearFlash() {
    clearTimeout(flashTimer);
    if (!flashBox) return;
    stage.scene.remove(flashBox);
    flashBox.geometry.dispose();
    (flashBox.material as THREE.Material).dispose();
    flashBox = null;
  }

  /** Rebuild the display-only effect outlines without touching the prop meshes used by normal picking. */
  function rebuildEffectPropOutlines(props: PlacedProp[]) {
    effectPropOutlineGroup.clear();
    effectRuntimeOutlines.clear();
    for (const pp of props) {
      if (!pp.id || !effectPropIds.has(pp.id)) continue;
      const group = new THREE.Group();
      group.matrixAutoUpdate = false;
      group.matrix.copy(placementPose(pp));
      const selected = selectedEffectPropIds.has(pp.id);
      let tris = 0; // renderable triangles across the members — 0 with cached geometry = surfaceless model
      if (isEffectTriggerProp(pp)) {
        const size = clampEffectTriggerSize(pp.effectTrigger.size);
        const line = new LineSegments2(
          effectTriggerEdgeGeo,
          selected ? assets.propOutlineMat : assets.effectOutlineMat,
        );
        line.scale.set(size[0], size[1], size[2]);
        line.renderOrder = selected ? 100 : EFFECT_PROP_OVERLAY_RENDER_ORDER;
        line.raycast = () => {
          /* display-only sibling; never a prop pick target */
        };
        group.add(line);
        tris = 12;
      }
      for (const m of isEffectTriggerProp(pp)
        ? []
        : assets.membersOf(pp.level, pp.model, pp.name, pp.group, pp.groupDefinition)) {
        const subs = assets.propGeom.get(`${m.level ?? pp.level}:${m.model}`);
        if (!subs) continue;
        const child = new THREE.Group();
        child.matrixAutoUpdate = false;
        child.matrix.copy(assets.memberLocalMatrix(m));
        for (const sub of subs) tris += sub.geometry.index?.count ?? 0;
        for (const eg of assets.propEdges(
          m.level ?? pp.level,
          m.model,
          subs.map(s => s.geometry),
        )) {
          const line = new LineSegments2(eg, selected ? assets.propOutlineMat : assets.effectOutlineMat);
          line.renderOrder = selected ? 100 : EFFECT_PROP_OVERLAY_RENDER_ORDER;
          line.raycast = () => {
            /* display-only sibling; never a prop pick target */
          };
          child.add(line);
        }
        if (child.children.length) group.add(child);
      }
      if (group.children.length && !tris) {
        // a surfaceless placement has no mesh edges — the effect marker rides its stand-in box instead
        const line = new LineSegments2(placeholderEdgeGeo, selected ? assets.propOutlineMat : assets.effectOutlineMat);
        line.renderOrder = selected ? 100 : EFFECT_PROP_OVERLAY_RENDER_ORDER;
        line.raycast = () => {
          /* display-only sibling; never a prop pick target */
        };
        group.add(line);
      }
      if (group.children.length) {
        effectPropOutlineGroup.add(group);
        effectRuntimeOutlines.set(pp.id, { group, base: group.matrix.clone() });
      }
    }
    effectPropOutlineGroup.visible = effectPropsVisible && effectPropOutlineGroup.children.length > 0;
  }

  /** Show every authored prop carrying an effect attachment as a thin purple map outline. */
  function showEffectProps(on: boolean, propIds: Iterable<string>, selectedPropIds: Iterable<string> = []) {
    const next = new Set(propIds);
    const selected = new Set(selectedPropIds);
    if (
      effectPropsVisible === on &&
      next.size === effectPropIds.size &&
      [...next].every(id => effectPropIds.has(id)) &&
      selected.size === selectedEffectPropIds.size &&
      [...selected].every(id => selectedEffectPropIds.has(id))
    )
      return;
    effectPropsVisible = on;
    for (const mesh of effectTriggerMeshes) mesh.visible = on || triggerPropsVisible;
    effectPropIds = next;
    selectedEffectPropIds = selected;
    rebuildEffectPropOutlines(lastPlacedProps);
  }

  /** Play effects mutate only the rendered instance; authored document transforms remain untouched. */
  function setRuntimePropVisible(propId: string, visible: boolean | null) {
    const target = runtimeProps.get(propId);
    if (!target) return;
    if (visible === null) runtimePropVisibility.delete(propId);
    else runtimePropVisibility.set(propId, visible);
    target.group.visible = visible ?? lastPlacedProps[target.group.userData.propIndex]?.visible !== false;
  }

  function setRuntimePropWorldMatrix(propId: string, matrix: THREE.Matrix4 | null) {
    const target = runtimeProps.get(propId);
    if (!target) return;
    if (matrix) {
      stage.worldRoot.updateWorldMatrix(true, false);
      target.group.matrix.copy(stage.worldRoot.matrixWorld.clone().invert().multiply(matrix));
    } else target.group.matrix.copy(target.base);
    target.poseVersion++;
    target.group.matrixWorldNeedsUpdate = true;
    const outline = effectRuntimeOutlines.get(propId);
    if (outline) {
      outline.group.matrix.copy(matrix ? target.group.matrix : outline.base);
      outline.group.matrixWorldNeedsUpdate = true;
    }
  }

  /** Native model-object ids represented by this authored placement. Imported breakables deliberately carry
   * a one-frame hierarchy so each shard survives canonical export as a separate object and is addressable here. */
  function runtimePropPieceIds(propId: string): readonly number[] {
    const target = runtimeProps.get(propId);
    if (!target) return [];
    return [...new Set(target.pieces.map(entry => entry.piece))].sort((a, b) => a - b);
  }

  /** Render-only shard poses for Test/Preview. Passing null restores the last underlying model-animation pose;
   * none of this mutates the placement, imported model, or exported effect graph. */
  function setRuntimePropPieceMotions(propId: string, motions: readonly EffectPieceMotion[] | null) {
    const target = runtimeProps.get(propId);
    if (!target) return;
    const byPiece = motions ? new Map(motions.map(motion => [motion.piece, motion])) : null;
    for (const { mesh, piece, pivot } of target.pieces) {
      const motion = byPiece?.get(piece);
      if (motion) {
        if (!runtimePieceMotions.has(mesh)) runtimePieceBases.set(mesh, mesh.matrix.clone());
        runtimePieceMotions.set(mesh, motion);
        applyRuntimePieceMotion(mesh, runtimePieceBases.get(mesh) ?? new THREE.Matrix4(), motion, pivot);
      } else if (runtimePieceMotions.has(mesh)) {
        mesh.matrix.copy(runtimePieceBases.get(mesh) ?? new THREE.Matrix4());
        runtimePieceMotions.delete(mesh);
        runtimePieceBases.delete(mesh);
      }
      mesh.matrixWorldNeedsUpdate = true;
    }
    if (target.pieces.length) target.poseVersion++;
  }

  function resetRuntimeProps() {
    for (const id of stoppedPropEffects) setPropEffectsStopped(id, false);
    for (const [propId, target] of runtimeProps) {
      const { group, base } = target;
      setRuntimePropPieceMotions(propId, null);
      group.visible = lastPlacedProps[group.userData.propIndex]?.visible !== false;
      group.matrix.copy(base);
      group.matrixWorldNeedsUpdate = true;
      target.poseVersion++;
    }
    for (const { group, base } of effectRuntimeOutlines.values()) {
      group.matrix.copy(base);
      group.matrixWorldNeedsUpdate = true;
    }
    for (const [propId, materials] of controlledPropMaterials) {
      const receiver = controlledProps.get(propId)?.receiver;
      if (receiver) for (const material of materials) assets.propTex.resetMaterialControl(material, receiver);
    }
    runtimePropVisibility.clear();
  }

  /** Reset one interaction-owned receiver without disturbing another prop whose timer is still live. */
  function resetRuntimePropEffects(propId: string): boolean {
    setPropEffectsStopped(propId, false);
    const target = runtimeProps.get(propId);
    if (!target) return false;
    let handled = false;
    const control = controlledProps.get(propId);
    if (control)
      for (const material of controlledPropMaterials.get(propId) ?? []) {
        assets.propTex.resetMaterialControl(material, control.receiver);
        handled = true;
      }
    for (const [index, track] of target.tracks.entries()) {
      if (track.preview) {
        track.preview = null;
        handled = true;
      }
      if (track.runtime && isBudgeted(track.runtime.playback)) {
        track.runtime = null;
        handled = true;
      }
      if (track.ambient && isAnimComboEffect(track.ambient.effect)) {
        track.ambient.playback = createAnimComboPlayback(track.ambient.effect, track.clip.clipFrames, index + 1);
        handled = true;
      }
      applyAnimationTrack(
        track,
        track.scrub ??
          track.runtime?.playback.frame ??
          (worldEffectsEnabled && track.ambient ? track.ambient.playback.frame : null),
      );
    }
    return handled;
  }

  /** Deliver a bound property-node control message to one placed prop. The receiver its graph installed —
   *  not the command number — decides what the message means. */
  function controlRuntimePropProperty(propId: string, command: number, value: number): boolean {
    if (command === 2) {
      let granted = false;
      for (const { runtime } of runtimeProps.get(propId)?.tracks ?? []) {
        if (!runtime || !isBudgeted(runtime.playback)) continue;
        grantAnimDeltaPlayback(runtime.playback, value);
        granted = true;
      }
      if (granted) return true;
    }
    if (command === 3 && triggerPropCombo(propId)) return true;
    const control = controlledProps.get(propId);
    if (!control) return false;
    let handled = false;
    for (const material of controlledPropMaterials.get(propId) ?? [])
      handled = assets.propTex.controlMaterial(material, control.receiver, command, value) || handled;
    return handled;
  }

  /** Native control command 3: snapshot the pose and start the triggered window. Every track of the placement
   *  fires together — they are one prop's submeshes sharing one receiver, not independent players. */
  function triggerPropCombo(propId: string): boolean {
    const target = runtimeProps.get(propId);
    if (!target) return false;
    let handled = false;
    for (const track of target.tracks) {
      if (!track.ambient || !isAnimComboEffect(track.ambient.effect)) continue;
      handled = triggerAnimComboPlayback(track.ambient.playback as AnimComboPlayback) || handled;
    }
    return handled;
  }

  function propHasBudgetedAnimation(propId: string): boolean {
    return !!runtimeProps.get(propId)?.tracks.some(({ runtime }) => runtime && isBudgeted(runtime.playback));
  }

  function propHasTriggerableCombo(propId: string): boolean {
    return !!runtimeProps.get(propId)?.tracks.some(track => isAnimComboEffect(track.ambient?.effect));
  }

  /** Does this placement's installed material property expire on its own? Only a finite-Length TextureFlip
   *  does, and the graph runner uses it to decide what Preview may run outside Test. */
  function propHasPulseProperty(propId: string): boolean {
    const control = controlledProps.get(propId);
    return control?.receiver === 'texture-flip' && isTextureFlipPulse(control.effect.textureFlip);
  }

  /** Run one placed prop's installed material law — its UV scroll or free-running flipbook — independently of
   *  the global Effects visibility toggle, the material half of the same Preview the model clip gets. */
  function previewMaterialEffect(propId: string): boolean {
    let started = false;
    for (const material of effectPropMaterials.get(propId) ?? [])
      started = assets.propTex.previewMaterialEffect(material) || started;
    return started;
  }

  /** Run one placed prop's embedded model clip independently of the global Effects visibility toggle. */
  function previewAnimObject(propId: string, effect: AnimObjectEffect, autoReturnDelay: number | null = null): boolean {
    const target = runtimeProps.get(propId);
    if (!target?.tracks.length) return false;
    // A play-once clip on an Effect-end-latched slot keeps its finished node in the game, so its final frame
    // holds until the player is explicitly cleared [Trailmap: 150-logic §slot-columns].
    const holdAtEnd =
      authoredPropHoldsAtEnd(lastPlacedArgs?.effects, propId) && effect.loopMode !== 1 && effect.loopMode !== 2;
    let seed = 0x811c9dc5;
    for (let i = 0; i < propId.length; i++) seed = Math.imul(seed ^ propId.charCodeAt(i), 0x01000193);
    for (const [index, track] of target.tracks.entries()) {
      if (autoReturnDelay !== null && track.preview && retriggerTriggeredAnimObjectPlayback(track.preview)) continue;
      track.preview = createTriggeredAnimObjectPlayback(
        effect,
        track.clip.clipFrames,
        (seed + index) >>> 0,
        holdAtEnd,
        autoReturnDelay,
      );
    }
    return true;
  }

  function clearAnimObjectPreviews(): boolean {
    let had = false;
    for (const target of runtimeProps.values())
      for (const track of target.tracks) {
        if (!track.preview) continue;
        track.preview = null;
        had = true;
        applyAnimationTrack(
          track,
          track.scrub ??
            track.runtime?.playback.frame ??
            (worldEffectsEnabled && track.ambient ? track.ambient.playback.frame : null),
        );
      }
    return had;
  }

  function setWorldEffectsEnabled(on: boolean) {
    if (worldEffectsEnabled === on) return;
    worldEffectsEnabled = on;
    for (const target of runtimeProps.values())
      for (const track of target.tracks) {
        if (track.preview || track.runtime || track.scrub !== null) continue;
        applyAnimationTrack(track, on && track.ambient ? track.ambient.playback.frame : null);
      }
  }

  function startRuntimeAnimObject(propId: string, effect: AnimObjectEffect, budgeted = false): boolean {
    const target = runtimeProps.get(propId);
    if (!target?.tracks.length) return false;
    for (const [index, track] of target.tracks.entries())
      track.runtime = {
        effect,
        playback: budgeted
          ? createAnimDeltaPlayback(effect, track.clip.clipFrames, index + 1)
          : createAnimObjectPlayback(effect, track.clip.clipFrames, index + 1),
      };
    return true;
  }

  function clearRuntimeAnimObjects(): boolean {
    let had = false;
    for (const target of runtimeProps.values())
      for (const track of target.tracks) {
        if (!track.runtime) continue;
        track.runtime = null;
        had = true;
        if (!track.preview)
          applyAnimationTrack(
            track,
            track.scrub ?? (worldEffectsEnabled && track.ambient ? track.ambient.playback.frame : null),
          );
      }
    return had;
  }

  function stepWorldEffects(dt: number) {
    if (dt <= 0) return;
    for (const [propId, target] of runtimeProps)
      for (const track of target.tracks) {
        if (stoppedPropEffects.has(propId)) continue;
        let frame: number | null;
        if (track.scrub !== null) continue; // a held pose is the author's; no player may advance it
        if (track.preview) {
          const sample = stepTriggeredAnimObjectPlayback(track.preview, dt);
          frame = sample.frame;
          if (sample.done) {
            track.preview = null;
            frame =
              track.runtime?.playback.frame ??
              (worldEffectsEnabled && track.ambient ? track.ambient.playback.frame : null);
          }
        } else if (track.runtime) {
          const { playback, effect } = track.runtime;
          frame = isBudgeted(playback)
            ? stepAnimDeltaPlayback(playback, effect, dt)
            : stepAnimObjectPlayback(playback, effect, dt);
        } else if (track.ambient && isAnimComboEffect(track.ambient.effect)) {
          // A triggered combo runs whether or not the ambient Effects toggle is on: it is a one-shot the graph
          // asked for, not free-running motion. Its IDLE half still answers to the toggle.
          const playback = track.ambient.playback as AnimComboPlayback;
          if (!worldEffectsEnabled && !playback.active && !playback.latched) continue;
          const sample: AnimComboSample = stepAnimComboPlayback(playback, track.ambient.effect, dt);
          applyAnimationTrack(track, sample.frame, sample.basis);
          continue;
        } else if (worldEffectsEnabled && track.ambient)
          frame = stepAnimObjectPlayback(track.ambient.playback, track.ambient.effect, dt);
        else continue;
        applyAnimationTrack(track, frame);
      }
  }

  function propAnimObjectClip(propId: string): PropModelClip | null {
    return runtimeProps.get(propId)?.tracks[0]?.clip ?? null;
  }

  function setPropEffectsStopped(propId: string, stopped: boolean): void {
    if (stopped) stoppedPropEffects.add(propId);
    else stoppedPropEffects.delete(propId);
    for (const material of controlledPropMaterials.get(propId) ?? [])
      assets.propTex.setMaterialEffectStopped(material, stopped);
  }

  /**
   * Hold one placement's clip at an explicit frame for the Effects inspector's timeline, or release it
   * (`null`) back to whatever player owns the track — the graph preview, a Test run, or the always-on
   * ambient one. Returns false for a placement with no clip, which is what tells the inspector there is
   * no timeline to show.
   */
  function setPropAnimObjectScrubFrame(propId: string, frame: number | null): boolean {
    const target = runtimeProps.get(propId);
    if (!target?.tracks.length) return false;
    for (const track of target.tracks) {
      track.scrub = frame === null ? null : Math.min(track.clip.clipFrames, Math.max(0, frame));
      applyAnimationTrack(
        track,
        track.scrub ??
          track.preview?.playback.frame ??
          track.runtime?.playback.frame ??
          (worldEffectsEnabled && track.ambient ? track.ambient.playback.frame : null),
      );
    }
    return true;
  }

  function propWorldSphere(propId: string): THREE.Sphere | null {
    const target = runtimeProps.get(propId);
    if (!target) return null;
    target.group.updateWorldMatrix(true, true);
    const box = new THREE.Box3().setFromObject(target.group);
    return box.isEmpty() ? null : box.getBoundingSphere(new THREE.Sphere());
  }

  /** Snapshot the authored mountain's prop collision pieces for a Play run. Exact profiles follow
   * [Trailmap: 130-collision-data] unchanged; legacy placements retain their inferred Solid/effect behavior
   * until edited. Contact exists only when the selected shape and gates produce an eligible result. */
  function rideColliders(): RideObstacleSource[] {
    const out: RideObstacleSource[] = [];
    const effects = lastPlacedArgs?.effects;
    placedPropGroup.updateWorldMatrix(true, true);
    // A running clip writes each member's local matrix (applyAnimationTrack), so the member's own world
    // transform IS its live pose. Re-reading it per frame is what carries a moving prop's collider with it.
    const objectPose = (object: THREE.Object3D) => () => {
      object.updateWorldMatrix(true, false);
      return object.matrixWorld;
    };
    // Which placements a collision Roller makes knockable, and how heavy — the same join the reference props'
    // `dynamicMass` comes from. Response mass and PlayerBounce still decide whether the contact is solid; the
    // Roller independently activates the body [Trailmap: 130-collision-data, 370-world-interaction].
    const rollers = authoredRollerMasses(effects, lastPlacedProps);
    for (let i = 0; i < lastPlacedProps.length; i++) {
      const placed = lastPlacedProps[i],
        root = placedPropMeshes[i];
      if (!root) continue;
      const id = placed.id ?? `prop:${i}`;
      if (runtimePropVisibility.get(id) === false) continue;
      // A group whose members carry behaviour of their own (docs/069) collides per member — each with its own
      // contact, under its own key so it debounces apart — so a solid trunk stands inside ride-through leaves.
      // Every mesh no such member claims collides as the placement, as it always has.
      const members = new Set<number>();
      if (placed.memberBehaviour)
        root.traverse(object => {
          if (typeof object.userData.propMember === 'number') members.add(object.userData.propMember);
        });
      pushPlacementColliders(placed, i, root, id, undefined);
      for (const model of members) pushPlacementColliders(groupMemberProp(placed, model), i, root, id, model);
    }
    return out;

    /** The render submeshes of placement `i` that `member` owns — every one when it is not a group member. */
    function unitMeshes(root: THREE.Object3D, i: number, member: number | undefined): THREE.Mesh[] {
      const meshes: THREE.Mesh[] = [];
      root.traverse(object => {
        // Selection outlines use LineSegments2, which inherits from Mesh, and the empty-model stand-in is not
        // authored collision geometry. Only the authored render submeshes carry this placement index.
        if (!(object instanceof THREE.Mesh) || !(object.geometry instanceof THREE.BufferGeometry)) return;
        if (object.userData.propPlaceholder || object.userData.propIndex !== i) return;
        if (memberOf(object, root) !== member) return;
        object.updateWorldMatrix(true, false);
        meshes.push(object);
      });
      return meshes;
    }

    function pushPlacementColliders(
      prop: PlacedProp,
      i: number,
      root: THREE.Object3D,
      id: string,
      member: number | undefined,
    ) {
      const key = `authored:${member === undefined ? id : groupMemberKey(id, member)}`;
      const object = { kind: 'authored' as const, id, ...(member === undefined ? {} : { member }) };
      const native = prop.nativeCollision;
      const runtime = runtimeProps.get(id);
      const poseVersion = runtime && !runtime.tracks.length ? () => runtime.poseVersion : undefined;
      // A knockable prop takes the rigid-body shove, with its physics donor's inertia when it has one; without
      // a donor it still leaves, translation-only, as a reference body with no authored tensor does.
      const rollerMass = rollers.get(id) ?? 0;
      const massProps =
        rollerMass > 0 && native?.physicsSource
          ? assets.physicsMass(native.physicsSource.level, native.physicsSource.body)
          : null;
      const movable =
        rollerMass > 0
          ? {
              dynamicMass: rollerMass,
              ...(massProps ? { body: { com: massProps.com, invInertia: massProps.invInertia } } : {}),
            }
          : { dynamicMass: 0 };
      if (native) {
        const donor = native.physicsSource;
        const spheres = donor ? assets.physicsBody(donor.level, donor.body) : null;
        const contact = nativeContactState({
          visible: true,
          playerCollision: native.playerCollision,
          playerBounce: native.playerBounce,
          mode: native.mode,
          responseMass: native.responseMass,
          hasTriangleProxy: native.mode === NATIVE_COLLISION_MODE.triangleProxy,
          hasPhysicsBody: !!spheres?.length,
        });
        if (contact === 'none') return;
        const common = {
          key,
          object,
          solid: contact === 'solid',
          bounce: native.playerBounce ? native.bounceAmount : 0,
          playerBounce: native.playerBounce,
          surface: typeof prop.surface === 'number' ? prop.surface : -1,
          ...movable,
        };
        if (native.mode === NATIVE_COLLISION_MODE.physicsBodySpheres && spheres?.length) {
          const body = unitMeshes(root, i, member)[0];
          if (body)
            out.push({
              ...common,
              spheres,
              matrixWorld: body.matrixWorld.clone(),
              liveMatrix: objectPose(body),
              poseVersion,
            });
          return;
        }
        if (native.mode === NATIVE_COLLISION_MODE.boundingBox) {
          const meshes = unitMeshes(root, i, member);
          if (native.instanceSource && meshes.length) {
            // Revised mode-2 instances follow the reference layer's world-space box across the source model pieces.
            const box = new THREE.Box3();
            const partBounds = new THREE.Box3();
            const center = new THREE.Vector3();
            const size = new THREE.Vector3();
            const rotation = new THREE.Quaternion();
            const live = new THREE.Matrix4();
            const worldBox = () => {
              box.makeEmpty();
              for (const mesh of meshes) {
                if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
                if (!mesh.geometry.boundingBox) continue;
                mesh.updateWorldMatrix(true, false);
                box.union(partBounds.copy(mesh.geometry.boundingBox).applyMatrix4(mesh.matrixWorld));
              }
              return live.compose(box.getCenter(center), rotation, box.getSize(size));
            };
            out.push({
              ...common,
              geometry: effectTriggerGeo,
              matrixWorld: worldBox().clone(),
              liveMatrix: worldBox,
              poseVersion,
            });
            return;
          }
          // A mode-2 collider is the MODEL's own local bounding box, held per model object and tested in the
          // placement's local frame — an oriented box tight to the art, not the instance's world AABB
          // [Trailmap: 130-mode2-oriented]. So this emits one box per mesh with its own geometry and world
          // matrix, exactly as the triangle-proxy branch below does, and the ride derives the local bounds.
          for (const mesh of meshes)
            out.push({
              ...common,
              geometry: mesh.geometry,
              nativeBox: true,
              matrixWorld: mesh.matrixWorld.clone(),
              liveMatrix: objectPose(mesh),
              poseVersion,
            });
          return;
        }
        if (native.mode === NATIVE_COLLISION_MODE.triangleProxy) {
          for (const { mesh, geometry } of triangleColliderPieces(
            unitMeshes(root, i, member),
            prop.model,
            native.instanceSource,
          ))
            out.push({
              ...common,
              geometry,
              matrixWorld: mesh.matrixWorld.clone(),
              liveMatrix: objectPose(mesh),
              poseVersion,
            });
        }
        return;
      }
      const trigger = isEffectTriggerProp(prop);
      const collisionEffect = authoredPropHasEffectCircumstance(effects, prop.id, 'collision');
      const hitSound = typeof prop.collisionSound === 'number' || !!prop.collisionSoundFile;
      const solid = !trigger && placedPropSolid(prop);
      if (!solid && !collisionEffect && !hitSound) return;
      for (const mesh of triangleMeshes(unitMeshes(root, i, member))) {
        out.push({
          key,
          object,
          geometry: collisionGeometry(mesh),
          matrixWorld: mesh.matrixWorld.clone(),
          solid,
          liveMatrix: objectPose(mesh),
          bounce: solid ? (typeof prop.bounce === 'number' ? prop.bounce : 0.5) : 0,
          surface: solid && typeof prop.surface === 'number' ? prop.surface : -1,
          ...movable,
        });
      }
    }
  }

  /** Which group member (docs/069) renders `object`, when that member has behaviour of its own; else undefined. */
  function memberOf(object: THREE.Object3D, root: THREE.Object3D): number | undefined {
    for (let node: THREE.Object3D | null = object; node && node !== root; node = node.parent)
      if (typeof node.userData.propMember === 'number') return node.userData.propMember;
    return undefined;
  }

  stage.worldRoot.add(placedPropGroup); // authored placed props, data coords like the terrain
  stage.worldRoot.add(soundRangeGroup); // selected ambient range, in the same data-space frame
  effectPropOutlineGroup.visible = false;
  stage.worldRoot.add(effectPropOutlineGroup); // display-only Effects overlay, never part of prop picking
  propMoveHandle.visible = false;
  stage.scene.add(propMoveHandle); // scene-root anchor, Z negated by hand like the other nodes

  function showTriggerProps(on: boolean) {
    triggerPropsVisible = on;
    for (const mesh of effectTriggerMeshes) mesh.visible = on || effectPropsVisible;
  }

  return {
    lightingOccluders: () => lightingOccluders,
    prepareLightingOccluders,
    stopAssetWatching,
    showTriggerProps,
    /** Point props at the terrain's baked ground light (null to put them back on the studio rig). */
    setGroundLightSource(fn: ((p: V3) => number | null) | null): void {
      groundLightAt = fn;
      relightGround();
    },
    relightGround,
    drawCull,
    get placedPropGroup() {
      return placedPropGroup;
    },
    get placedPropMeshes() {
      return placedPropMeshes;
    },
    get selectedProp() {
      return selectedProp;
    },
    get multiSelProps() {
      return multiSelProps;
    },
    get lastPlacedProps() {
      return lastPlacedProps;
    },
    get multiHandleLast() {
      return multiHandleLast;
    },
    get propArm() {
      return propArm;
    },
    get propGhost() {
      return propGhost;
    },
    get propGhostHit() {
      return propGhostHit;
    },
    set propGhostHit(v: THREE.Vector3 | null) {
      propGhostHit = v;
    },
    get pendingYaw() {
      return pendingYaw;
    },
    set pendingYaw(v: number) {
      pendingYaw = v;
    },
    get pendingScale() {
      return pendingScale;
    },
    set pendingScale(v: number) {
      pendingScale = v;
    },
    get yawManual() {
      return yawManual;
    },
    setArmed,
    seatPropGhost,
    turnPending,
    seatedDropPos,
    updateGhost,
    setVisible,
    setShadeMode,
    placementPose,
    rideColliders,
    renderStats,
    /** Install the mountain's hit-gated claim order; the selected prop's region redraws against it. */
    setHitGatedSounds(claims: readonly string[] | undefined) {
      hitGatedClaims = claims ?? [];
    },
    setPlacedProps,
    setSelection,
    setLineHighlight,
    seatProp,
    clearSelection,
    flashProp,
    showEffectProps,
    setCollisionOverlayVisible,
    setRuntimePropVisible,
    setRuntimePropWorldMatrix,
    runtimePropPieceIds,
    setRuntimePropPieceMotions,
    resetRuntimeProps,
    controlRuntimePropProperty,
    resetRuntimePropEffects,
    propHasPulseProperty,
    propHasTriggerableCombo,
    propHasBudgetedAnimation,
    setPropEffectsStopped,
    previewAnimObject,
    previewMaterialEffect,
    clearAnimObjectPreviews,
    startRuntimeAnimObject,
    clearRuntimeAnimObjects,
    setWorldEffectsEnabled,
    stepWorldEffects,
    propAnimObjectClip,
    setPropAnimObjectScrubFrame,
    propWorldSphere,
    setNormalArrows,
  };
}

export type PropsLayer = ReturnType<typeof createPropsLayer>;

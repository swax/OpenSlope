import type { CourseShowoffCheckpoint, V3 } from '../doc/types';
import type { EffectsDocument } from '../effects/document';
import type { ParticleVolume } from '../particles/volumes';
import type { RawPatch, RefSplineRaw, RefSunSeed } from './terrain';

export interface RevisionTerrain {
  patches: RawPatch[];
  course?: {
    points: V3[];
    start?: V3 | null;
    finish?: V3 | null;
    checkpoints?: readonly CourseShowoffCheckpoint[];
  } | null;
  laps?: number;
  showoffSeconds?: number;
  splines?: RefSplineRaw[] | null;
  light?: RefSunSeed | null;
  effects?: EffectsDocument | null;
  particleVolumes?: ParticleVolume[];
  instances?: {
    ModelID: number;
    InstanceName: string;
    Location: V3;
    Rotation?: number[];
    Scale?: V3;
    Visable?: boolean;
    LTGState?: number;
    PlayerCollision?: boolean;
    PlayerBounce?: boolean;
    PlayerBounceAmmount?: number;
    CollsionMode?: number;
    CollsionModelPaths?: string[] | null;
    PhysicsIndex?: number;
    U0?: number;
    AmbentLightColour?: number[];
    VertexLighting?: string;
    LightColour1?: number[];
    LightColour2?: number[];
    LightColour3?: number[];
    EffectSlotIndex?: number;
    IncludeSound?: boolean;
    Sounds?: {
      CollisonSound?: number;
      ExternalSounds?:
        | ({
            SoundIndex: number;
            SoundBank?: string;
            U0: number;
            U2?: number;
            U3?: number;
            U4?: number;
            U5: number;
            U6?: number;
          } | null)[]
        | null;
    } | null;
  }[];
}

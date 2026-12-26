/** ほかの形式から読んだ中身。座標は、もうPMXのもの（左手系、-Z向き、1単位 = 8cm）に直してある。 */
import type { PmxMaterial, Vec3 } from "../model.ts";

/** 1メートルが、PMXの何単位か（1単位 = 8cm） */
export const unitsPerMeter = 12.5;

export interface SourceBone {
  /** 元のファイルでの名前 */
  readonly name: string;
  readonly position: Vec3;
  readonly parent: number;
  /** MMDの標準ボーンとしての名前。どれでもなければ null */
  readonly role: string | null;
  /** 付けたい日本語の名前。なければ元の名前から作る */
  readonly label?: string;
  /** ウェイトがなくても残す */
  readonly keep?: boolean;
  /** ほかのボーンの回転に、この割合で付いて回る。twist は、ひねりだけに付いて回るもの */
  readonly follow?: { readonly bone: number; readonly ratio: number; readonly twist: boolean };
}
export interface SourceMesh {
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly uvs: Float32Array;
  /** 頂点ごとの、ボーンと重み */
  readonly weights: readonly (readonly (readonly [bone: number, weight: number])[])[];
  readonly indices: Uint32Array;
}
export interface SourceMorph {
  readonly name: string;
  readonly nameEn: string;
  readonly panel: number;
  readonly shape: { readonly kind: "vertex"; readonly indices: Int32Array; readonly values: Float32Array }
    | { readonly kind: "group"; readonly parts: readonly { readonly morph: number; readonly weight: number }[] }
    /** 初めは見えない材質を、見えるようにする */
    | { readonly kind: "show"; readonly materials: readonly number[] };
}
/** 揺れもの1列 */
export interface SourceSway {
  readonly bones: readonly number[];
  readonly kind: "hair" | "skirt" | "other";
  /** 0（垂れる）〜4（動かない） */
  readonly stiffness: number;
  readonly drag: number;
  readonly radius: number;
}
export interface SourceCollider { readonly bone: number; readonly radius: number; readonly from: Vec3; readonly to: Vec3 }

export interface Source {
  readonly name: string;
  readonly comment: string;
  readonly bones: readonly SourceBone[];
  readonly mesh: SourceMesh;
  readonly textures: readonly string[];
  readonly materials: readonly Partial<PmxMaterial>[];
  readonly morphs: readonly SourceMorph[];
  readonly sways: readonly SourceSway[];
  readonly colliders: readonly SourceCollider[];
  /** PMXの隣に書くファイル */
  readonly files: readonly { readonly path: string; readonly bytes: Uint8Array }[];
  readonly notes: readonly { readonly text: string; readonly level: "info" | "warning" }[];
}

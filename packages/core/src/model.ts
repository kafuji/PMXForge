/**
 * PMXの編集データ。値と座標系はPMXファイルのまま保持し、単位換算は一切しない。
 * 換算（SI単位など）は書き出し側の責務。
 *
 * モデルは不変スナップショットとして扱う。編集は変更した要素だけを差し替えた新しい PmxModel を作る。
 */
export type Vec2 = readonly [number, number];
export type Vec3 = readonly [number, number, number];
export type Vec4 = readonly [number, number, number, number];

export interface PmxHeader {
  readonly version: 2 | 2.1;
  /** 0: UTF-16LE, 1: UTF-8 */
  readonly encoding: 0 | 1;
  readonly additionalUvCount: number;
  /** ファイルに書かれていた番号のバイト幅。要素が増えて収まらなくなったときだけ書き出し時に広げる。 */
  readonly indexSizes: IndexSizes;
  /** 仕様で定義された8個より後ろのグローバル設定。 */
  readonly extraGlobals: readonly number[];
}

export interface IndexSizes {
  readonly vertex: number;
  readonly texture: number;
  readonly material: number;
  readonly bone: number;
  readonly morph: number;
  readonly rigidBody: number;
}

export interface PmxInfo {
  readonly name: string;
  readonly nameEn: string;
  readonly comment: string;
  readonly commentEn: string;
  /** MMDエフェクトの、モデル全体への割り当てと表示。PMXには入らず、隣の割り当てファイル（effects.ts）に書く */
  readonly effect: string;
  readonly effectShow: string;
}

export const WeightType = { BDEF1: 0, BDEF2: 1, BDEF4: 2, SDEF: 3, QDEF: 4 } as const;

/** 頂点は数十万個になるため、要素ごとの配列で持つ。 */
export interface PmxVertices {
  readonly count: number;
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly uvs: Float32Array;
  /** 頂点ごとに 4 × additionalUvCount 個 */
  readonly additionalUvs: Float32Array;
  readonly weightTypes: Uint8Array;
  /** 頂点ごとに4個。使わない枠は -1 */
  readonly boneIndices: Int32Array;
  /** 頂点ごとに4個。BDEF2・SDEFはファイルにある1個目だけが正で、2個目は 1 - w */
  readonly boneWeights: Float32Array;
  /** 頂点ごとに C, R0, R1 の9個。SDEFを含まないモデルでは null */
  readonly sdef: Float32Array | null;
  readonly edgeScales: Float32Array;
}

/**
 * 材質の目印。改名、並べ替え、コピーをしても、開いたときのどの材質かが分かる。ファイルには入らない。
 * { ...x } で引き継がれ、JSON や structuredClone を通すと消える。
 */
export const origin: unique symbol = Symbol("origin");

export interface PmxMaterial {
  readonly [origin]?: object;
  readonly name: string;
  readonly nameEn: string;
  readonly diffuse: Vec4;
  readonly specular: Vec3;
  readonly specularPower: number;
  readonly ambient: Vec3;
  readonly flags: number;
  readonly edgeColor: Vec4;
  readonly edgeSize: number;
  readonly texture: number;
  readonly sphereTexture: number;
  readonly sphereMode: number;
  /** true: toon は共有トゥーン番号(0..9)、false: テクスチャ番号 */
  readonly sharedToon: boolean;
  readonly toon: number;
  readonly memo: string;
  /** 材質タイプ（surface.ts）。空なら指定なし。PMXには入らず、隣のメタ情報ファイル（meta.ts）に書く */
  readonly surface: string;
  /** 材質タイプを効かせる強さ（0〜2、標準は1）。0 はタイプを残したまま効かせない。surface と同じ所に書く */
  readonly surfaceStrength: number;
  /** 背後への重ね方。"additive" なら光として足す。空なら指定なし。以下も surface と同じ所に書く */
  readonly blend: string;
  /** 発光を指定するか。外すと、色と強さは保存しない */
  readonly emission: boolean;
  readonly emissionColor: Vec3;
  /** 0以上。色に掛ける */
  readonly emissionIntensity: number;
  /** MMDエフェクト（.fx）のパス。空なら指定なし（モデル全体の割り当てに従う）、none なら掛けない。PMXには入らず、隣の割り当てファイル（effects.ts）に書く */
  readonly effect: string;
  /** エフェクトを表示するか。"true" か "false"。空なら指定なし。effect と同じ所に書く */
  readonly effectShow: string;
  /** この材質が使う面の頂点番号の個数（3の倍数） */
  readonly indexCount: number;
}

export const BoneFlag = {
  TailIsBone: 0x0001,
  Rotatable: 0x0002,
  Movable: 0x0004,
  Visible: 0x0008,
  Operable: 0x0010,
  Ik: 0x0020,
  LocalInherit: 0x0080,
  InheritRotation: 0x0100,
  InheritTranslation: 0x0200,
  FixedAxis: 0x0400,
  LocalAxis: 0x0800,
  AfterPhysics: 0x1000,
  ExternalParent: 0x2000,
} as const;

export interface PmxIkLink {
  readonly bone: number;
  readonly limit: { readonly min: Vec3; readonly max: Vec3 } | null;
}

export interface PmxBone {
  readonly name: string;
  readonly nameEn: string;
  readonly position: Vec3;
  readonly parent: number;
  readonly layer: number;
  /** BoneFlag の組み合わせ。下の null 許容項目の有無と必ず一致させる。 */
  readonly flags: number;
  readonly tailBone: number | null;
  readonly tailOffset: Vec3 | null;
  readonly inherit: { readonly parent: number; readonly ratio: number } | null;
  readonly fixedAxis: Vec3 | null;
  readonly localAxis: { readonly x: Vec3; readonly z: Vec3 } | null;
  readonly externalParentKey: number | null;
  readonly ik: {
    readonly target: number;
    readonly loopCount: number;
    readonly limitAngle: number;
    readonly links: readonly PmxIkLink[];
  } | null;
}

export const MorphType = {
  Group: 0, Vertex: 1, Bone: 2, Uv: 3, Uv1: 4, Uv2: 5, Uv3: 6, Uv4: 7, Material: 8, Flip: 9, Impulse: 10,
} as const;

/** 頂点・UVモーフの差分。UVは4成分、頂点は3成分。 */
export interface PmxVertexOffsets {
  readonly indices: Int32Array;
  readonly values: Float32Array;
}
export interface PmxMorphWeight { readonly morph: number; readonly weight: number }
export interface PmxBoneOffset { readonly bone: number; readonly translation: Vec3; readonly rotation: Vec4 }
export interface PmxMaterialOffset {
  /** -1 は全材質 */
  readonly material: number;
  /** 0: 乗算, 1: 加算 */
  readonly operation: number;
  readonly diffuse: Vec4;
  readonly specular: Vec3;
  readonly specularPower: number;
  readonly ambient: Vec3;
  readonly edgeColor: Vec4;
  readonly edgeSize: number;
  readonly textureTint: Vec4;
  readonly sphereTint: Vec4;
  readonly toonTint: Vec4;
}
export interface PmxImpulse {
  readonly rigidBody: number;
  readonly local: boolean;
  readonly velocity: Vec3;
  readonly torque: Vec3;
}

interface MorphBase {
  readonly name: string;
  readonly nameEn: string;
  readonly panel: number;
}
export type PmxMorph = MorphBase & (
  | { readonly type: 0 | 9; readonly offsets: readonly PmxMorphWeight[] }
  | { readonly type: 1 | 3 | 4 | 5 | 6 | 7; readonly offsets: PmxVertexOffsets }
  | { readonly type: 2; readonly offsets: readonly PmxBoneOffset[] }
  | { readonly type: 8; readonly offsets: readonly PmxMaterialOffset[] }
  | { readonly type: 10; readonly offsets: readonly PmxImpulse[] }
);

export interface PmxDisplayFrame {
  readonly name: string;
  readonly nameEn: string;
  readonly special: boolean;
  readonly items: readonly { readonly kind: "bone" | "morph"; readonly index: number }[];
}

export interface PmxRigidBody {
  readonly name: string;
  readonly nameEn: string;
  readonly bone: number;
  readonly group: number;
  /** 立っているビットのグループと衝突する */
  readonly collisionMask: number;
  /** 0: 球, 1: 箱, 2: カプセル */
  readonly shape: number;
  readonly size: Vec3;
  readonly position: Vec3;
  readonly rotation: Vec3;
  readonly mass: number;
  readonly linearDamping: number;
  readonly angularDamping: number;
  readonly restitution: number;
  readonly friction: number;
  /** 0: ボーン追従, 1: 物理演算, 2: 物理演算＋ボーン位置合わせ */
  readonly mode: number;
}

export interface PmxJoint {
  readonly name: string;
  readonly nameEn: string;
  /** 0: ばね付き6DOF。1以降はPMX 2.1 */
  readonly type: number;
  readonly bodyA: number;
  readonly bodyB: number;
  readonly position: Vec3;
  readonly rotation: Vec3;
  readonly linearMin: Vec3;
  readonly linearMax: Vec3;
  readonly angularMin: Vec3;
  readonly angularMax: Vec3;
  readonly linearSpring: Vec3;
  readonly angularSpring: Vec3;
}

export interface PmxModel {
  readonly header: PmxHeader;
  readonly info: PmxInfo;
  readonly vertices: PmxVertices;
  readonly indices: Uint32Array;
  readonly textures: readonly string[];
  readonly materials: readonly PmxMaterial[];
  readonly bones: readonly PmxBone[];
  readonly morphs: readonly PmxMorph[];
  readonly displayFrames: readonly PmxDisplayFrame[];
  readonly rigidBodies: readonly PmxRigidBody[];
  readonly joints: readonly PmxJoint[];
  /** ジョイントより後ろの未解釈データ（PMX 2.1のソフトボディなど）。そのまま書き戻す。 */
  readonly tail: Uint8Array;
}

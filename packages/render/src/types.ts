import type { Vec3, Vec4 } from "@pmxforge/core";

/** runtime の ModelRuntime のうち、表示に使う部分。 */
/** 描く奥行きの範囲。カメラからの距離 */
export interface ClipRange { readonly near: number; readonly far: number }
/** 今の深度の状態。step は、注視点の距離で見分けられる最小の奥行き */
export interface DepthInfo extends ClipRange { readonly bits: number; readonly step: number }

export interface RuntimeView {
  readonly model: import("@pmxforge/core").PmxModel;
  /** ポーズでボーンの大きさを変えていれば、変えたあとのボーン・剛体・ジョイント。変えていなければ model と同じ */
  readonly shaped: import("@pmxforge/core").PmxModel;
  readonly boneWorldMatrices: Float32Array;
  readonly skinMatrices: Float32Array;
  readonly morphedPositions: Float32Array;
  readonly positionsVersion: number;
  readonly morphedUvs: Float32Array;
  readonly uvsVersion: number;
  readonly materials: readonly EvaluatedMaterialView[];
  readonly materialsVersion: number;
  readonly bodyMatrices: Float32Array;
}

export interface EvaluatedMaterialView {
  readonly diffuse: Vec4;
  readonly specular: Vec3;
  readonly specularPower: number;
  readonly ambient: Vec3;
  readonly edgeColor: Vec4;
  readonly edgeSize: number;
  readonly textureTint: Vec4;
  readonly sphereTint: Vec4;
  readonly toonTint: Vec4;
  readonly textureAdd: Vec4;
  readonly sphereAdd: Vec4;
  readonly toonAdd: Vec4;
}

export interface TextureSource {
  /** PMXに書かれたパスのまま渡す。見つからなければ null */
  load(path: string): Promise<ImageBitmap | null>;
}

export type Overlay = "bones" | "rigidBodies" | "joints" | "grid" | "wireframe" | "normals";
/** 材質の表示で使う計算式。mmd はPMXに書かれた値だけで、revivr はメタ情報の質感・発光・合成も含めて描く */
export type ShadingModel = "mmd" | "revivr";
/**
 * モデルの面の見せ方。material は本来の表示（ShadingModel の式で描く）で、ほかは確認用。
 * texture 光や輪郭のない色だけ、solid 灰色の粘土、normals 法線の向きの色、zebra 映り込みの縞、facing 面の表と裏、xray 透ける面、wireframe 透ける辺
 */
export type Shading = "material" | "texture" | "solid" | "normals" | "zebra" | "facing" | "xray" | "wireframe";
export type PickTarget = "materials" | "bones" | "rigidBodies" | "joints";
export interface PickResult { target: PickTarget; index: number }
/** 利用者がAIに伝えるために、画面で指した所。items は、塗った所に中心が入っているボーンなど */
export type Mark =
  | { readonly kind: "item"; readonly target: "bones" | "rigidBodies" | "joints"; readonly index: number }
  | {
    readonly kind: "point" | "area";
    /** 指した所に見えている材質 */
    readonly materials: readonly number[];
    /** 点なら、いちばん近い頂点1つ。範囲なら、塗った頂点 */
    readonly vertices: readonly number[];
    /** 印を出す所。頂点の番号と、そこからのずれ（今の姿勢で）。面が見えていなければ null で、items の最初のものに出す */
    readonly anchor: { readonly vertex: number; readonly offset: Vec3 } | null;
    readonly items: MarkItems;
  };
export type MarkItems = Readonly<Record<"bones" | "rigidBodies" | "joints", readonly number[]>>;
/** 円形ブラシの1筆。見えている所だけを塗る */
export interface BrushStroke {
  /** Shift を押しながら塗って、消す */
  readonly erase: boolean;
  /** 塗り始めの円に入った頂点。どの印の続きかを決めるのに使う */
  readonly first: readonly number[];
  readonly vertices: readonly number[];
  /** 塗った頂点を持ちうる、見えている材質 */
  readonly materials: readonly number[];
  readonly items: MarkItems;
  /** 動かさずに離したときの、カーソルの下。ボーンなどの上か、円に頂点が入らなかった面の上 */
  readonly hit: Mark | null;
  /** 円の通った所にある印の番号 */
  readonly passed: readonly number[];
}
/** 今の視点。PMXの座標で、角度はラジアン。yaw は正面が0で、モデルの左へ回ると増える */
export interface Look { readonly position: Vec3; readonly target: Vec3; readonly yaw: number; readonly pitch: number }

/** left・right はモデルから見た左右 */
export type ViewName = "front" | "back" | "left" | "right" | "top" | "bottom" | "three-quarter";
/** all は移動・回転・大きさの取っ手をまとめて出す */
export type GizmoMode = "none" | "translate" | "rotate" | "scale" | "all";
export type TransformKind = "translate" | "rotate" | "scale";
export type GizmoSpace = "local" | "world";
/** 今の見え方。view は真横や正面など、軸に沿った向きのときだけ入る */
/** X・Y・Z軸それぞれの、画面での向き。右・上・手前が正 */
export type ViewAxes = readonly [Vec3, Vec3, Vec3];
export interface ViewState { readonly view: ViewName | null; readonly orthographic: boolean }
export type GizmoTarget = "bones" | "rigidBodies" | "joints";

export interface GizmoItem { target: GizmoTarget; index: number; position?: Vec3; rotation?: Vec3; size?: Vec3 }
export interface GizmoChange {
  /** cancel は、始める前の状態に戻すこと */
  phase: "start" | "move" | "end" | "cancel";
  /** つかんでいるもの。種類を混ぜて動かせる */
  chosen: Partial<MarkItems>;
  items: GizmoItem[];
  /** ポーズを付けているときの、始めてからの動き（PMX座標、画面で見た向き）。items は空になる */
  pose?: { readonly rotation?: Vec4; readonly translation?: Vec3; /** ボーンごとのローカル軸に掛ける倍率 */ readonly scale?: Vec3 };
}

/** 箱の形の範囲（PMX座標） */
export interface Region { readonly min: Vec3; readonly max: Vec3 }

export interface ScreenshotOptions {
  width?: number;
  height?: number;
  /** ViewName のどれか。省略時は今のカメラ */
  view?: string;
  /** view を決めたとき、モデル全体の代わりに収める範囲（PMX座標） */
  frame?: Region;
  /** view を決めたとき、隣のモデルと同じ範囲を収め、大きさをそろえて撮る */
  paired?: boolean;
  /** 補助表示と確認用の見え方を、画面のとおりに入れる。省略時は本来の材質だけ */
  overlays?: boolean;
  /** 省略時は画面と同じ式 */
  shadingModel?: ShadingModel;
  /** 材質の代わりに、確認用の見え方で撮る */
  shading?: Shading;
  /** 面の辺を重ねる */
  wireframe?: boolean;
  /** 塗って示す頂点 */
  paint?: readonly number[];
  /** この材質だけを写す */
  only?: ReadonlySet<number>;
  /** 省略時は画面と同じ */
  shadows?: boolean;
  /** 省略時は画面と同じ光 */
  lighting?: import("./lights.ts").Lighting;
  /** 指した所の印と番号を入れる */
  marks?: boolean;
  background?: "theme" | "transparent";
}

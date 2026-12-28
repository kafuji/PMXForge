# 構成

PMXモデルのセットアップツール。人間は画面で、AIはMCPやCLIで、同じ編集コマンドを使って1つのモデルを編集する。形（頂点と面）の編集は、画面では扱わない。変えるのは、AIの道具（`editMesh`）とスクリプト、Blenderから届いた編集、ポーズの反映、材質や部品の単位の道具。

| パッケージ | 役割 | 依存 |
| --- | --- | --- |
| `core` | PMXの読み書き、編集コマンド、履歴、差分、検証。DOMにもNodeにも依存しない | なし |
| `runtime` | ボーン・モーフ・IK・物理の計算、VMDの読み込み。描画に依存しない | core, Bullet (ammojs-typed) |
| `render` | three.jsによる表示、選択、ギズモ | core, runtime, three |
| `server` | ローカルサーバー、CLI、MCP | core, runtime |
| `app` | 編集画面（React） | core, runtime, render |
| `desktop` | Windows用のアプリ（Electron）。サーバーを同じプロセスで動かし、画面を自分の窓で開く | server |

## 約束ごと

1. `PmxModel` は不変。編集は必ず `applyCommands` を通す。AIのスクリプトの結果も、`replaceWith`（core/src/script.ts）が形を確かめて1つのコマンドにする。変わっていない要素は同じ参照のままなので、`===` で変更を検出する。
2. 値はPMXの単位・座標系（左手系、Y上、モデルは -Z 向き、1単位 = 約8cm、角度はラジアン）のまま持つ。`runtime` もこの座標系で計算し、`render` だけがルートを Z 反転して three.js の右手系に合わせる。
3. 無編集で保存したファイルは元とバイト単位で一致する。
4. 実在するモデルには、親の循環、範囲外の番号、NaN、重複した名前がある。読み込みと表示は止まらず、`validateModel` で知らせる。材質の面数も壊れていることがあるので、面の範囲は必ず `faceRanges` で求める。
5. 利用者に見せる文字列とコメントは日本語。
6. 操作は `app/src/commands.ts` の一覧に1回だけ書く。ショートカット、パイメニュー、F3の検索、ボタンは、どれもここの操作を呼ぶ。初めのキー割り当てはBlenderに合わせる。利用者の変更は `keymap.ts` が重ねるので、今のキーは必ず `keysOf` で見る（画面の説明文にキーを直接書かない）。
7. 画面の配置は `app/src/layout.ts` の木（縦か横の区切りと、その中のエリア）で表す。配置は1つだけで、5種類のパネル（一覧、プロパティ、3Dビュー、情報、AI）は、閉じても木に残し、必ず1つずつはあるようにする。パネルの種類をその場で替える仕組みは持たない（わかりにくいため、やめた）。形を変える関数は画面に触れず、テストで確かめる。一覧（`editTargets`、選ぶと編集対象が変わる）と情報（`infoPages`、見るだけで編集対象も選択も変えない）は別のパネルにする。
8. 剛体グループの色（`groupColors`）、剛体の動き方の色（`bodyModeColors`）、ボーンの種類の色（`boneKinds` と `themes`）は `render/src/theme.ts` だけで決める。3D表示、一覧、項目欄が同じ表を使う。グループと動き方の色は PMX Editor と同じ。
9. 左右の対応（名前の規則、組、値の反転）は `core/src/mirror.ts` だけに書く。ミラー編集は、画面の編集もAIの提案も `mirrorEdit` でコマンドを足して実現し、履歴では1つの編集になる。
10. 文字の大きさは CSS の `--u` 1つで変える。文字と、文字が入る部品の高さや幅は `calc(N * var(--u))` で書く。UI全体の大きさは、デスクトップアプリの拡大率（`setZoomFactor`）で変えるので、画面のコードは気にしなくてよい。
11. 3Dビューの寸法（深度の範囲、寄れる限界、床の目盛りなど）は、人の大きさを前提にした定数にせず、`render/src/extent.ts` が測るモデルの大きさから決める。深度の範囲は、メッシュを描くときだけ `clipRange` でモデルのある所に詰め、ボーンやギズモは広い範囲のまま重ねる。
12. PMXに入らない情報は、隣のメタ情報ファイル（`<モデル>.pmx.rvr.json`。書式は RevivR のもの）に置く。読み書きは `core/src/meta.ts` だけに書き、選べる材質タイプは `core/src/surface.ts` の表に足す。
    - a. 編集するのは、材質タイプ（`PmxMaterial.surface`）、その強さ（`surfaceStrength`、0〜2）、合成（`blend`）、発光（`emission` と色、強さ）だけ。足すときは `meta.ts` の `hints` に書く。強さは標準の 1 なら書かず、0（タイプを残して効かせない）は必ず書く。知らない項目と値は残し、変えるものがなければファイルに触れない。
    - b. 保存のたびに、開いたときの中身から今のモデルまでの変化をまとめて当てる（`writeMeta`）。保存の直前にファイルを読み直し、ほかのアプリが書き換えていれば、その中身と最後に保存したモデルをもとにし直す。
    - c. ほかの項目が材質を名前か番号で指しているので、付け替える。どの材質かは名前で推測せず、材質が持つ目印（`model.ts` の `origin`）で見る。目印は `{ ...x }` で引き継がれ、JSON や `structuredClone` を通すと消える。写しを作る所（スクリプトの囲い、編集の控え）では付け直す。
    - d. 消した材質の情報は、ファイルから除く。画面を開いている間は、元に戻して保存すれば戻る。
    - e. 書く内容は、PMXを書く前に用意する。片方だけが新しくなるのを防ぐため。
    - f. 3Dビューでの質感は、値を `render/src/surface.ts` の表、模様を `surface-pattern.ts`、式を `surface-shader.ts` に書く。どれも RevivR に合わせ、表にないタイプと、強さ 0 の材質は、タイプの指定がない材質（`plainSurface`）として描く。強さは、模様・縁・金属には `fillSurface` で、反射・肌・虹彩には式の側で掛ける。
    - g. 発光は、リニアの色で「材質の色 × 発光の色 × 強さ」を足す。加算の材質は、奥行きを書かず、ほかの材質と輪郭線のあとに別のメッシュ（`glow`）で重ねる。画面はsRGBなので、足し算ではなくスクリーン合成にして、リニアで足した明るさに近づける。
    - h. MMEffect の割り当て（`<モデル>.emd`）も、同じ仕組みで `core/src/effects.ts` が読み書きする。材質の `effect` と `effectShow`、モデル全体は `info` の同じ項目。材質の番号は12のcの目印で付け替え、触らない行はバイトのまま残す。隣に置くファイルを足すときは、`app/src/editor.ts` の `besideKinds` と、`server/src/main.ts` の `besides` に加える。
13. 材質の表示の式は `ShadingModel` で選び、1つの画面に2つの式を混ぜない。`mmd` はPMXの値だけを使い、光の色を材質の色に足し込んで 1 で止める（`shaders.ts` の `material`）。`revivr` は全材質を RevivR の式で描き、材質の色を決めてから光の明るさを掛ける（`surface-shader.ts`）。メタ情報の指定は `revivr` でだけ出す。
14. 光（`render/src/lights.ts`）は画面だけの設定で、PMXに保存せず、起動時は標準（MMD の初めの光）に戻す。灯りの向きと距離は、モデルの中心と大きさから測る。`revivr` は4灯までの平行光と点光源、周りの光を使い、`mmd` は1つめの灯りの向き・色・明るさだけを使う。標準の光では、どちらの式も、光を変えられるようにする前と同じ絵になること。
15. 影（`render/src/shadows.ts`）は1つのスイッチで、材質の表示でだけ描く。描く直前に、灯りから見た奥行きの画像を作り直す。範囲は今の姿勢のモデルに合わせ、4灯のときは1枚を4つに分ける。影なしでは、影を加える前と同じ絵になること。
    - a. `mmd`: 地面影は 0x02 の材質が落とし、濃さは一様。セルフ影は 0x04 の材質が落とし、0x08 の材質が受ける。受ける材質は、トゥーンの階調の代わりに、影の中か陰の側をトゥーンのいちばん下の色にする。
    - b. `revivr`: 0x04 の材質が床とモデルに落とし、0x08 の材質が受ける。0x02 は使わない。影の強さ 0.5、縁の軟らかさ、肌のにじみは RevivR の値。
    - c. 床そのものは描かず、高さ 0 の影の分だけ背景を暗くする。灯りが床より下なら出さない。
16. 起動の速さを守る。思いついてすぐ作業できることが、このアプリの使い勝手の土台になる。
    - a. `render` のシェーダーは、最初の表示に使わない式を `#ifdef` で分ける。uniform の値で分けると、使わない式まで GPU 用に翻訳される。Windows では、更新後の初回にこれが数秒かかる。
    - b. サーバー、窓、画面、モデルの読み込みは、前の段階を待たずに始める。AIの検索、プラグイン、自動更新、物理エンジンは、最初の表示のあとか、使うときに読む。
    - c. モデルがないあいだは、3Dビューを描かない。
17. Blenderの編集（`core/src/bridge.ts`）は、届いた値で上書きせず、つないだ時からBlenderで変わった分だけを当てる。
    - a. 対応は、材質の名前、位置、UV、法線で取る。.blend には何も書かない。残った頂点と面の順は変えない（モーフと、半透明の重なり順のため）。
    - b. つながりが変わったかは、三角形ではなく、分ける前の面で比べる。四角形は動かすだけで分け方が変わる。
    - c. つないだ時に合わなかった所（腕の角度が違うなど）は、頼まれるまで足さない。
    - d. 形の正本はBlender。こちらで元に戻したら、その時のつながりを思い出し、次に届いた形との違いをまとめて当てる。
    - e. アドオン（`blender/pmxforge_bridge/`）は GPL の別のプログラム。コードを本体と行き来させない。書式を変えたら、両方の版（`bridgeProtocol` と `PROTOCOL`）を上げる。

18. 隠す・選ぶなど、モデルを変えない操作は、設定（`undoScope`）に応じて `PmxDocument.note` で編集と同じ履歴に入れる。
    - a. 履歴には、変わった画面の状態だけを、その時点のモデルの番号で持つ。モデルは変わらないので、未保存の印、控え、AIに見せる履歴、AIの編集の取り消しには関わらせない（`isEdit` で見分ける）。
    - b. 利用者が押してから次に押すまでを1つの操作とし、その間の変化は1つにまとめる。編集のすぐあとに変わる選択（加えたものを選ぶなど）は、その編集と一緒に戻す。
19. 選択（`app/src/selection.ts`）は、一覧とプロパティに出す1種類（`target` と `indices`）と、一緒に選んでいるほかの種類（`also`）で表す。混ぜられるのは、ボーン・剛体・ジョイントだけ。
    - a. 値の編集と、1種類だけを対象にする道具は、`target` と `indices` だけを見る。画面で光っているもの全体に効く操作（動かす、隠す、削除、複製、コピー、写す）は `partsOf` で全部を見る。
    - b. 3Dビューで選べる種類（`pickable`）は、表示（`overlays`）とは別に持つ。保存せず、起動時は空（制限なし）に戻す。
    - c. ポーズを付けているあいだは、ボーンだけを選ぶ。

## 画面の言葉

PMX の用語は PMX Editor の言葉に合わせる。違う言葉を使うのは、そのままでは意味を取り違えるときだけ。

1. 材質: 拡散色、反射色、反射強度、環境色、輪郭（エッジ）、スフィア、トゥーン
2. ボーン: 親、表示先、変形階層、物理後変形、回転付与・移動付与・ローカル付与、付与親、付与率、軸制限（制限軸）、ローカル軸、外部親
3. 剛体: 関連ボーン、ボーン追従・物理演算・物理演算＋位置合わせ、質量、移動減衰、回転減衰、反発力、摩擦力
   - a. 「衝突するグループ」は、PMX Editor の「非衝突グループ」と逆に、衝突する相手を選ぶ。CSV は PMX Editor の向きのまま読み書きする。
4. 投影: 平行投影、透視投影
5. 操作: 選んだものを「隠す・表示する」、一覧から「削除する」、中身から「外す」、反対側へ「写す」、窓や欄を「閉じる」、途中の操作を「取り消す」

## runtime の公開API

```ts
/** 1つのモデルの姿勢を計算する。配列は作り直さず使い回す（updateModel 後だけ差し替わる）。 */
class ModelRuntime {
  constructor(model: PmxModel);
  readonly model: PmxModel;
  /** 編集後のモデルに差し替える。ボーン・モーフの姿勢は名前で引き継ぐ。材質だけの変更なら軽く済む。 */
  updateModel(model: PmxModel): void;

  /** 入力。利用者かモーションが書く。ボーンごとに移動3・回転4（四元数xyzw） */
  readonly poseTranslations: Float32Array;
  readonly poseRotations: Float32Array;
  readonly morphWeights: Float32Array;
  resetPose(): void;

  /** 物理エンジンを渡すと evaluate で剛体を動かす。null で止める。 */
  setPhysics(physics: PhysicsWorld | null): void;
  /** 姿勢を計算する。deltaSeconds = 0 なら物理を進めない。 */
  evaluate(deltaSeconds: number): void;

  /** 出力。列優先の4x4 */
  readonly boneWorldMatrices: Float32Array;   // 16 * ボーン数
  readonly skinMatrices: Float32Array;        // boneWorld * 初期姿勢の逆行列
  /** 頂点・UVモーフを当てた配列。変わったら対応する version が増える */
  readonly morphedPositions: Float32Array;
  readonly positionsVersion: number;
  readonly morphedUvs: Float32Array;
  readonly uvsVersion: number;
  /** 材質モーフを当てた値 */
  readonly materials: readonly EvaluatedMaterial[];
  readonly materialsVersion: number;
  /** 剛体の現在の姿勢（物理なしなら関連ボーンに追従した姿勢）。列優先の4x4 */
  readonly bodyMatrices: Float32Array;
}
interface EvaluatedMaterial {
  diffuse, specular, specularPower, ambient, edgeColor, edgeSize  // PmxMaterial と同じ型
  textureTint: Vec4; sphereTint: Vec4; toonTint: Vec4;            // 乗算（初期値1）
  textureAdd: Vec4; sphereAdd: Vec4; toonAdd: Vec4;               // 加算（初期値0）
}

function loadPhysicsEngine(options?: { wasmBinary?: ArrayBuffer; locateFile?: (name: string) => string }): Promise<PhysicsEngine>;
/** style が revivr なら、剛体とジョイントの値を RevivR の読み方に直してから計算する（physics-settings.ts）。規則はここだけに書く */
interface PhysicsSettings { style: "mmd" | "revivr"; iterations: number; stepsPerSecond: number; gravity: number }
const physicsPresets: Record<"mmd" | "revivr", PhysicsSettings>;
class PhysicsEngine { createWorld(model: PmxModel, settings?: Partial<PhysicsSettings>): PhysicsWorld; } // 省略した値は mmd
class PhysicsWorld {
  settings: PhysicsSettings; // 揺らしたまま変えられる。style の変更だけは初期位置から作り直す
  gravity: Vec3; // settings の重力と違う向きを試すとき
  reset(): void; // 剛体を現在のボーン姿勢へ戻し、速度を0にする
  /** 剛体・ジョイントの値だけが変わったときに、揺れを止めずに反映する。構造が変わったら作り直して true を返す */
  updateModel(model: PmxModel): boolean;
  dispose(): void;
}

function readVmd(bytes: Uint8Array): VmdMotion; // Shift_JIS。ボーン・モーフ・IK表示切替
class MotionPlayer { constructor(motion: VmdMotion, model: PmxModel); readonly durationSeconds: number; apply(runtime: ModelRuntime, seconds: number): void; }

/** 部位ごとの体の動かし方（shake.ts）。画面の「揺らす」と物理テストが同じものを使う。動きを加えるときは shakes に足す */
const shakes: Record<"body" | "long-hair" | "short-hair" | "bust" | "skirt" | "twirl", { label: string; help: string; seconds: number }>;
function canShake(model: PmxModel, kind: ShakeKind): boolean; // 使うボーンがあるか
/** 今の姿勢の上に重ねる。姿勢を書き換える前とモデルを差し替える前に lift で外す */
// ポーズ。Pose は動かしたボーンだけを番号で持つ、変えない値。計算は pose.ts、VPDは vpd.ts
interface Pose { readonly bones: ReadonlyMap<number, { translation: Vec3; rotation: Vec4; scale: Vec3; alone: boolean }>; readonly ikOff: ReadonlySet<number> }
function applyPose(runtime: ModelRuntime, pose: Pose): void;  // モーフの強さには触らない
function readPose(runtime: ModelRuntime): Pose;
function holdBones(runtime: ModelRuntime, pose: Pose, indices: readonly number[]): { turn(world: Vec4): Pose; move(world: Vec3): Pose; scale(factor: Vec3): Pose };
function setIk(runtime: ModelRuntime, pose: Pose, iks: readonly number[], on: boolean): Pose;  // 見た目が飛ばないように値を移す。runtime の姿勢を書き換える
function shapeModel(model: PmxModel, scales: Scales): Shaped;  // 大きさを当てた初期の形（ボーン・剛体・ジョイントだけ）。shape.ts
function bakePose(model: PmxModel, pose: Pose): PmxModel;      // 見えている形を、モデルの初期の形にする。bake.ts
function makeMorph(model: PmxModel, source: MorphSource, look: MorphLook): MadeMorph; // 今のポーズと混ぜた表情から、モーフを作る。make-morph.ts
function readVpd(bytes: Uint8Array): Vpd;
function writeVpd(vpd: Vpd): Uint8Array;

class Shaker { constructor(kind: ShakeKind); readonly seconds: number; apply(runtime: ModelRuntime, seconds: number): void; lift(runtime: ModelRuntime): void; }

/** 画面なしの物理テスト。AIが調整結果を数値で確かめるのに使う。 */
function runPhysicsTest(engine: PhysicsEngine, model: PmxModel, options): PhysicsReport;
```

## render の公開API

```ts
interface TextureSource { load(path: string): Promise<ImageBitmap | null> } // PMXに書かれたパスのまま渡す
type Overlay = "bones" | "rigidBodies" | "joints" | "grid" | "wireframe" | "normals";
type Shading = "material" | "texture" | "solid" | "normals" | "zebra" | "facing" | "xray" | "wireframe"; // material 以外は確認用
interface PickResult { target: "materials" | "bones" | "rigidBodies" | "joints"; index: number }

class Viewport {
  constructor(container: HTMLElement, options?: { preserveDrawingBuffer?: boolean });
  setModel(runtime: ModelRuntime | null, textures: TextureSource | null): Promise<void>;
  /** 編集後に呼ぶ（runtime.updateModel の後）。変わった所だけ更新する */
  modelChanged(before: PmxModel, after: PmxModel): void;
  /** テクスチャファイルが変わったときに読み直す。すべて読み終わると解決する */
  reloadTextures(paths?: readonly string[]): Promise<void>;
  setOverlay(name: Overlay, visible: boolean): void;
  /** 面の見せ方。画面だけの状態で、AIに渡す画像はいつも material で撮る */
  setShading(shading: Shading): void;
  setShadingModel(model: ShadingModel): void;
  setLighting(lighting: Lighting): void;
  setShadows(on: boolean): void; // 地面影とセルフ影。初めはオン
  setLightSpin(on: boolean): void;
  readonly lightingNow: Lighting; // 回した分も含めた、今の光
  setLightHandles(selected: number | null): void; // 灯りをつかむ玉。null なら消す
  /** 描く奥行きの範囲。null なら自動 */
  setClipRange(range: { near: number; far: number } | null): void;
  readonly depth: DepthInfo; // 今の範囲、深度のビット数、注視点での細かさ
  /** 押して選べる種類。空なら、出ているものすべて */
  pickable: readonly PickTarget[];
  setSelection(selection: { target: Collection; indices: readonly number[]; also?: Partial<MarkItems> } | null, mirrored?: Partial<MarkItems>): void; // also は、一緒に選んでいるほかの種類。mirrored は、ミラー編集で一緒に変わるもの
  /** 画面に出さず、選べないようにする。材質・ボーン・剛体・ジョイントのそれぞれで覚える */
  setHidden(target: PickTarget, indices: ReadonlySet<number>): void;
  /** 入れている間は、左ボタンで選ばずに、円形ブラシでAIに伝える所を塗る。どの印に足すかは app/src/focus.ts の paint が決める */
  onBrush: ((stroke: BrushStroke) => void) | null;
  setMarks(marks: readonly { number: number; mark: Mark }[]): void;
  setPosing(on: boolean): void;  // ボーンの取っ手が、初期位置ではなくポーズを動かす。onGizmo の pose に、画面で見た向きの動きが入る
  setGizmo(mode: "none" | "translate" | "rotate" | "scale" | "all", space: "local" | "world"): void;
  /** G・R・S の変形を始める。できなければ理由を返す。始めたら終わるまで、キーは key に渡す */
  beginTransform(kind: "translate" | "rotate" | "scale"): string | null;
  readonly transforming: boolean;
  key(event: KeyboardEvent): boolean;
  startBoxSelect(): void;
  onPick: ((hit: PickResult | null, event: PointerEvent) => void) | null;
  onBox, onMenu, onTransform, onViewState // 範囲選択、右クリック、変形中の表示、視点の変化
  /** ギズモの操作。値はPMXの座標系・単位の最終値。呼ばれた側が編集コマンドを作る */
  onGizmo: ((change: GizmoChange) => void) | null;
  /** 描画の直前に毎フレーム呼ぶ。モーションと runtime.evaluate はここで行う。true を返すと次のフレームも描く */
  onFrame: ((deltaSeconds: number) => boolean) | null;
  invalidate(): void; // 変化があったときだけ描く。静止中はGPUを使わない
  /** left・right はモデル自身の左右。画面の「ライト」「レフト」はBlenderと同じく逆になる */
  setView(view: "front" | "back" | "left" | "right" | "top" | "bottom" | "three-quarter", animate?: boolean): void;
  setOrthographic(on: boolean): void;
  frameSelection(): void;
  screenshot(options?: { width?: number; height?: number; view?: string; overlays?: boolean; shadingModel?: ShadingModel; lighting?: Lighting }): Promise<Blob>;
  setTheme(theme: "dark" | "light"): void;
  dispose(): void;
}
```

## 配布と更新

`npm run package` が `dist/release` に配布物を作る。設定は `electron-builder.config.mjs`。名前、版、更新の取り込み元（GitHub）は、どれも `package.json` から決まる。

| ファイル | 内容 |
| --- | --- |
| `pmxforge-setup-<版>.exe` | インストーラー。管理者の権限は要らない。入れた後は自動で更新される |
| `pmxforge-<版>-x64.zip` | インストールせずに使う版。新しい版が出たことを知らせるだけで、更新はしない |
| `latest.yml`、`*.blockmap` | 自動更新が読む。最新の版とファイルの sha512、変わった所だけを取り込むための表 |

- 自動更新は `desktop/src/updater.ts`。起動の少し後と4時間ごとに確かめ、裏で取り込み、「再起動して更新」を押すか、アプリを終えたときに入れる。何が守られ、何が守られないかも、そこに書いてある。
- 更新で入れ替えるときは、`pmxforge.cmd` やAIの連携（MCP）で動いている同じ実行ファイルも止まる。
- 設定は `~/.pmxforge` に置き、アンインストールしても残す。
- インストーラーを作れるのは、Windows か、wine32 を入れた Linux。zip だけなら `npm run package -- zip` でどこでも作れる。

新しい版を出す手順:

1. `package.json` の版（`npm version 1.2.3 --no-git-tag-version`）と `CHANGELOG.md` を書き換えて、`main` に入れる。
2. GitHub の Actions →「リリース」→「Run workflow」を押す。`release.yml` が確認と組み立てをして、リリースの下書きを作る。確認では、Windowsで実際に入れ、更新し、アンインストールする（`tools/smoke-windows.mjs`）。
3. 下書きを見て公開する。説明は `CHANGELOG.md` から入り、更新のお知らせにも出る。公開した時にタグが付き、利用者のアプリに届く。
4. 問題が見つかったら、消したり戻したりせず、直してさらに上の版を出す。アプリは古い版へは戻らない。

## server

`pmxforge open [model.pmx]` がローカルサーバー（127.0.0.1のみ）を起動し、ブラウザで画面を開く。画面とサーバーはWebSocketでつながり、開いているモデルの正本は画面側にある。AI（MCP、CLI）の依頼はサーバーが画面へ中継する。画面を開かずにファイルを直接扱うCLIもある。

デスクトップアプリは、サーバーをメインプロセスで動かして同じ画面を開く。アプリだけの機能（ファイル選択、終了時の確認、落とされたファイルの場所）は `desktop/src/preload.ts` を通して渡す。コマンド版の `pmxforge.mjs` は、アプリの実行ファイルを `ELECTRON_RUN_AS_NODE=1` で Node.js の代わりにして動く。

接続情報は `~/.pmxforge/session.json`（`{ port, token, pid }`）に書く。すべてのAPIとWebSocketは token を要求し、Host と Origin を確認する。

依頼に書かれたパスは、必ず `files.ts` の `checkReadable`・`checkWritable`・`resolveTexture` を通す。`\\サーバー\…` は、開こうとしただけで Windows のサインイン情報が相手に送られるので断る（ドライブ文字を割り当てれば使える）。

| API | 内容 |
| --- | --- |
| `GET /api/file?path=絶対パス` | ファイルの中身 |
| `PUT /api/file?path=絶対パス` | 保存（.pmx、.pmx.rvr.json、.emd、.csv、.vpd）。一時ファイルに書き、読み直して確かめてから置き換える。上書き前の内容は `<名前>.bak` に1世代残す（`&backup=0` なら残さない）。`x-expected-mtime` が違えば409 |
| `GET /api/texture?model=絶対パス&path=PMX内のパス` | 大文字小文字と区切り文字の違いを吸収して返す |
| `PUT /api/texture?model=絶対パス&path=PMX内のパス` | 変換で取り出した画像か、モデルのフォルダーの外から選ばれた画像を、PMX内のパスの位置に書く。書き換えない・外に書かないのは `copy-textures` と同じ |
| `POST /api/copy-textures` | `{ from, to, textures }`（保存前と後のモデルの場所、PMX内のパス）→ `{ copied, existing, missing, failed }`。同じ配置で写す。あるファイルは書き換えず、モデルのフォルダーの外には書かない |
| `POST /api/bridge` | Blenderのアドオンからの形と、つながっているという合図（書式は `app/src/bridge.ts`）。番号を付けて画面へ中継し、画面の返事を返す |
| `GET /api/bridge?id=` | 画面が、その番号の中身を受け取る。返事が済むと消える |
| `/api/skills` | スキル。`GET` で `{ folder, skills }`、`POST { text, overwrite }`（`text` は SKILL.md の中身。代わりに `draft: { name, title, description, body }` も渡せる）で加え、`DELETE ?name=` で消す |
| `/api/recovery` | 落ちたときのための、編集の控え（1つだけ）。`PUT ?path=元の絶対パス` で書き、`GET` で `{ path, name, savedAt }` か null、`GET /api/recovery/file` で中身、`DELETE` で消す。PMXに入らない編集（`noteMaterials`）は `/api/recovery/note`（`POST { text }`、`GET`）に、PMXより先に書く |
| `POST /api/watch` | `{ model, textures, self }` のテクスチャを見張り、書き終わったものから1行1件のJSON（`{ changed: [PMX内のパス], model }`）で知らせる。`self` が true なら、PMX とメタ情報ファイルも見張り、変わると `model` が true になる。接続を閉じるまで続く |
| `GET /api/list?dir=絶対パス` | フォルダーの一覧（省略時はドライブとホーム） |
| `WS /ws` | サーバー→画面 `{ id, method, params }`、画面→サーバー `{ id, result }` / `{ id, error }`。通知は `{ event, data }` |
| `POST /api/assistant` | `{ agent, text, context, sessionId? }` を選んだエージェントに渡し、経過を1行1件のJSON（session, text, tool, ask, done）で返す。渡す道具は `mcp --panel` のものだけで、保存はさせない |
| `POST /api/assistant/answer` | `{ id, allow }`。ask（編集画面の外に触れる許可の確認）への、人間の答え |
| `POST /api/agent` | `{ method, params }` を画面へ中継し、結果を返す |

画面が受け付ける method:

| method | params → result |
| --- | --- |
| `getState` | `{}` → `{ path, name, dirty, revision, counts, selection, view, marks, attachedImages, mirrorEditing, pendingProposal, history }` |
| `open` | `{ path }` → getState と同じ。未保存の編集があれば error |
| `save` | `{ path? }` → `{ path }` |
| `query` | core の `queryItems` の引数 → 結果 |
| `propose` | `{ commands, label, reason?, expectedRevision? }` → `{ status: "applied" \| "pending", proposalId, diff }` |
| `waitProposal` | `{ proposalId, timeoutMs }` → `{ status: "applied" \| "rejected" \| "pending", comment? }` |
| `undo` | `{}` → 直前がAIの編集のときだけ戻す |
| `validate` | `{}` → Issue[] |
| `select` | `{ target, indices }` → 画面の選択を変える |
| `screenshot` | `{ view?, width?, height?, shadingModel?, lighting?, shadows?, of?, sheet?, shots?, focus?, settle? }`（`lighting` は光の名前か `all`、`shots` は撮りたいポーズと表情の並び。形を見るときは `mesh`、`paint`、`alone`、`shading`、`wireframe` も）→ `{ mimeType, base64, note? }` |
| `inspectMesh` | `{ where?, checks?, places?, numbers? }` → 範囲の要約と、見つけた問題の場所と番号 |
| `uvMap` | `{ where?, checks?, … }` → UVをテクスチャに重ねた図（`screenshot` と同じ形） |
| `physicsTest` | runPhysicsTest の options → PhysicsReport |
| `bakePose` | `{ match?, preset?, bones?, label?, reason?, dryRun? }` → `propose` と同じ形に、合わせた角度と長さを足したもの |
| `makeMorph` | `{ name, nameEn?, panel?, preset?, bones?, morphs?, asVertex?, label?, reason?, dryRun? }` → `propose` と同じ形に、できたモーフ（`made`）と入れられなかったもの（`lost`）を足したもの。姿を省くと、画面の姿から作る |
| `poseTest` | `{ only?, shots? }` → PoseReport。`shots` の書き方は `screenshot` と同じ |
| `runScript` | `{ code, label?, reason?, dryRun?, timeoutMs? }` → `{ status: "unchanged" \| "dryRun" \| "applied" \| "pending", result, logs?, newWarnings?, proposalId?, diff? }` |
| `openReference` | `{ path }` → お手本モデルを開く |
| `attachments` | `{}` → `{ images: [{ mimeType, base64 }] }`。利用者が依頼に添えた画面の画像 |
| `texture` | `{ index, maxSize? }` → `{ path, width, height, mimeType, base64 }` |
| `waitForRequest` | `{ timeoutMs }` → `{ request: { id, text, selection, view, marks, images } \| null }` |
| `replyRequest` | `{ id, text, done }` → `{}` |
| `draftSkill` | `{ name, title, description, body }` → `{}`。スキルの下書きを「AI」の欄に出す |

### 「AI」の欄のエージェント

1. 選べるものと探し方は `server/src/agents.ts` の一覧に書く。足すときは、ACPに対応していれば、ここに1行足すだけでよい。
2. Claude Code（`claude -p`）と Codex（`codex exec`）は、`assistant.ts` が1回ごとに起動する。自分の道具を外せるので、ACPより囲いが固い。Codex には利用者の設定を読ませず、モデルの選択だけを引き継ぐ。
3. そのほかは、`acp.ts` が Agent Client Protocol で話す。最後に使った1つは、会話を続けるために動かしたままにする。
4. 許可の確認には、編集画面の道具だと確かに言えるものだけ自動で答える。名前が紛らわしいものは人間に聞く。「ずっと許可」は選ばない（相手の設定に残るため）。

### AIに伝える注目箇所

1. 3Dビューで指した所は `Mark`（render/src/types.ts）。画面の画素から材質の番号と奥行きを読み、見えている頂点に直す。画像ではなくモデルの番号で持つので、姿勢が変わっても、編集しても同じ所を指す。
2. AIに渡す言葉と番号は `app/src/focus.ts` だけで作る。範囲の頂点は数だけを書き、番号はスクリプトの `marks` で渡す。
3. 画像は文に載せず、道具（`view_attachments`）で取りに来てもらう。画像の渡し方がエージェントごとに違うため。
4. 依頼の途中のAIには、その依頼に添えたものだけを見せる。利用者が外した選択と視点は、`getState` にも出さない。

### AIのスクリプト

1. `app/src/script.ts` が、1回ごとに新しいワーカー（`sandbox.ts`）を作り、モデルの写しを渡して動かし、終わるか時間切れで捨てる。
2. 囲いは、`server.ts` がワーカーのファイルにだけ付ける CSP（`default-src 'none'; script-src 'unsafe-eval'`）。画面の CSP はゆるめない。ワーカーは始めに通信が止まることを確かめ、止まらなければ動かない（`npm run dev` では、このため使えない）。
3. ワーカーの中の JavaScript は信用しない。戻ってきたモデルは `sealModel` が、項目、長さ、数値、番号の範囲まで確かめ、変わっていない要素を元の参照に戻す。新しいエラーが増えるものは断る。
4. 承認を待つ間に人が編集したときは、重ならなければ両方を残し、重なるか番号がずれるときは断って、もう一度動かしてもらう。

### スキル

1. スキルは、AIへの手順書。書式は公開の [Agent Skills](https://agentskills.io) に合わせ、標準のものはリポジトリの `skills/`、利用者のものは `~/.pmxforge/skills/` に置く。書く人向けの説明は [skills.md](skills.md)。
2. 書くのは、順番、判断の基準、確かめ方だけ。答えが計算で決まるものは、道具（`core/src/builtin/`）にする。
3. 「AI」の欄からは、本文を依頼の文に入れて送る（`app/src/text.ts` の `skillRequest`）。相手のスキル対応には頼らない。会話の欄には、本文を出さない。
4. ほかのAIには、MCP の `list_skills` と `read_skill` で渡す。モデルに触れないので、画面へは中継せず、MCPのプロセスが自分でファイルを読む。
5. 利用者のスキルは、画面で中身を見て有効にするまで使えない。有効にした名前は、設定の `skills-on` に入る。書式の確認は `server/src/skills.ts` だけに書く。
6. うまくいった仕事をスキルにするときは、同じ会話の AI に下書きを頼む（`app/src/skills.ts` の `askSkillDraft`）。経緯を知っているのは、その AI だけなので。よい手順書の書き方は、道具 `draft_skill` の説明だけに書く。文で「スキルにして」と頼まれても、MCP でつないだ AI でも、同じように書ける。
7. 下書きは画面の状態（`skillDraft`）に置くだけで、ファイルに書くのは利用者が中身を見て保存したとき。だから、保存したらそのまま有効にする。

### 道具とプラグイン

1. 形と動かし方は `core/src/plugin.ts`、標準の道具は `core/src/builtin/`。書く人向けの説明は [plugins.md](plugins.md)。公開した形なので、前からあるプラグインが動かなくなる変えかたをしない。やむを得ないときだけ `pluginApi` を上げる。
2. 道具は、写しを書き換えて説明を残すだけ。画面、試し表示、履歴、AIへの公開は、道具の説明（`ToolInfo`）から作る。標準の道具だけの特別な画面は作らない。
3. 標準の道具はその場で動かし、加えたプラグインは必ずAIのスクリプトと同じ囲いで動かす。結果はどちらも `replaceWith` で1つのコマンドになる。CLI には囲いがないので、加えたプラグインを断る。
4. 標準の道具も、「移植」の2つと「部品」のほかは、頂点の位置と面を変えない。ウェイトは、ボーンを足すのに伴う自動の付け替えと、番号で指定した所や継ぎ目だけを周りに合わせる `mend-weights` だけで、手で塗る機能は作らない。頂点、辺、面を選んで直す画面は作らない。画面が複雑になるのを避けるため（オーナーの決定）。頭や骨のような、まとまった単位で形が変わる操作はよい。今あるのは、ポーズの「今の形をモデルに反映」と、下の「移植」と「部品」。AIには、下の「形を扱うAIの道具」がある。

### 形を扱うAIの道具

1. 中身は `core/src/geometry/`。どの頂点と面か（`select.ts`）、何がおかしいか（`problems.ts`）、どう直すか（`edit.ts`）に分け、範囲の書き方は、調べる・撮る・直すで同じものを使う。
2. 直すのは、編集コマンド `editMesh` の1つだけ。`propose_edit`、スクリプトの `apply`、CLI の `apply` で同じ書き方になる。AIに見せる説明は `help.ts` だけに書き、`get_schema` の `mesh` で渡す。
3. 同じ位置の頂点（UVや法線のために分けたもの）は、いつも一緒に動かす。動かすと継ぎ目が開くため。
4. 形を変えても、法線は計算し直さず、面の傾きが変わった分だけ回す。手で整えた法線（顔など）を壊さないため。作り直すのは、頼まれたときだけ。
5. 頂点と面が増減したら、モーフ、SDEF、材質の面数も合わせる。ソフトボディのあるモデルでは断る。
6. 点検の種類には、直すべきもの（warning）と、作りによってはわざとのもの（info）がある。どちらかの判断は、スキル `check-surface` に書く。
7. 角度は、AIが書く `editMesh` だけ度。

### 移植（頭部の挿げ替えと、部品の取り込み）

1. 部品を加える・除く計算は `core/src/transplant.ts`、面を高さで切るのは `boundary.ts`、切り口をつなぐのは `seam.ts`。道具は `builtin/swap-head.ts` と `builtin/take-parts.ts`。
2. どこが頭かは、つながった面のまとまりごとに、ボーンのウェイトで決める。材質の名前では決めない。首は、首の軸を囲む輪のうち内側のもので切る。のどの管や襟を首と間違えないように、切ったあとに、下の側が体までつながるかを確かめる。
3. 体の側の切り口は動かさない。頭の側を、体の輪に合わせて、離れるほど弱く動かす。輪の点の数が違えば、両方の辺に点を足す。点を足すと、UV、ウェイト、モーフも間の値になる。
4. 体の標準ボーンは、名前でモデルのものにまとめる。標準でないボーンは、名前と位置が同じときだけまとめる。残りは加え、名前が重なれば番号を付ける。
5. core は、画像にもポーズにも触れない。画像の置き場所と色、体つき合わせ（`matchBody`）は、`ToolContext.host` を通して、道具を動かす側が渡す。加えたプラグインには渡さない。
6. お手本の画像は、試し表示と未決の変更案のあいだ、メモリーに置いて見せる（`app/src/borrowed.ts`）。ファイルに書くのは、その画像を使うモデルになってから。保存の前にも、書き終わったかを確かめる。元に戻しても、書いた画像は消さない。

### 部品（材質の単位の操作）

1. 計算は `core/src/parts.ts`、道具は `builtin/parts.ts`。選ぶのは材質だけ。材質の中の一部を扱いたいときは、先に「材質を分ける」を使う。
2. 部品と一緒に動かす・写す・消すボーンと剛体は、どれも `transplant.ts` の `ownedBones` と `ownedBodies` で決める。ほかの材質も使うものと、体の標準ボーンは含まない。
3. ほかの材質と共有する頂点は、動かす前に切り離す。相手の形を変えないため。
4. 反対側の相手は `mirror.ts` の組で探す。いなければ、中央から離れた、その部品だけのボーンに限って作る。
5. 材質の数が変わるときは `arrangeMaterials` を通す。材質モーフを、新しい材質にも効かせるため。新しい材質は元のすぐ後ろに置き、半透明の重なり順を保つ。

### ポーズ

1. ポーズは画面だけの状態で、`PmxModel` にも保存の対象にも入れない。`EditorState.pose` が今のポーズ、`posing` がポーズを付けている最中か。最中でなくても、ポーズは当たったままにする。
2. 当てるのは `Stage` だけ。モーションを当てているあいだはモーションが、外しているあいだはポーズが姿勢を決める。両方は重ねない。「揺らす」と物理は、どちらの上にも重なる。
3. ポーズの変更は `changePose`（1回で決まるもの）か、`dragPose` と `endPose`（続けて変えるもの）を通す。`undoScope` に関わらず履歴に入れる。入れないと、ポーズを戻すつもりの操作で、モデルの編集が戻ってしまう。
4. ボーンの番号は、編集しているモデルのもの。編集で番号がずれたら `followPose` で付け替える。変更案や道具の結果を見せているあいだは、そのモデルの番号に直して `Stage` に渡す。
5. 取っ手がポーズ用になるのは、ボーンの一覧を見ているあいだだけ。ほかの対象では、曲げた形のままふだんの編集ができる。
6. ボーンの大きさは、姿勢の行列に掛けない。初期の形のほうを `shapeModel` で変え、その上で姿勢を当てる。だから曲げてもゆがまず、`boneWorldMatrices` は回転と移動だけのままで、IK、付与、物理は大きさを知らなくてよい。変えたあとのボーン・剛体・ジョイントは `ModelRuntime.shaped` にあり、補助表示はこちらを見る。
   - a. 倍率はボーンのローカル軸（`core` の `boneAxes`）に掛け、子に伝わる。付与で回るボーン（足Dなど）は、付与の元の大きさも受け取る。頂点が付いているのは、そちらのことが多いため。
   - b. IK のボーンは、届く先の動いた分だけ一緒に動かす。
7. `bakePose` の結果は、ポーズなしで表示したときに、反映する前と同じに見えること。頂点の動かし方は、シェーダー（`render/src/shaders.ts` の `skin`）と `bake.ts` の2か所にあるので、必ず一緒に直す。動いていないボーンだけの頂点と項目は、値を1ビットも変えない。
8. 反映は `applyPosed` で、モデルの編集とポーズを初めに戻すことを、1つの履歴にする。
   - a. `makeMorph` の結果は、強さ1で、作ったときと同じに見えること（ボーンの大きさと、`asVertex` のときの材質の変化は除く）。回転と材質を重ねる順は `morphs.ts` と `skeleton.ts` に合わせてあるので、一緒に直す。
   - b. モーフを作っても、画面のポーズと表情は残す。強さは履歴に入らず、消すと混ぜ直しになるため。
9. 画面と違う姿で撮るときは `Stage.aside` を通す。ポーズ、表情、物理を一時だけ替えて描き、必ず元に戻す。画面の揺れも止まらない。中で待つと、途中の姿が画面に出るので、描くところまでを一度に済ませる。
10. 定番のポーズは `runtime/src/standard-poses.ts` に置く。腕の下がり具合がモデルごとに違うので、角度ではなく向きで決める。足すときは、AIに見せる名前（`server/src/physics.ts` の `poseHelp`）にも足す。足し忘れると型の検査で分かる。
11. ポーズの点検（`runtime/src/pose-test.ts` の `runPoseTest`）は、次の4つを測る。長さの目安は、モデルの高さに対する割合にする。面のつながりと近い面の探し方は `core/src/mesh.ts`。
    - a. split: 初期の姿勢で同じ位置にある頂点が離れる。
    - b. stretch: 辺が大きく伸びる。伸びた辺を切って離れる小さな集まりは、取り残された側（`stray`）とみなす。
    - c. thin: 親子のウェイトが混ざった頂点が、骨の線に近づく。
    - d. through: 初めに重なっていた別々の面の、表と裏が入れ替わる。初めに向かい合っていた面とだけ比べるので、離れた所から来るめり込みは分からない。
12. 物理で揺れる部分は、体と一緒に曲がるだけの姿では重なりを正しく測れないので、through と stretch から除く。つぶして隠してある部品（使うときだけ広げるもの）も除く。

### お手本モデル

1. お手本は、同じシーンに置かず、もう1つの `Stage`（`Viewport`）で見せる。視点は `pairWith` で完全にそろう。横や真上から見ても重ならず、選択、ギズモ、「指す」、影、奥行きの範囲が、お手本に触れることはない。
2. お手本は `EditorState.reference` に置くだけで、編集する口（`applyCommands` や履歴）には渡さない。3Dビューの見え方の設定（シェーディング、光、影、補助表示、物理）は、`editor.ts` の `viewports()` と `besideStage` を通して両方に当てる。設定を足すときも、ここに加える。
3. 差の計算は `core/src/reference.ts`、値を写すのは標準の道具（`builtin/copy.ts`）。位置、向き、番号でつながるものは写さない。番号の意味がモデルごとに違うため。
   - a. どれがどれにあたるかは `core/src/pairs.ts` の `pairRows` だけが決める。画面の対応表、道具、AIへの返事が同じ答えを使う。名前の意味の一覧は `names.ts`。似ていないものを無理に組にせず、「写さない」にして人かAIに任せる。付いている所が同じというだけでは決めない（実モデルで試すと、髪と耳、胸とネクタイを組にした）。
   - b. 揺れものは、剛体1つずつではなく、髪の束やスカートのまとまり（`sway-groups.ts`）で組にし、根元から先までの同じ割合の所から写す（`builtin/copy-sway.ts`）。節の数がモデルごとに違うため。
4. 場所の分かるお手本は、PMX、メタ情報、テクスチャのファイルを見張り、変わったら読み直す（`watchReference`）。画面は作り直さず、視点も変えない。編集中のモデルは、利用者の編集を消さないように、テクスチャだけを読み直す。
5. プラグインには、`reference: true` と書いた道具にだけ渡す。大きなモデルを、使わない道具のたびに囲いへ写さないため。
6. 初期の形を合わせる計算は `runtime/src/match-pose.ts` の `matchPose`。合わせるポーズを作り、形を変えるのは `bakePose` に任せる。画面に結び付かない `matchModel(model, reference, parts)` もあり、部品を取り込む前の下ごしらえにも使う。

### ほかの形式の変換

1. 入口は `core/src/convert/index.ts` の `convertModel`。形式ごとの読み手（`vrm.ts`、`xps.ts`）が共通の `Source` にし、姿勢（`pose.ts`）、PMX の組み立て（`rig.ts`）、標準の道具（`add-bones`、`tidy-frames`）の順に通す。形式を足すときは、読み手だけを書く。
2. 座標は読み手が PMX のもの（左手系、-Z 向き、1 メートル = 12.5）に直す。XPS は面の表裏がもともと PMX と同じ向き、VRM は逆。
3. 元の姿勢が T ポーズなら、頂点、法線、モーフ、当たり判定ごと腕を下げる。もう下がっている腕は変えない。
4. 模様が透明で見えない面は除く。MMD の輪郭は、透明な所にも描かれるため。
5. 画面では、変換したものを場所のない（`path` が null の）未保存のモデルとして開く（`convertedSource`）。取り出した画像は保存するまでメモリーに置く。保存先に同じ名前の別の画像があれば、PMX も書かずに断る。保存する前は、編集の控えを取らない。

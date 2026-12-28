/** AIに見せる、editMesh と where の書き方。 */
import { problemKinds } from "./problems.ts";

export const meshHelp = `# 頂点・面・法線・UV・ウェイトの編集
{ op: "editMesh", where, edit, ...項目 }。propose_edit の commands、run_script の apply、pmxforge apply で使える。ミラー編集は加わらないので、左右の両方を where に入れるか、2つ書く。角度はこのコマンドだけ度、長さはPMXの単位。
同じ位置にある頂点（UVや材質の境目で分かれたもの）は、形とウェイトの編集では一緒に変わる。形を変えると、法線は面の傾きが変わった分だけ回る。
# where（書いた条件をすべて満たす頂点。面は、3つの頂点がすべて入るもの。inspect_mesh、screenshot の mesh、view_uv でも同じ）
- all: true / materials: { names: ["服"] } や { match: "髪" } など、材質の選び方 / vertices, faces: [0, 3] か "3-7,12"
- marks: [1] 人が3Dビューで指した①（run_script では使えない）
- bones: { names: ["左ひじ"] }, minWeight: 0.5 そのボーンに合計でこれ以上付く頂点 / morph: "笑い" そのモーフが動かす頂点
- box: { min: [null, 10, null], max: [0, null, null] }（null は限らない）/ sphere: { center, radius } / facing: { direction: [0, 0, -1], withinDegrees: 45 } 法線の向き / uvBox: { min, max }
- found: 検査で見つかる問題の名前（${Object.keys(problemKinds).join(", ")}）
- not: 除く条件（where と同じ形）/ connected: true つながった部分の全体へ広げる / grow: 2 辺をたどって2段広げる（マイナスは縮める）。この2つは最後に効く
# 形
- transform: move [x,y,z], rotateDegrees [x,y,z], scale（数か [x,y,z]）, pivot（省くと選んだ範囲の中心）, falloff（この距離まで、面に沿って周りも弱く動かす）
- push: distance, falloff 法線の向きへふくらませる（マイナスはへこませる）
- smooth: times 5, strength 0.5, keepVolume true でこぼこをならす。開いた縁は縁の中だけでならす
- liftOff: from（下の面の where）, gap, reach, falloff 肌が突き抜ける服などを、下の面から gap だけ離れるまで持ち上げる。めり込んだ所と周りだけが動く
- weld: distance 0, acrossSeams false 同じ頂点を1つにまとめる。distance があれば、離れた頂点も寄せて閉じる。acrossSeams は、UVや法線が違ってもまとめる（絵が崩れることがある）
- subdivide: round 0〜1 面を4つに分ける。round で、角ばった所を丸くする。モーフとウェイトも引き継ぐ
- deleteFaces / separate: name 選んだ面を新しい材質に分ける / duplicateFaces: name, flip, push 選んだ面の写しを新しい材質に作る（flip で裏地になる）/ flipFaces: normals false 表裏を返す。normals: true で法線も逆にする
# 法線
- recalcNormals: sharpDegrees 80, split false, strength 1 面の向きから計算し直す。これより大きく折れた所はならさない。split は、折れ目で頂点を分けて角をくっきりさせる
- repairNormals 長さの違う法線と、0の法線だけを直す / smoothNormals: times 3, strength 0.5 周りとならす
- copyNormals: from, reach, strength いちばん近い面の法線を写す（つなぎ目や、重ねた部品の陰影をそろえる）
- aimNormals: center か direction, strength 中心から外向き、または1つの向きにそろえる（顔や髪の陰影を簡単にする）
# UV（左上が 0,0、下へ行くほど v が増える）
- transformUv: move [u,v], rotateDegrees（＋は時計回り）, scale（数か [u,v]。マイナスで反転）, pivot / fitUv: min, max, keepAspect true 範囲に収める
- wrapUv 絵を変えずに、離れたかたまりを 0〜1 へ戻す / relaxUv: times 20, strength 0.5 縁を留めて、中の伸び縮みをならす
- projectUv: direction（面を見る側の向き。正面なら [0,0,-1]）, up, unitsPerTexture（絵1枚分の長さ。省くとちょうど収まる）まっすぐ貼り直す
# ウェイト（同じ頂点に4本まで。頂点の番号だけで選んでも、境目で開かないよう where に両側を入れる）
- setWeights: bones [{ name, weight }], strength 1, falloff / smoothWeights: times 3, strength 0.5 / copyWeights: from, reach, strength いちばん近い面のウェイトを写す（服を体に合わせるなど）
# 例
[{ "op": "editMesh", "where": { "materials": { "names": ["服"] } }, "edit": "liftOff", "from": { "materials": { "names": ["肌"] } }, "gap": 0.03 }]
[{ "op": "editMesh", "where": { "marks": [1], "grow": 1 }, "edit": "smooth" }, { "op": "editMesh", "where": { "found": "zeroNormal" }, "edit": "repairNormals" }]`;

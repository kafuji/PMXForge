/** 今のポーズと表情から、モーフを作る窓。開いたまま、ポーズや表情を直せる。 */
import type { PmxModel } from "@pmxforge/core";
import { freeName, isRest } from "@pmxforge/runtime";
import type { Pose } from "@pmxforge/runtime";
import { useEffect, useState } from "react";
import { attempt, setMorphOpen, useEditor } from "../editor.ts";
import { createMorph, shownMorphs } from "../pose.ts";
import { FloatingWindow, Select, TextInput } from "./controls.tsx";

export function MorphWindow() {
  return useEditor((s) => s.morphOpen && s.model !== null) && <Body />;
}

const listed = (names: readonly string[]) => names.slice(0, 4).join("、") + (names.length > 4 ? ` ほか${names.length - 4}個` : "");
const poseNames = (model: PmxModel, pose: Pose) => listed([...pose.bones.keys(), ...[...pose.ikOff].filter((i) => !pose.bones.has(i))].map((i) => model.bones[i].name));

function Body() {
  const model = useEditor((s) => s.model)!, pose = useEditor((s) => s.pose), weights = useEditor((s) => s.morphWeights), waiting = useEditor((s) => s.proposal !== null);
  const [typed, setTyped] = useState<string | null>(null), [chosenPanel, setPanel] = useState<number | null>(null), [asVertex, setAsVertex] = useState(false), [skip, setSkip] = useState({ pose: false, faces: false });
  const morphs = shownMorphs(model, weights), posed = !isRest(pose), sized = posed && [...pose.bones.values()].some(({ scale }) => scale.some((v) => v !== 1));
  useEffect(() => { if (!posed && morphs.length === 0) setAsVertex(false); }, [posed, morphs.length]);
  const withPose = posed && !skip.pose, withFaces = morphs.length > 0 && !skip.faces;
  // いちばん強い表情と同じ所に出す
  const strongest = withFaces ? [...morphs].sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))[0][0] : -1, panel = chosenPanel ?? (model.morphs[strongest]?.panel || 4);
  const name = typed ?? freeName(model, "新しいモーフ"), taken = model.morphs.some((m) => m.name === name);
  const make = () => attempt(() => { createMorph({ pose: withPose, faces: withFaces, asVertex }, { name, panel }); setTyped(null); });
  return (
    <FloatingWindow title="ポーズと表情からモーフを作る" className="tool-window morph-window" focus=".body" onClose={() => setMorphOpen(false)}>
      <div className="body" tabIndex={-1}>
        <p className="note">今見えている形を、強さ1のモーフにします。ポーズと表情は、この窓を開いたまま変えられます。</p>
        <fieldset className="choices sources"><legend>入れるもの</legend>
          <label><input type="checkbox" checked={withFaces} disabled={morphs.length === 0} onChange={(e) => setSkip({ ...skip, faces: !e.target.checked })} />表情
            <small>{morphs.length === 0 ? "モーフの一覧で、強さを上げてください" : listed(morphs.map(([i, w]) => `${model.morphs[i].name} ${Number(w.toFixed(2))}`))}</small></label>
          <label><input type="checkbox" checked={withPose} disabled={!posed} onChange={(e) => setSkip({ ...skip, pose: !e.target.checked })} />ポーズ
            <small>{posed ? poseNames(model, pose) : "まだ付けていません"}</small></label>
        </fieldset>
        <div className="field"><span className="label">名前</span><div className="value"><TextInput label="モーフの名前" value={name} onCommit={setTyped} /></div></div>
        <div className="field"><span className="label">パネル</span><div className="value"><Select label="パネル" value={panel} options={[[1, "眉"], [2, "目"], [3, "口"], [4, "その他"], [0, "非表示"]]} onChange={setPanel} /></div></div>
        <div className="field"><span className="label">作り方</span><div className="value"><Select label="作り方" value={asVertex ? 1 : 0} options={[[0, "元の種類のまま"], [1, "頂点モーフにする"]]} onChange={(v) => setAsVertex(v === 1)} /></div></div>
        <p className="note">{asVertex ? "ボーンの大きさも入ります。途中の強さでは、頂点がまっすぐ動きます。材質の変化は入りません。" : "ポーズはボーンモーフに、同じ種類の表情は1つのモーフになります。種類が混ざるときは、グループモーフにまとめます。"}</p>
        {taken && <p className="bad" role="alert">モーフ「{name}」は、もうあります</p>}
        {sized && withPose && !asVertex && <p className="warning">ボーンの大きさは入りません。入れるには「頂点モーフにする」を選んでください</p>}
        {waiting && <p className="warning">AIの変更案を承認するか却下すると、作れます</p>}
      </div>
      <footer><span className="spacer" /><button type="button" className="primary" disabled={!(withPose || withFaces) || taken || name === "" || waiting} onClick={make}>モーフを作る</button></footer>
    </FloatingWindow>
  );
}

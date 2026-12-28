/** ポーズを付ける窓。開いているあいだは、3Dビューでボーンをつかむと、初期位置ではなくポーズが変わる。 */
import { BoneFlag } from "@pmxforge/core";
import type { Vec3 } from "@pmxforge/core";
import { isRest, restBone } from "@pmxforge/runtime";
import { useMemo } from "react";
import { command, runCommand, withKey } from "../commands.ts";
import { endPose, setPosing, setTab, useEditor } from "../editor.ts";
import { ikBones, obstacles, setChosen, switchIk } from "../pose.ts";
import { FloatingWindow, IconButton, Toggle } from "./controls.tsx";
import { Turn, Vec } from "./structs.tsx";

export function PoseWindow() {
  return useEditor((s) => s.posing && s.model !== null) && <Body />;
}

function Body() {
  const model = useEditor((s) => s.model)!, pose = useEditor((s) => s.pose), selection = useEditor((s) => s.selection), physics = useEditor((s) => s.physics), away = useEditor((s) => s.tab !== "bones");
  const indices = selection?.target === "bones" ? selection.indices : [], [first] = indices, bone = model.bones[first], now = pose.bones.get(first) ?? restBone;
  const iks = useMemo(() => ikBones(model), [model.bones]), stuck = obstacles(model, pose, indices, physics), can = (flag: number) => indices.some((i) => model.bones[i].flags & flag);
  const names = (list: readonly number[]) => `「${model.bones[list[0]].name}」${list.length > 1 ? `など${list.length}個` : ""}`;
  return (
    <FloatingWindow title="ポーズ" className="pose-window" focus=".body" onClose={() => setPosing(false)}>
      <div className="body" tabIndex={-1}>
        {away ? <div className="shading-note"><p className="note">ボーン以外を編集しています。付けたポーズはそのままです。</p><button type="button" onClick={() => setTab("bones")}>ポーズに戻る</button></div>
          : !bone ? <p className="note">動かしたいボーンか、体の上を押してください。取っ手か {withKey("transform.rotate")}、{withKey("transform.translate")}、{withKey("transform.scale")}で動かします。</p>
          : <section aria-label="選んだボーン">
            <h3>{bone.name}{indices.length > 1 && ` ほか${indices.length - 1}個`}</h3>
            {can(BoneFlag.Rotatable) && <div className="field"><span className="label">回転</span><div className="value"><Turn label="ポーズの回転" value={now.rotation} end={endPose} onChange={(rotation, live) => setChosen({ rotation }, live)} /></div></div>}
            {can(BoneFlag.Movable) && <div className="field"><span className="label">移動</span><div className="value"><Vec label="ポーズの移動" value={now.translation} step={0.1} end={endPose} onChange={(t, live) => setChosen({ translation: t as unknown as Vec3 }, live)} /></div></div>}
            <div className="field"><span className="label">大きさ</span><div className="value"><Vec label="ボーンの大きさ" value={now.scale} step={0.05} end={endPose} onChange={(s, live) => setChosen({ scale: s as unknown as Vec3 }, live)} /></div></div>
            <Toggle label="大きさを子のボーンにも伝える" value={!now.alone} onChange={(on) => setChosen({ alone: !on }, false)} />
            {stuck.iks.length > 0 && <div className="shading-note"><p className="note">IK{names(stuck.iks)}で動くため、回しても形が変わりません。</p><button type="button" onClick={() => switchIk(stuck.iks, false)}>IKを切る</button></div>}
            {stuck.physics.length > 0 && <div className="shading-note"><p className="note">{names(stuck.physics)}は、物理で動いています。</p><button type="button" onClick={() => runCommand(command("physics.toggle"))}>物理を止める</button></div>}
            <div className="buttons">
              <button type="button" title={withKey("pose.clearRotation")} onClick={() => runCommand(command("pose.clearRotation"))}>回転を戻す</button>
              {can(BoneFlag.Movable) && <button type="button" title={withKey("pose.clearTranslation")} onClick={() => runCommand(command("pose.clearTranslation"))}>移動を戻す</button>}
              <button type="button" title={withKey("pose.clearScale")} onClick={() => runCommand(command("pose.clearScale"))}>大きさを戻す</button>
            </div>
          </section>}
        {iks.length > 0 && <details open><summary>IK</summary>
          <div className="iks">{iks.map((i) => <Toggle key={i} label={model.bones[i].name} value={!pose.ikOff.has(i)} onChange={(on) => switchIk([i], on)} />)}</div></details>}
      </div>
      <div className="bake"><button type="button" disabled={isRest(pose)} title="見えている形に合わせて、頂点・ボーン・剛体・ジョイント・モーフを書き換え、ポーズを初めに戻す" onClick={() => runCommand(command("pose.bake"))}>今の形をモデルに反映</button>
        <button type="button" disabled={isRest(pose)} title="ポーズをボーンモーフにする。表情と合わせることもできる" onClick={() => runCommand(command("morph.make"))}>ポーズからモーフを作る…</button></div>
      <footer>
        <button type="button" onClick={() => runCommand(command("pose.open"))}>開く…</button>
        <button type="button" disabled={isRest(pose)} title="VPDに保存する。表情の強さも入る（MMDは表情を読まない）" onClick={() => runCommand(command("pose.save"))}>保存…</button>
        <span className="spacer" />
        <IconButton icon="mirror" label="ポーズの左右を入れ替える" disabled={isRest(pose)} onClick={() => runCommand(command("pose.flip"))} />
        <button type="button" disabled={isRest(pose)} onClick={() => runCommand(command("pose.reset"))}>すべて戻す</button>
      </footer>
    </FloatingWindow>
  );
}

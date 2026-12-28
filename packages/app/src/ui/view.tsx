import { appName, collectionLabels } from "@pmxforge/core";
import { isLight, rgb } from "@pmxforge/render";
import type { GizmoMode, Overlay, ViewAxes, ViewName } from "@pmxforge/render";
import { isRest, shakeKinds, shakes } from "@pmxforge/runtime";
import { useEffect, useRef, useState } from "react";
import { command, keysOf, runCommand, shadingNow, withKey } from "../commands.ts";
import {
  attempt, clearMotion, isStandardLight, lightLabel, openDropped, openPath, openPie, recentFiles, resetPhysics, seekMotion, setDialog, setGizmo, setMotionOn, setPhysics, setPlaying, setView, shake, stage, startStage, toggleOverlay, useEditor,
} from "../editor.ts";
import { showKey } from "../keys.ts";
import { serverAvailable } from "../server.ts";
import { AreaHeader } from "./areas.tsx";
import { IconButton, Popover } from "./controls.tsx";
import { Icon } from "./icons.tsx";
import type { IconName } from "./icons.tsx";
import { useMaterialDrop } from "./image-drop.tsx";
import { MenuBar, MenuList } from "./menus.tsx";
import { ReferenceView } from "./reference.tsx";
import type { MenuItem } from "./menus.tsx";

const shadings = (["mmd", "revivr", "texture", "solid", "normals", "zebra", "facing", "xray", "wireframe"] as const).map((s) => `shading.${s}`);
const shakeItems = shakeKinds.map((kind) => `shake.${kind}`);
const menus: readonly (readonly [string, () => readonly MenuItem[]])[] = [
  ["ビュー", () => ["view.front", "view.back", "view.right", "view.left", "view.top", "view.bottom", "view.opposite", null, "view.projection", "view.selected", "view.all", "view.clip", "view.background", null, "show.shadows", "light.open", "light.spin", "light.compare", "light.reset", null, "reference.open", "reference.compare", "reference.close", null, "show.bones", "show.rigidBodies", "show.joints", "show.wireframe", "show.normals", "show.grid"]],
  ["選択", () => ["select.toggle", "select.all", "select.none", "select.invert", "select.box", null, "pick.bones", "pick.rigidBodies", "pick.joints", "pick.materials", null, "select.related", "select.linked", "select.joints", "select.bodies", "select.bones"]],
  ["操作", () => ["transform.translate", "transform.rotate", "transform.scale", "tool.space", "tool.mirror", null, "edit.duplicate", "edit.mirror", "edit.addPhysics", "edit.merge", "edit.rename", null, "hide.selected", "hide.others", "hide.none", null, "ai.ask", "ai.point", "ai.shot", null, "edit.delete"]],
  ["物理", () => ["physics.toggle", "physics.shake", "physics.reset", "physics.test", "physics.settings", null, ...shakeItems, null, "motion.toggle", "physics.play", "motion.open", "motion.clear"]],
  ["ポーズ", () => ["pose.toggle", null, "pose.clearRotation", "pose.clearTranslation", "pose.clearScale", "pose.reset", null, "pose.bake", "morph.make", null, "pose.flip", "pose.match", "pose.fromMotion", null, "pose.sheet", "morph.sheet", null, "pose.open", "pose.save"]],
];

const overlays: [Overlay, string, IconName][] = [
  ["bones", "ボーン", "bones"], ["rigidBodies", "剛体", "rigidBodies"], ["joints", "ジョイント", "joints"], ["wireframe", "ワイヤー", "wireframe"], ["grid", "床の格子", "grid"],
];
const gizmos: [GizmoMode, IconName][] = [["none", "cursor"], ["translate", "move"], ["rotate", "rotate"], ["scale", "scale"], ["all", "transform"]];
const viewNames: Record<ViewName, string> = { front: "フロント", back: "バック", left: "ライト", right: "レフト", top: "トップ", bottom: "ボトム", "three-quarter": "" };

export function ViewArea() {
  const box = useRef<HTMLDivElement>(null), dropped = useMaterialDrop();
  const shown = useEditor((s) => s.overlays), gizmo = useEditor((s) => s.gizmo), space = useEditor((s) => s.gizmoSpace), model = useEditor((s) => s.model), mirror = useEditor((s) => s.mirror), shadows = useEditor((s) => s.shadows);
  const proposal = useEditor((s) => s.proposal), previewing = useEditor((s) => s.previewing), view = useEditor((s) => s.view), transform = useEditor((s) => s.transform);
  const connection = useEditor((s) => s.connection), trial = useEditor((s) => s.trial !== null), pointing = useEditor((s) => s.pointing), posing = useEditor((s) => s.posing && s.tab === "bones");
  const background = useEditor((s) => s.background), theme = useEditor((s) => s.theme);
  const scene = background ? (isLight(rgb(parseInt(background.slice(1), 16))) ? "light" : "dark") : theme;
  useEffect(() => startStage(box.current!), []);
  return (
    <>
      <AreaHeader>
        <MenuBar menus={menus} />
        <span className="view-tools">
          <IconButton icon="mirror" label={withKey("tool.mirror", "ミラー編集: 名前が左右の組になるボーン・剛体・ジョイントを、同時に変える")} text="ミラー" active={mirror} disabled={!model} onClick={() => runCommand(command("tool.mirror"))} />
          <button type="button" className="icon-button" title={withKey("tool.space")} onClick={() => runCommand(command("tool.space"))}><Icon name="axes" /><span>{space === "local" ? "ローカル" : "グローバル"}</span></button>
          <ShadingButton />
          <LightButton />
          <IconButton icon="shadow" label={withKey("show.shadows", "影: 床に落ちる影と、モデル自身に落ちる影")} text="影" active={shadows} disabled={!model} onClick={() => runCommand(command("show.shadows"))} />
          <span className="filters"><span className="caption">表示</span><span className="joined">{overlays.map(([o, label, icon]) => <IconButton key={o} icon={icon} label={`${label}を表示`} active={shown[o]} onClick={() => toggleOverlay(o)} />)}</span>
            <PickButtons /></span>
        </span>
      </AreaHeader>
      <div className="views"><main {...dropped.drop}>
        <div ref={box} className="stage" />
        {model ? <>
          <div className="toolbar">{gizmos.map(([m, icon]) => <IconButton key={m} icon={icon} label={command(`tool.${m}`).label} active={gizmo === m} onClick={() => setGizmo(m)} />)}</div>
          <span className={`view-label on-${scene}`}>{view.view && `${viewNames[view.view]}・`}{view.orthographic ? "平行投影" : "透視投影"}</span>
          <div className="navigation">
            <AxisBalls />
            <IconButton icon="grid" label={withKey("view.projection")} active={view.orthographic} onClick={() => runCommand(command("view.projection"))} />
            <IconButton icon="frame" label={withKey("view.selected")} onClick={() => stage.viewport.frameSelection()} />
            <IconButton icon="eye" label={`視点（${keysOf("pie.view").map(showKey).join(" か ")}）`} onClick={(e) => openPie("view", e.clientX, e.clientY, null)} />
          </div>
          {transform ? <div className="banner transform">{transform}</div>
            : dropped.hint ? <div className="banner">{dropped.hint}</div>
            : pointing ? <div className="banner">AIに伝える所を塗る（離れた所は次の番号になります）</div>
            : posing && !trial && !proposal ? <div className="banner">ポーズ中: ボーンを回しても、PMXは変わりません</div>
            : trial && !proposal ? <div className="banner">道具の結果を試しに表示中。まだ変わっていません</div>
            : proposal && !proposal.broken && <div className="banner">{previewing ? "AIの変更案を表示中" : "変更前を表示中"}: {proposal.label}</div>}
          <Transport />
          {dropped.menu}
        </> : <Welcome />}
        {connection === "replaced" && <div className="banner">別のタブで開かれたため、AIとの接続はそちらに移りました。</div>}
      </main>{model && <ReferenceView scene={scene} />}</div>
    </>
  );
}

/** 「表示」のボタンと同じ並び */
const pickOrder = ["bones", "rigidBodies", "joints", "materials"] as const;
/** 3Dビューで選べる種類。表示とは別に決める */
function PickButtons() {
  const model = useEditor((s) => s.model), pickable = useEditor((s) => s.pickable);
  return <><span className="divider" /><span className="caption" title="3Dビューで押したり囲んだりして選べる種類。何も入れなければ、押したものを選び、囲むと今の一覧の種類を選ぶ">選択</span>
    <span className="joined" role="group" aria-label="3Dビューで選べるもの">{pickOrder.map((t) => <IconButton key={t} icon={t} label={`${collectionLabels[t]}を選べるようにする${pickable.length === 0 ? "（入れると、入れた種類だけを選ぶ）" : ""}`} active={pickable.includes(t)} disabled={!model} onClick={() => runCommand(command(`pick.${t}`))} />)}</span></>;
}

/** 今のシェーディングの名前を出し、押すと一覧から選べるボタン。確認用の表示のあいだは色を付ける */
function ShadingButton() {
  const shading = useEditor((s) => s.shading), id = useEditor(shadingNow), model = useEditor((s) => s.model);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const now = command(id), name = now.label.replace(/^.*: /, ""), close = () => setAnchor(null);
  return <>
    <button type="button" className={`icon-button shading ${shading === "material" ? "" : "active"}`} disabled={!model} aria-haspopup="menu" aria-expanded={anchor !== null}
      title={`シェーディング: ${name}（${keysOf("pie.shading").map(showKey).join(" か ")}）`} onClick={(e) => setAnchor(anchor ? null : e.currentTarget)}>
      <Icon name={now.icon!} /><span>{name}</span><Icon name="down" size={12} />
    </button>
    {anchor && <Popover anchor={anchor} inside={anchor} onClose={close}><MenuList items={[...shadings, null, "shading.swap"]} onDone={close} /></Popover>}
  </>;
}

/** 光の窓を開くボタン。標準でない光のあいだは色を付ける */
function LightButton() {
  const label = useEditor(lightLabel), standard = useEditor(isStandardLight), model = useEditor((s) => s.model);
  return <button type="button" className={`icon-button ${standard ? "" : "active"}`} disabled={!model} title={`光: ${label}`} onClick={() => runCommand(command("light.open"))}><Icon name="sun" /><span>光</span></button>;
}

/** 軸の先の玉。正の向きは名前を付け、負の向きは輪だけにする。PMXのモデルは -Z を向いている */
const balls: readonly { axis: 0 | 1 | 2; sign: 1 | -1; name: string; view: ViewName }[] = [
  { axis: 0, sign: 1, name: "X", view: "left" }, { axis: 0, sign: -1, name: "-X", view: "right" }, { axis: 1, sign: 1, name: "Y", view: "top" },
  { axis: 1, sign: -1, name: "-Y", view: "bottom" }, { axis: 2, sign: 1, name: "Z", view: "back" }, { axis: 2, sign: -1, name: "-Z", view: "front" },
];
/** 視点の軸。玉を押すとその向きから見る。ドラッグで回す。 */
function AxisBalls() {
  const [axes, setAxes] = useState<ViewAxes>([[1, 0, 0], [0, 1, 0], [0, 0, -1]]);
  const drag = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  useEffect(() => { stage.viewport.onAxes = setAxes; stage.viewport.invalidate(); return () => { stage.viewport.onAxes = null; }; }, []);
  const placed = balls.map((b) => { const [x, y, depth] = axes[b.axis]; return { ...b, x: x * b.sign * 31, y: -y * b.sign * 31, depth: depth * b.sign }; }).sort((a, b) => a.depth - b.depth);
  return (
    <svg className="axis-balls" width="84" height="84" viewBox="-42 -42 84 84" role="group" aria-label="視点の向き"
      onPointerDown={(e) => { if (e.button === 0) { drag.current = { x: e.clientX, y: e.clientY, moved: false }; e.currentTarget.setPointerCapture(e.pointerId); } }}
      onPointerMove={(e) => {
        const d = drag.current, dx = e.clientX - (d?.x ?? 0), dy = e.clientY - (d?.y ?? 0);
        if (!d || (!d.moved && Math.hypot(dx, dy) < 3)) return;
        drag.current = { x: e.clientX, y: e.clientY, moved: true };
        stage.viewport.dragView(dx * 3, dy * 3);
      }}
      onPointerUp={(e) => {
        const d = drag.current, { left, top } = e.currentTarget.getBoundingClientRect(), x = e.clientX - left - 42, y = e.clientY - top - 42;
        drag.current = null;
        const hit = d && !d.moved && [...placed].reverse().find((b) => Math.hypot(b.x - x, b.y - y) < 9);
        if (hit) setView(hit.view);
      }} onPointerCancel={() => { drag.current = null; }}>
      <circle className="axis-back" r="41" />
      {placed.map((b) => (
        <g key={b.name} className={`ball axis-${"xyz"[b.axis]}`} opacity={0.62 + b.depth * 0.38}>
          <title>{`${b.name}（${viewNames[b.view]}）`}</title>
          {b.sign > 0 && <line x2={b.x} y2={b.y} />}
          <circle cx={b.x} cy={b.y} r={b.sign > 0 ? 8 : 7} className={b.sign > 0 ? "solid" : "hollow"} />
          {b.sign > 0 && <text x={b.x} y={b.y}>{b.name}</text>}
        </g>
      ))}
    </svg>
  );
}

function Welcome() {
  const loading = useEditor((s) => s.loading), recent = serverAvailable ? recentFiles().slice(0, 8) : [];
  return <div className="welcome">{loading ? <p>{loading} を読み込んでいます</p> : <div className="splash">
    <h2>{appName}</h2><p>PMX、VRM、XPSのファイルを選ぶか、モデルのフォルダーごとここへドロップしてください。</p>
    <button type="button" className="primary" onClick={() => runCommand(command("file.open"))}>ファイルを選ぶ</button>
    {recent.length > 0 && <><h3>最近使ったモデル</h3><ul>{recent.map((path) => <li key={path}><button type="button" title={path} onClick={() => attempt(() => openPath(path))}><Icon name="file" size={14} /><span className="name">{path.split(/[\\/]/).at(-1)}</span></button></li>)}</ul></>}
  </div>}</div>;
}

/** 揺らすボタンと、動きを選ぶボタン。選ぶとすぐに揺らし、次からもその動きを使う */
function ShakeButton() {
  const kind = useEditor((s) => s.shakeKind), [anchor, setAnchor] = useState<HTMLElement | null>(null), close = () => setAnchor(null);
  const { label, help } = shakes[kind];
  return <span className="joined">
    <IconButton icon="shake" className="brief" label={withKey("physics.shake", `揺らす: ${help}`)} text="揺らす" onClick={shake} />
    <button type="button" className="icon-button" title="揺らし方を選ぶ" aria-haspopup="menu" aria-expanded={anchor !== null} onClick={(e) => setAnchor(anchor ? null : e.currentTarget)}><span>{label}</span><Icon name="down" size={12} /></button>
    {anchor && <Popover anchor={anchor} inside={anchor} onClose={close}><MenuList items={shakeItems} onDone={close} /></Popover>}
  </span>;
}

const clock = (t: number) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, "0")}`;
function Transport() {
  const physics = useEditor((s) => s.physics), playing = useEditor((s) => s.playing), motion = useEditor((s) => s.motion), motionOn = useEditor((s) => s.motionOn), posing = useEditor((s) => s.posing), posed = useEditor((s) => !isRest(s.pose));
  const [time, setTime] = useState(0);
  const file = useRef<HTMLInputElement>(null), open = () => (serverAvailable ? setDialog("openMotion") : file.current!.click());
  useEffect(() => {
    let last = 0;
    stage.onTime = () => { const now = performance.now(); if (now - last > 80 || !stage.playing) { last = now; setTime(stage.time); } };
    setTime(stage.time);
    return () => { stage.onTime = null; };
  }, [motion]);
  return (
    <div className="transport">
      <IconButton icon={physics ? "stop" : "play"} label={withKey(motion ? "physics.toggle" : "physics.play", physics ? "物理を止める" : "物理を動かす")} text="物理" active={physics} onClick={() => setPhysics(!physics)} />
      <ShakeButton />
      <IconButton icon="reset" label="物理を初期位置に戻す" disabled={!physics} onClick={resetPhysics} />
      <span className="divider" />
      <span className="joined">
        <IconButton icon="pose" label={withKey("pose.toggle", posing ? "ポーズを終える（付けたポーズは残る）" : "ポーズを付けて確かめる")} text="ポーズ" active={posing} onClick={() => runCommand(command("pose.toggle"))} />
        {posed && <IconButton icon="close" label="付けたポーズをすべて戻す" onClick={() => runCommand(command("pose.reset"))} />}
      </span>
      <span className="divider" />
      {motion ? <IconButton icon="music" label={withKey("motion.toggle", motionOn ? "モーションを外す" : "モーションを当てる")} text="モーション" active={motionOn} onClick={() => setMotionOn(!motionOn)} />
        : <IconButton icon="music" label="モーション（VMD）を開く" text="モーション" onClick={open} />}
      <input ref={file} type="file" accept=".vmd" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) attempt(() => openDropped(new Map([[f.name, f]]))); e.target.value = ""; }} />
      {motion && <span className="playback">
        <IconButton icon={playing ? "pause" : "play"} label={withKey("physics.play", playing ? "モーションを一時停止" : "モーションを再生")} onClick={() => setPlaying(!playing)} />
        <input type="range" className="seek" aria-label="再生位置" min={0} max={motion.duration} step={1 / 30} value={Math.min(time, motion.duration)} onChange={(e) => seekMotion(Number(e.target.value))} />
        <span className="time" title={motion.name}>{clock(time)} / {clock(motion.duration)}</span>
        <IconButton icon="open" label="別のモーション（VMD）を開く" onClick={open} />
        <IconButton icon="close" label="モーションを閉じる" onClick={clearMotion} />
      </span>}
    </div>
  );
}

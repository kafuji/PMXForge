/** 環境設定。動きを見ながら値を変えられるように、開いたまま画面を操作できる窓にする。 */
import { rgb } from "@pmxforge/render";
import { physicsPresets } from "@pmxforge/runtime";
import type { PhysicsSettings } from "@pmxforge/runtime";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { setBackground, setClip, setDisplay, setPhysicsSettings, setPreferences, setTheme, stage, textSizes, uiScales, useEditor } from "../editor.ts";
import type { PreferencesTab } from "../editor.ts";
import { desktop } from "../server.ts";
import { ColorInput, IconButton, Select, toHex, useFocusReturn } from "./controls.tsx";
import { KeyPane } from "./keys.tsx";
import { NumberInput, resolve } from "./number.tsx";

const tabs: readonly (readonly [PreferencesTab, string, () => ReactNode])[] = [["display", "表示", DisplayPane], ["view", "3Dビュー", ViewPane], ["physics", "物理", PhysicsPane], ["keys", "キー割り当て", KeyPane]];

export function Preferences() {
  const tab = useEditor((s) => s.preferences);
  return tab && <Window tab={tab} />;
}

function Window({ tab }: { tab: PreferencesTab }) {
  const box = useRef<HTMLDialogElement>(null), [at, setAt] = useState<{ x: number; y: number } | null>(null);
  useFocusReturn(box);
  useEffect(() => { box.current!.show(); box.current!.querySelector<HTMLElement>("nav .active")!.focus(); }, []);
  // 開いたままほかを操作できるので、フォーカスがこの窓の外にあっても閉じる
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented && !document.querySelector("dialog:modal")) setPreferences(null); };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, []);
  const Pane = tabs.find(([id]) => id === tab)![2];
  return (
    <dialog ref={box} className="preferences" aria-label="環境設定" style={at ? { left: `min(${at.x}px, 100vw - 60px)`, top: `min(${at.y}px, 100vh - 40px)`, right: "auto" } : undefined}>
      <header onPointerDown={(e) => {
        if ((e.target as Element).closest("button")) return;
        const r = box.current!.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top;
        e.currentTarget.setPointerCapture(e.pointerId);
        e.currentTarget.onpointermove = (m) => setAt({ x: Math.max(60 - r.width, m.clientX - dx), y: Math.max(0, m.clientY - dy) });
      }} onLostPointerCapture={(e) => { e.currentTarget.onpointermove = null; }}>
        <h2>環境設定</h2><IconButton icon="close" label="閉じる" onClick={() => setPreferences(null)} />
      </header>
      <div>
        <nav role="tablist" aria-label="設定の種類">{tabs.map(([id, label]) => <button key={id} type="button" role="tab" aria-selected={id === tab} className={id === tab ? "active" : ""} onClick={() => setPreferences(id)}>{label}</button>)}</nav>
        <Pane />
      </div>
    </dialog>
  );
}

function DisplayPane() {
  const uiScale = useEditor((s) => s.uiScale), textSize = useEditor((s) => s.textSize), theme = useEditor((s) => s.theme);
  return (
    <div className="pane">
      {desktop && <Row label="UIスケール" help="文字、ボタン、ギズモなど、画面のすべてをまとめて大きく・小さくします">
        <Select label="UIスケール" value={uiScale} options={uiScales.map((v) => [v, v === 100 ? "100%（標準）" : `${v}%`])} onChange={(v) => setDisplay({ uiScale: v })} />
      </Row>}
      <Row label="文字の大きさ" help="文字と、文字の入る欄や行の高さだけを変えます">
        <Select label="文字の大きさ" value={textSize} options={textSizes.map((v) => [v, v === 12 ? "12（標準）" : String(v)])} onChange={(v) => setDisplay({ textSize: v })} />
      </Row>
      <Row label="明るさ"><Select label="明るさ" value={theme === "dark" ? 0 : 1} options={[[0, "暗い"], [1, "明るい"]]} onChange={(v) => setTheme(v === 0 ? "dark" : "light")} /></Row>
      {!desktop && <p className="note">UIスケールは、ブラウザーの拡大（Ctrl と + ）で変えられます。</p>}
      <div className="actions"><button type="button" disabled={uiScale === 100 && textSize === 12} onClick={() => setDisplay({ uiScale: 100, textSize: 12 })}>大きさを標準に戻す</button></div>
    </div>
  );
}

/** 有効数字3桁。端が切れないよう、手前は切り捨て、奥は切り上げる */
const tidy = (v: number, round: "floor" | "ceil") => { const unit = 10 ** (Math.floor(Math.log10(Math.abs(v) || 1)) - 2); return Number((Math[round](v / unit) * unit).toPrecision(4)); };

const backgrounds = [["#000000", "黒"], ["#808080", "灰"], ["#ffffff", "白"], ["#5b8fb0", "青"]] as const;

function ViewPane() {
  const background = useEditor((s) => s.background);
  return (
    <div className="pane">
      <Row label="背景の色" help="モデルや輪郭線が背景に埋もれて見えにくいときに変えます">
        <span className="backgrounds">
          <button type="button" className={background ? "" : "active"} aria-pressed={!background} title="明るさの設定に合わせた色" onClick={() => setBackground("")}>標準</button>
          {backgrounds.map(([color, name]) => <button key={color} type="button" className={`color ${background === color ? "active" : ""}`} style={{ background: color }} aria-label={name} aria-pressed={background === color} title={name} onClick={() => setBackground(color)} />)}
          <ColorInput label="好きな色を選ぶ" value={background ? rgb(parseInt(background.slice(1), 16)) : null} onChange={(c) => setBackground(toHex(c))} onEnd={() => {}} />
        </span>
      </Row>
      <ClipRows />
    </div>
  );
}

function ClipRows() {
  const clip = useEditor((s) => s.clip), model = useEditor((s) => s.model), [depth, setDepth] = useState(() => stage.viewport.depth);
  // 自動の範囲は、視点とともに変わる
  useEffect(() => { const timer = setInterval(() => setDepth(stage.viewport.depth), 200); return () => clearInterval(timer); }, []);
  if (!model) return <p className="note">モデルを開くと、描く範囲を変えられます。</p>;
  const range = clip ?? { near: tidy(depth.near, "floor"), far: tidy(depth.far, "ceil") };
  const number = (key: "near" | "far", label: string) => (clip
    ? <NumberInput label={label} value={clip[key]} step={0.1} onEnd={() => {}} onChange={(c) => setClip({ ...clip, [key]: resolve(clip[key], c) })} />
    : <output className="reading">{range[key]}</output>);
  const step = depth.step * 80;
  return (
    <>
      <Row label="描く範囲"><Select label="描く範囲" value={clip ? 1 : 0} options={[[0, "自動（モデルに合わせる）"], [1, "手動"]]} onChange={(v) => setClip(v === 0 ? null : range)} /></Row>
      <Row label="手前" help="カメラからこの距離より手前にあるものを描きません（PMXの単位）">{number("near", "手前")}</Row>
      <Row label="奥" help="カメラからこの距離より奥にあるものを描きません（PMXの単位）">{number("far", "奥")}</Row>
      <Row label="奥行きの細かさ" help="画面の中心あたりで、前後を見分けられる最小の差。手前の値を大きくするほど細かくなります"><output className="reading">{`${Number(step.toPrecision(2))}mm（深度 ${depth.bits}ビット）`}</output></Row>
      <p className="note">{clip ? "手動の範囲は視点を動かしても変わりません。モデルが欠けたら自動に戻してください。範囲はモデルのファイルごとに覚えます。" : "モデルの大きさと視点に合わせて、いつも最も細かくなる範囲にします。中を覗くために手前を切りたいときなどは、手動にしてください。"}</p>
    </>
  );
}

const styles = ["mmd", "revivr"] as const;
const styleHelp = {
  mmd: "MMDと同じBulletで、PMXの値をそのまま計算します。",
  revivr: "減衰・可動範囲・「物理演算＋位置合わせ」を、RevivRと同じ読み方で計算します。計算はRevivRのPhysXではなくBulletなので、完全には一致しません。",
};

function PhysicsPane() {
  const settings = useEditor((s) => s.physicsSettings), preset = physicsPresets[settings.style];
  const asPreset = (Object.keys(preset) as (keyof PhysicsSettings)[]).every((key) => settings[key] === preset[key]);
  const number = (key: "iterations" | "gravity", label: string, step: number, integer: boolean, max: number) => (
    <NumberInput label={label} value={settings[key]} step={step} min={integer ? 1 : 0} max={max} integer={integer} onEnd={() => {}}
      onChange={(c) => setPhysicsSettings({ [key]: resolve(settings[key], c) })} />
  );
  return (
    <div className="pane">
      <Row label="動き"><Select label="動き" value={styles.indexOf(settings.style)} options={[[0, "MMD"], [1, "RevivR"]]} onChange={(i) => setPhysicsSettings(physicsPresets[styles[i]])} /></Row>
      <p className="note">{styleHelp[settings.style]}</p>
      <Row label="反復回数" help="1回の計算の中で、ジョイントと接触を解き直す回数。多いほどジョイントが伸びにくくなります（1〜200）">{number("iterations", "反復回数", 1, true, 200)}</Row>
      <Row label="1秒の計算回数" help="多いほどジョイントが伸びにくく、暴れにくくなります。反復回数を増やすより効きます">
        <Select label="1秒の計算回数" value={settings.stepsPerSecond} options={[[60, "60"], [120, "120"], [240, "240"]]} onChange={(stepsPerSecond) => setPhysicsSettings({ stepsPerSecond })} />
      </Row>
      <Row label="重力" help="PMX単位/秒²。MMDは98、RevivRは122.6（地球と同じ9.81m/s²）">{number("gravity", "重力", 1, false, 1000)}</Row>
      <p className="note">物理テストとAIの確認にも、この値を使います。モデルには保存されません。</p>
      <div className="actions"><button type="button" disabled={asPreset} onClick={() => setPhysicsSettings(preset)}>標準の値に戻す</button></div>
    </div>
  );
}

function Row({ label, help, children }: { label: string; help?: string; children: ReactNode }) {
  return <div className="field" title={help}><span className="label">{label}</span><div className="value">{children}</div></div>;
}

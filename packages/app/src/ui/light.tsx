/** 光の窓と、すべての光を並べて比べる窓。設定は画面だけのもので、PMXには保存しない。 */
import { lightAngles, lightPresets, lightVector, maxLights } from "@pmxforge/render";
import type { Vec3 } from "@pmxforge/core";
import type { Light } from "@pmxforge/render";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { command, runCommand } from "../commands.ts";
import {
  addLight, attachLightSheet, attempt, closeLightSheet, compareLights, editLight, isStandardLight, removeLight, removeSavedLight, resetLight, saveLight, saveLightSheet, setLightIndex, setLighting, setLightOpen, setLightSpin, setShading, setShadows,
  setShadingModel, stage, useEditor,
} from "../editor.ts";
import { ColorInput, FloatingWindow, IconButton, Select, Toggle, toHex } from "./controls.tsx";
import { NumberInput, resolve } from "./number.tsx";

export function LightWindow() {
  return useEditor((s) => s.lightOpen && s.model !== null) && <Body />;
}

function Body() {
  const shadows = useEditor((s) => s.shadows), lighting = useEditor((s) => s.lighting), name = useEditor((s) => s.lightName), saved = useEditor((s) => s.savedLights), index = useEditor((s) => s.lightIndex), spin = useEditor((s) => s.lightSpin);
  const standard = useEditor(isStandardLight), mmd = useEditor((s) => s.shadingModel === "mmd"), inspecting = useEditor((s) => s.shading !== "material");
  const [saveAs, setSaveAs] = useState<string | null>(null), [, setTick] = useState(0);
  useEffect(() => { stage.viewport.setLightHandles(inspecting ? null : index); return () => stage.viewport.setLightHandles(null); }, [index, inspecting]);
  // 回しているあいだは、向きの表示も追いかける
  useEffect(() => { if (!spin) return; const timer = setInterval(() => setTick((n) => n + 1), 66); return () => clearInterval(timer); }, [spin]);
  const shown = spin ? stage.viewport.lightingNow.lights : lighting.lights, light = shown[index], idle = mmd && index > 0;
  const setSky = (change: Partial<typeof lighting.sky>) => setLighting({ ...lighting, sky: { ...lighting.sky, ...change } });
  const save = () => attempt(() => { saveLight(saveAs!); setSaveAs(null); });
  const preset = (x: (typeof lightPresets)[number]) => (
    <button key={x.name} type="button" className={`chip ${name === x.name ? "active" : ""} ${mmd && x.lighting.lights.length > 1 ? "idle" : ""}`} aria-pressed={name === x.name}
      title={mmd && x.lighting.lights.length > 1 ? "MMD の表示では、灯り1だけが効く" : undefined} onClick={() => setLighting(x.lighting, x.name)}>{x.name}</button>
  );
  return (
    <FloatingWindow title="光" className="light-window" focus=".body" onClose={() => setLightOpen(false)}>
      <div className="body" tabIndex={-1}>
        {inspecting ? <div className="shading-note"><p className="note">確認用の表示では、光は変わりません。</p><button type="button" onClick={() => setShading("material")}>材質の表示にする</button></div>
          : mmd && <div className="shading-note"><p className="note">MMD の表示では、灯り1の向き・色・明るさだけが効きます。</p><button type="button" onClick={() => setShadingModel("revivr")}>RevivR の表示にする</button></div>}
        <div className="chips" role="group" aria-label="光の一覧">{lightPresets.map(preset)}</div>
        {saved.length > 0 && <div className="chips" role="group" aria-label="保存した光">{saved.map((x) => <span key={x.name} className="saved">{preset(x)}<IconButton icon="close" label={`保存した光「${x.name}」を削除`} onClick={() => removeSavedLight(x.name)} /></span>)}</div>}

        <div className="lamps">
          <span className="segments" role="group" aria-label="調整する灯り">{lighting.lights.map((l, i) => <button key={i} type="button" className={`${i === index ? "active" : ""} ${!l.on || (mmd && i > 0) ? "idle" : ""}`} aria-pressed={i === index} onClick={() => setLightIndex(i)}>灯り{i + 1}</button>)}</span>
          <IconButton icon="plus" label={`灯りを足す（${maxLights}灯まで）`} disabled={lighting.lights.length >= maxLights} onClick={addLight} />
          <IconButton icon="trash" label={`灯り${index + 1}を外す`} disabled={lighting.lights.length < 2} onClick={removeLight} />
          <span className="spacer" />
          <Toggle label={light.on ? "点灯" : "消灯"} value={light.on} onChange={(on) => editLight({ on })} />
        </div>
        <section className={`lamp ${idle || !light.on ? "idle" : ""}`} aria-label={`灯り${index + 1}`}>
          <LightBall lights={shown} index={index} />
          <div>
            <Row label="種類"><Select label="種類" value={light.kind === "sun" ? 0 : 1} options={[[0, "平行光"], [1, "点光源"]]} onChange={(v) => editLight({ kind: v ? "point" : "sun" })} /></Row>
            <Row label="左右の向き" help="正面が0で、モデルの左へ回ると増える（度）"><Value label="左右の向き" value={light.yaw} min={-180} max={180} step={5} onChange={(yaw) => editLight({ yaw })} /></Row>
            <Row label="高さの向き" help="真上が90、真下が-90（度）"><Value label="高さの向き" value={light.pitch} min={-90} max={90} step={5} onChange={(pitch) => editLight({ pitch })} /></Row>
            <Row label="色"><ColorInput label="灯りの色" value={light.color} onEnd={() => {}} onChange={(c) => editLight({ color: c as unknown as Vec3 })} /></Row>
          </div>
          <Row label="明るさ" help="標準が1。点光源では、モデルの中心での明るさ"><Slider label="明るさ" value={light.brightness} max={4} onChange={(brightness) => editLight({ brightness })} /></Row>
          {light.kind === "point" && <>
            <Row label="距離" help="モデルの中心から灯りまで。モデルの大きさ（中心から隅まで）が1"><Slider label="距離" value={light.distance} min={0.1} max={5} onChange={(distance) => editLight({ distance })} /></Row>
            <Row label="届く距離" help="灯りから、光が消えるまで。モデルの大きさ（中心から隅まで）が1。灯りの距離の1.2倍より短くはならない"><Slider label="届く距離" value={light.reach} min={0.2} max={12} onChange={(reach) => editLight({ reach })} /></Row>
          </>}
        </section>
        <section className={`sky ${mmd ? "idle" : ""}`} aria-label="周りの光">
          <Row label="周りの光" help="向きのない光と、周りの景色の映り込み。標準が1"><ColorInput label="周りの光の色" value={lighting.sky.color} onEnd={() => {}} onChange={(c) => setSky({ color: c as unknown as Vec3 })} /><Slider label="周りの光の明るさ" value={lighting.sky.brightness} max={4} onChange={(brightness) => setSky({ brightness })} /></Row>
        </section>
        <p className="note">3Dビューに出ている番号の玉も、つかんで動かせます。光の設定は PMX には保存されません。</p>
        {saveAs !== null && <form className="save-as" onSubmit={(e) => { e.preventDefault(); save(); }}>
          <input autoFocus className="text" aria-label="光の名前" placeholder="光の名前" value={saveAs} onChange={(e) => setSaveAs(e.target.value)} />
          <button type="submit" className="primary" disabled={!saveAs.trim()}>保存</button><button type="button" onClick={() => setSaveAs(null)}>やめる</button></form>}
      </div>
      <footer>
        <Toggle label="光を回す" value={spin} onChange={setLightSpin} />
        <Toggle label="影" value={shadows} onChange={setShadows} />
        <button type="button" onClick={() => runCommand(command("light.compare"))}>並べて比べる…</button>
        <span className="spacer" />
        <button type="button" disabled={saveAs !== null} onClick={() => setSaveAs(saved.some((x) => x.name === name) ? name! : "")}>名前を付けて保存…</button>
        <button type="button" disabled={standard} onClick={resetLight}>標準に戻す</button>
      </footer>
    </FloatingWindow>
  );
}

const Row = (p: { label: string; help?: string; children: ReactNode }) => <div className="field" title={p.help}><span className="label">{p.label}</span><div className="value">{p.children}</div></div>;
interface ValueProps { label: string; value: number; min?: number; max: number; step?: number; onChange: (v: number) => void }
/** 数値の欄では、つまみの範囲より大きい値も入れられる */
function Value({ label, value, min = 0, max, step = 0.1, onChange }: ValueProps) {
  return <NumberInput label={label} value={Math.round(value * 100) / 100} min={min} max={max} step={step} onEnd={() => {}} onChange={(c) => { const next = resolve(value, c); if (Number.isFinite(next)) onChange(Math.min(max, Math.max(min, next))); }} />;
}
function Slider(p: ValueProps) {
  return <span className="slider"><input type="range" aria-label={p.label} min={p.min ?? 0} max={p.max} step={0.05} value={p.value} onChange={(e) => p.onChange(Number(e.target.value))} /><Value {...p} max={100} /></span>;
}

const radius = 54;
/** 灯りの向きを、モデルの正面から見た円に写す。真ん中が正面、中ほどの輪が真横（真上と真下も）、縁が真後ろ */
function toBall(light: Pick<Light, "yaw" | "pitch">): [x: number, y: number] {
  const [x, y, z] = lightVector(light), flat = Math.hypot(x, y), r = Math.acos(Math.max(-1, Math.min(1, -z))) / Math.PI * radius;
  return flat < 1e-6 ? [r, 0] : [x / flat * r, -y / flat * r];
}
function fromBall(x: number, y: number, before: number): { yaw: number; pitch: number } {
  const r = Math.hypot(x, y), angle = Math.min(1, r / radius) * Math.PI, flat = r < 1e-6 ? 0 : Math.sin(angle) / r;
  return lightAngles([x * flat, -y * flat, -Math.cos(angle)], before);
}
function LightBall({ lights, index }: { lights: readonly Light[]; index: number }) {
  const dragging = useRef(false), at = (e: React.PointerEvent<SVGSVGElement>): [number, number] => {
    const r = e.currentTarget.getBoundingClientRect(), scale = 2 * (radius + 8) / r.width;
    return [(e.clientX - r.left - r.width / 2) * scale, (e.clientY - r.top - r.height / 2) * scale];
  };
  const move = (x: number, y: number) => editLight(fromBall(x, y, lights[index].yaw));
  return (
    <svg className="light-ball" viewBox={`${-radius - 8} ${-radius - 8} ${2 * radius + 16} ${2 * radius + 16}`} role="img" aria-label="灯りの向き。数値の欄でも変えられる"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        const [x, y] = at(e), hit = lights.findIndex((l) => { const [a, b] = toBall(l); return Math.hypot(a - x, b - y) < 9; });
        e.currentTarget.setPointerCapture(e.pointerId);
        dragging.current = true;
        if (hit >= 0 && hit !== index) setLightIndex(hit); else if (hit < 0) move(x, y);
      }}
      onPointerMove={(e) => { if (dragging.current) move(...at(e)); }} onLostPointerCapture={() => { dragging.current = false; }}>
      <title>ドラッグで灯りの向きを変える。真ん中が正面、中ほどの輪が真横、縁が真後ろ</title>
      <circle r={radius} className="back" /><circle r={radius / 2} className="side" />
      <text y={-radius / 2}>上</text><text y={radius / 2}>下</text><text>正面</text>
      {lights.map((l, i) => ({ l, i })).sort((a, b) => Number(a.i === index) - Number(b.i === index)).map(({ l, i }) => {
        const [x, y] = toBall(l);
        return <g key={i} className={`${i === index ? "current" : ""} ${l.on ? "" : "off"}`} transform={`translate(${x} ${y})`}><circle r={7.5} fill={toHex(l.color)} /><text>{i + 1}</text></g>;
      })}
    </svg>
  );
}

export function LightSheetWindow() {
  const sheet = useEditor((s) => s.lightSheet), name = useEditor((s) => s.lightName);
  return sheet && (
    <FloatingWindow title={`光の比較（${sheet.shadingModel === "mmd" ? "MMD" : "RevivR"}）`} className="light-sheet" focus=".body" onClose={closeLightSheet}>
      <div className="body" tabIndex={-1}>
        <p className="note">画像を押すと、その光を3Dビューに当てます。{sheet.shadingModel === "mmd" && "複数の灯りの光は、RevivR の表示でだけ比べられます。"}</p>
        <div className="sheet">{sheet.shots.map((x) => <button key={x.name} type="button" className={name === x.name ? "active" : ""} aria-pressed={name === x.name} onClick={() => setLighting(x.lighting, x.name)}><img src={x.url} alt="" /><span>{x.name}</span></button>)}</div>
      </div>
      <footer><button type="button" onClick={() => attempt(compareLights)}>今の視点で撮り直す</button><span className="spacer" />
        <button type="button" onClick={() => attempt(attachLightSheet)}>AIへの依頼に添える</button><button type="button" onClick={saveLightSheet}>画像を保存</button></footer>
    </FloatingWindow>
  );
}

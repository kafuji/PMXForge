/** お手本モデルの画面と、差を見る窓。 */
import { collectionLabels } from "@pmxforge/core";
import type { AngleDifference } from "@pmxforge/core";
import { useEffect, useRef } from "react";
import { command, runCommand } from "../commands.ts";
import { openTool, setReferenceOpen, setTab, startBeside, useEditor } from "../editor.ts";
import type { Reference } from "../editor.ts";
import { poseDifference } from "../reference.ts";
import { FloatingWindow, IconButton } from "./controls.tsx";

/** モデルの右に並ぶ、同じ視点のお手本 */
export function ReferenceView({ scene }: { scene: "dark" | "light" }) {
  const reference = useEditor((s) => s.reference);
  return reference && <Beside key={reference.source.path ?? reference.source.name} reference={reference} scene={scene} />;
}
function Beside({ reference, scene }: { reference: Reference; scene: "dark" | "light" }) {
  const box = useRef<HTMLDivElement>(null);
  // ファイルの更新では、画面を作り直さない（updateReference が中身だけを替える）
  useEffect(() => startBeside(box.current!, reference), [reference.source]);
  return (
    <section className="reference-view" aria-label="お手本モデル">
      <div ref={box} className="stage" />
      <span className={`view-label on-${scene}`} title={reference.source.path ?? undefined}>お手本: {reference.model.info.name || reference.source.name}</span>
      <div className="reference-tools">
        <IconButton icon="properties" label="お手本モデルと比べる" text="比べる" onClick={() => setReferenceOpen(true)} />
        <IconButton icon="close" label={command("reference.close").label} onClick={() => runCommand(command("reference.close"))} />
      </div>
    </section>
  );
}

/** これより小さい差は、目立たせない */
const notable = { angle: 3, ratio: 0.05 };
const copies = [["materials", "copy-materials"], ["rigidBodies", "copy-bodies"], ["joints", "copy-joints"]] as const;

export function ReferenceWindow() {
  const open = useEditor((s) => s.referenceOpen), model = useEditor((s) => s.model), reference = useEditor((s) => s.reference);
  if (!open || !model || !reference) return null;
  const { angles, lengths } = poseDifference(model, reference.model), none = <td className="note">なし</td>;
  const angle = (a: AngleDifference["model"]) => (a ? <td title={`水平から下へ ${a.down.toFixed(1)}°、前へ ${a.front.toFixed(1)}°`}>{a.down.toFixed(1)}°</td> : none);
  return (
    <FloatingWindow title="お手本モデルと比べる" className="reference-window" focus=".body" onClose={() => setReferenceOpen(false)}>
      <div className="body" tabIndex={-1}>
        <p className="note">お手本: {reference.model.info.name || reference.source.name}。お手本は変わりません。</p>
        {angles.length + lengths.length === 0 && <p className="warning">どちらのモデルにも、比べられる標準ボーンがありません</p>}
        {angles.length > 0 && <table>
          <caption>腕の角度（水平から下がる角度）</caption>
          <thead><tr><th scope="col">ボーン</th><th scope="col">モデル</th><th scope="col">お手本</th><th scope="col" title="前後の傾きも含めた、向きの違い">向きの差</th></tr></thead>
          <tbody>{angles.map((x) => <tr key={x.name}><th scope="row">{x.name}</th>{angle(x.model)}{angle(x.reference)}
            {x.between === null ? none : <td className={x.between >= notable.angle ? "differs" : ""}>{x.between.toFixed(1)}°</td>}</tr>)}</tbody>
        </table>}
        {lengths.length > 0 && <table>
          <caption>骨の長さ</caption>
          <thead><tr><th scope="col">場所</th><th scope="col">モデル</th><th scope="col">お手本</th><th scope="col" title="お手本の長さを100%としたもの">お手本比</th></tr></thead>
          <tbody>{lengths.map((x) => <tr key={x.name}><th scope="row">{x.name}</th>{x.model === null ? none : <td>{x.model.toFixed(2)}</td>}{x.reference === null ? none : <td>{x.reference.toFixed(2)}</td>}
            {x.ratio === null ? none : <td className={Math.abs(x.ratio - 1) >= notable.ratio ? "differs" : ""}>{Math.round(x.ratio * 100)}%</td>}</tr>)}</tbody>
        </table>}
      </div>
      <footer>
        <span className="note">値を写す:</span>
        {copies.map(([target, tool]) => <button key={tool} type="button" onClick={() => { setReferenceOpen(false); setTab(target); openTool({ plugin: "standard", tool }); }}>{collectionLabels[target]}…</button>)}
      </footer>
    </FloatingWindow>
  );
}

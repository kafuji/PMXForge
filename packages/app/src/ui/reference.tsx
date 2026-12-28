/** お手本モデルの画面と、差を見る窓。 */
import { collectionLabels } from "@pmxforge/core";
import type { AngleDifference } from "@pmxforge/core";
import type { MatchPart } from "@pmxforge/runtime";
import { useEffect, useRef, useState } from "react";
import { command, runCommand } from "../commands.ts";
import { attempt, openTool, setReferenceOpen, setTab, startBeside, useEditor } from "../editor.ts";
import type { Reference } from "../editor.ts";
import { matchReference } from "../pose.ts";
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
      <div className="reference-tools take">
        <IconButton icon="pose" label="このモデルの頭を、お手本の頭に挿げ替える" text="頭を挿げ替える…" onClick={() => openTool({ plugin: "standard", tool: "swap-head" })} />
        <IconButton icon="plus" label="お手本の髪や服などを、このモデルに取り込む" text="部品を取り込む…" onClick={() => openTool({ plugin: "standard", tool: "take-parts" })} />
      </div>
    </section>
  );
}

/** これより小さい差は、目立たせない */
const notable = { angle: 3, ratio: 0.05 };
const copies = [["materials", "copy-materials", collectionLabels.materials], ["rigidBodies", "copy-sway", "揺れもの"], ["rigidBodies", "copy-bodies", collectionLabels.rigidBodies], ["joints", "copy-joints", collectionLabels.joints]] as const;

const matches: readonly (readonly [MatchPart, string, string])[] = [
  ["arms", "腕の角度", "肩・腕・ひじ・手首の角度と、手のひらの向き"], ["fingers", "指の角度", "指の曲がり方と開き方"],
  ["legs", "足の角度", "足とひざの角度。立つ高さは変えない"], ["lengths", "骨の長さ", "首、胴、肩幅、腕、足の長さ。太さは変えない"],
];
/** 初期の形をお手本に合わせる */
function Match() {
  const [chosen, choose] = useState<readonly MatchPart[]>(["arms"]);
  const go = (reflect: boolean) => attempt(() => matchReference(matches.map(([part]) => part).filter((part) => chosen.includes(part)), reflect));
  return (
    <fieldset className="match">
      <legend>形をお手本に合わせる</legend>
      <div>{matches.map(([part, label, help]) => <label key={part} title={help}>
        <input type="checkbox" checked={chosen.includes(part)} onChange={(e) => choose(e.target.checked ? [...chosen, part] : chosen.filter((x) => x !== part))} />{label}</label>)}</div>
      <div>
        <button type="button" className="primary" disabled={chosen.length === 0} title="モデルの初期の形を変えます。「元に戻す」で戻せます" onClick={() => go(true)}>合わせてモデルに反映</button>
        <button type="button" disabled={chosen.length === 0} title="ポーズを付けて見るだけです。モデルは変わりません" onClick={() => go(false)}>ポーズだけ付けて見る</button>
      </div>
    </fieldset>
  );
}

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
        {angles.length + lengths.length > 0 && <Match />}
      </div>
      <footer>
        <span className="note">値を写す:</span>
        {copies.map(([target, tool, label]) => <button key={tool} type="button" onClick={() => { setReferenceOpen(false); setTab(target); openTool({ plugin: "standard", tool }); }}>{label}…</button>)}
      </footer>
    </FloatingWindow>
  );
}

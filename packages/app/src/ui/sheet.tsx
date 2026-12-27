/** 光、ポーズ、表情を何通りも撮って、並べて比べる窓。 */
import { attachSheet, attempt, chooseShot, closeSheet, saveSheet, useEditor } from "../editor.ts";
import { FloatingWindow } from "./controls.tsx";

export function SheetWindow() {
  const sheet = useEditor((s) => s.sheet), light = useEditor((s) => s.lightName), chosen = sheet?.kind === "lights" ? light : sheet?.chosen;
  return sheet && (
    <FloatingWindow title={sheet.title} className="sheet-window" focus=".body" onClose={closeSheet}>
      <div className="body" tabIndex={-1}>
        <p className="note">{sheet.note}</p>
        <div className="sheet">{sheet.shots.map((x) => <button key={x.name} type="button" className={chosen === x.name ? "active" : ""} aria-pressed={chosen === x.name} onClick={() => attempt(() => chooseShot(x.name))}><img src={x.url} alt="" /><span>{x.name}</span></button>)}</div>
      </div>
      <footer><button type="button" onClick={() => attempt(sheet.retake)}>{sheet.again}</button><span className="spacer" />
        <button type="button" onClick={() => attempt(attachSheet)}>AIへの依頼に添える</button><button type="button" onClick={saveSheet}>画像を保存</button></footer>
    </FloatingWindow>
  );
}

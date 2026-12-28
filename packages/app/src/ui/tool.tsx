/** 道具の窓。設定の欄は、道具の説明（core の Param）から作る。設定を変えるたびに試し、結果を3Dビューに見せる。 */
import { collectionLabels, defaultParams, getCollection, itemName } from "@pmxforge/core";
import type { Param, ParamValue, ParamValues, PmxModel } from "@pmxforge/core";
import { useEffect, useState } from "react";
import { applyTool, attempt, describeSelection, openTool, setDialog, setTrial, toastDone, useEditor } from "../editor.ts";
import { findTool, missingFor, rememberedParams, rememberParams, tryTool } from "../plugins.ts";
import type { ToolResult } from "../plugins.ts";
import { FloatingWindow, RefAdder, RefPicker, Select, TextInput, Toggle } from "./controls.tsx";
import { Icon } from "./icons.tsx";
import { NumberInput, resolve } from "./number.tsx";

export function ToolWindow() {
  const tool = useEditor((s) => s.tool), model = useEditor((s) => s.model);
  // プラグインを読み直したら、道具も新しいものにする
  useEditor((s) => s.plugins);
  const found = tool && findTool(tool);
  return found && model && <Body key={`${found.plugin}/${found.tool}`} tool={found} model={model} />;
}

type State = { readonly on: PmxModel | null; readonly result: ToolResult | null; readonly error: string | null; readonly busy: boolean };

function Body({ tool, model }: { tool: NonNullable<ReturnType<typeof findTool>>; model: PmxModel }) {
  const { info, entry } = tool, code = entry.code;
  const [params, setParams] = useState<ParamValues>(() => rememberedParams(tool)), [preview, setPreview] = useState(true);
  const [{ on, result, error, busy }, setState] = useState<State>({ on: null, result: null, error: null, busy: true });
  const all = useEditor((s) => s.selection), proposal = useEditor((s) => s.proposal !== null);
  const reference = useEditor((s) => (info.reference ? s.reference?.model ?? null : null)), needsReference = info.reference === true && !reference;
  const selection = info.target ? all : null, missing = missingFor(info, selection);
  const close = () => openTool(null);

  useEffect(() => {
    if (missing) { setState({ on: null, result: null, error: null, busy: false }); setTrial(null); return; }
    const abort = new AbortController();
    setState((s) => ({ ...s, busy: true }));
    // つまんで動かしているあいだは、止まるまで待つ
    const timer = setTimeout(() => {
      tryTool(tool, model, selection, params, abort.signal).then(
        (next) => { if (!abort.signal.aborted) setState({ on: model, result: next, error: null, busy: false }); },
        (e: Error) => { if (!abort.signal.aborted) setState({ on: null, result: null, error: e.message, busy: false }); },
      );
    }, 120);
    return () => { clearTimeout(timer); abort.abort(); };
  }, [model, reference, selection, params, missing, code]);
  useEffect(() => { setTrial(preview && on === model && result?.command ? { model: result.model, select: result.select } : null); }, [preview, result, on, model]);
  useEffect(() => () => setTrial(null), []);

  const ready = !busy && on === model && result?.command != null && !proposal;
  const apply = () => attempt(() => {
    rememberParams(tool, params);
    applyTool(result!.command!, info.label, result!.select);
    close();
    toastDone(`「${info.label}」を適用しました`);
  });
  const names = Object.keys(info.params ?? {});
  return (
    <FloatingWindow title={info.label} className="tool-window" focus=".body" onClose={close}>
      <div className="body" tabIndex={-1}>
        {info.help && <p className="note">{info.help}</p>}
        {needsReference && <button type="button" onClick={() => setDialog("openReference")}>お手本モデルを開く…</button>}
        {info.target && <p className={missing ? "warning" : ""}>{missing ?? (selection?.target === info.target && selection.indices.length > 0 ? `対象: ${describeSelection(selection)}` : `${collectionLabels[info.target]}は選ばれていません`)}</p>}
        {names.map((key) => <ParamField key={key} param={info.params![key]} value={params[key]} model={model} reference={reference} onChange={(value) => setParams((p) => ({ ...p, [key]: value }))} />)}
        {error && <p className="bad" role="alert">{error}</p>}
        {result && !missing && <section className={`result ${busy ? "old" : ""}`} aria-label="結果" aria-busy={busy}>
          {result.notes.length + result.problems.length > 0 && <ul>
            {result.notes.map((n, i) => <li key={i} className={n.level === "warning" ? "warning" : ""}>{n.text}</li>)}
            {result.problems.map((text, i) => <li key={`p${i}`} className="warning">使うと増える問題: {text}</li>)}
          </ul>}
          {result.diff.length > 0 ? <details><summary>変わる所の一覧（{result.diff.length}件）</summary><ul>{result.diff.map((d, i) => <li key={i}>{d}</li>)}</ul></details> : result.notes.length === 0 && <p>変わる所はありません</p>}
        </section>}
        {proposal && <p className="warning">AIの変更案を承認するか却下すると、適用できます</p>}
      </div>
      <footer>
        {names.length > 0 && <button type="button" onClick={() => setParams(defaultParams(info))}>初めの値に戻す</button>}
        <span className="spacer" />
        <span title="適用する前の結果を、3Dビューに見せる"><Toggle label="試しに表示" value={preview} onChange={setPreview} /></span>
        <button type="button" className="primary" disabled={!ready} onClick={apply}>適用</button>
      </footer>
    </FloatingWindow>
  );
}

function ParamField({ param: p, value, model, reference, onChange }: { param: Param; value: ParamValue; model: PmxModel; reference: PmxModel | null; onChange: (value: ParamValue) => void }) {
  if (p.kind === "choices") {
    const chosen = value as readonly string[];
    return (
      <fieldset className="choices" title={p.help}><legend>{p.label}</legend>
        {p.options.map((o) => <label key={o.value}><input type="checkbox" checked={chosen.includes(o.value)} onChange={(e) => onChange(p.options.map((x) => x.value).filter((x) => (x === o.value ? e.target.checked : chosen.includes(x))))} />{o.label}</label>)}
      </fieldset>
    );
  }
  if (p.kind === "items") {
    const from = p.from === "reference" ? reference : model, chosen = value as readonly number[], items = from ? getCollection(from, p.target) : [];
    return (
      <div className="field items" title={p.help}><span className="label">{p.label}</span><div className="value">
        {chosen.filter((i) => i in items).map((i) => <button key={i} type="button" className="chip" title="外す" aria-label={`${itemName(p.target, items[i])} を外す`} onClick={() => onChange(chosen.filter((x) => x !== i))}>{itemName(p.target, items[i]) || "（名前なし）"}<Icon name="close" size={10} /></button>)}
        {from ? <RefAdder model={from} to={p.target} label="選ぶ…" used={chosen} except={(i) => chosen.includes(i)} onAdd={(more) => onChange([...chosen, ...more].sort((a, b) => a - b))} /> : <span className="note">お手本モデルを開くと選べます</span>}
      </div></div>
    );
  }
  const input = () => {
    switch (p.kind) {
      case "number": return <NumberInput label={p.label} value={value as number} step={p.step} min={p.min} max={p.max} integer={p.integer} onEnd={() => {}} onChange={(c) => onChange(resolve(value as number, c))} />;
      case "boolean": return <Toggle label={value ? "する" : "しない"} value={value as boolean} onChange={onChange} />;
      case "text": return <TextInput label={p.label} value={value as string} onCommit={onChange} />;
      case "choice": return <Select label={p.label} value={p.options.findIndex((o) => o.value === value)} options={p.options.map((o, i) => [i, o.label])} onChange={(i) => onChange(p.options[i].value)} />;
      case "item": {
        const from = p.from === "reference" ? reference : model;
        return from ? <RefPicker model={from} to={p.target} label={p.label} value={value as number} none={p.from === "reference" ? "選ばない（同じ名前）" : undefined} onChange={onChange} /> : <span className="note">お手本モデルを開くと選べます</span>;
      }
    }
  };
  return <div className="field" title={p.help}><span className="label">{p.label}</span><div className="value">{input()}</div></div>;
}

import { collectionLabels, csvGroups } from "@pmxforge/core";
import type { CsvTarget } from "@pmxforge/core";
import { useEffect, useRef, useState } from "react";
import { allOf, copyItems, exportCsv } from "../csv.ts";
import { attempt, getState, setCsvDialog, useEditor } from "../editor.ts";
import { store, stored } from "../settings.ts";
import { IconButton, useFocusReturn } from "./controls.tsx";

/** 対象ごとに覚えておく、前回の選び方。off は、外した項目のまとまり */
interface Choice { readonly name: boolean; readonly off: readonly string[] }
const choices = () => stored<Partial<Record<CsvTarget, Choice>>>("csv-fields", {}, (all) => Object.values(all).every((c) => typeof c?.name === "boolean" && Array.isArray(c.off)));

/** 書く項目を選んで、クリップボードかファイルに CSV を書く。 */
export function CsvDialog() {
  const open = useEditor((s) => s.csvDialog), model = useEditor((s) => s.model);
  return open && model && <Body all={open.all} />;
}

function Body(p: { all: boolean }) {
  const box = useRef<HTMLDialogElement>(null);
  useFocusReturn(box);
  const [{ tab: target, selection }] = useState(getState);
  const picked = selection?.target === target ? selection.indices : [], label = collectionLabels[target], groups = csvGroups[target];
  const [all, setAll] = useState(p.all || picked.length === 0), [choice, setChoice] = useState<Choice>(() => choices()[target] ?? { name: true, off: [] });
  const wanted = groups.filter(([name]) => !choice.off.includes(name)), indices = all ? allOf(target) : picked;
  const close = () => setCsvDialog(null);
  const run = (write: typeof copyItems) => {
    store("csv-fields", { ...choices(), [target]: choice });
    close();
    // すべて書くときは、項目を絞っていない普通のコピーと同じになる
    attempt(() => write(target, indices, choice.name && choice.off.length === 0 ? null : { name: choice.name, fields: wanted.flatMap(([, fields]) => fields) }));
  };
  useEffect(() => { box.current!.showModal(); box.current!.querySelector<HTMLElement>("footer .primary")!.focus(); }, []);
  return (
    <dialog ref={box} className="csv-dialog" aria-labelledby="csv-title" onClose={close} onKeyDown={(e) => e.stopPropagation()}>
      <header><h2 id="csv-title">{label}の項目を選んで{p.all ? "書き出す" : "コピー"}</h2><IconButton icon="close" label="閉じる" onClick={close} /></header>
      <div className="body">
        <h3>書くもの</h3>
        <span className="segments" role="group" aria-label="書くもの">
          <button type="button" className={all ? "" : "active"} aria-pressed={!all} disabled={picked.length === 0} onClick={() => setAll(false)}>選んだ{label}（{picked.length}）</button>
          <button type="button" className={all ? "active" : ""} aria-pressed={all} onClick={() => setAll(true)}>すべて（{allOf(target).length}）</button>
        </span>
        <h3>項目<span className="spacer" /><button type="button" onClick={() => setChoice({ ...choice, off: [] })}>すべて選ぶ</button><button type="button" onClick={() => setChoice({ ...choice, off: groups.map(([name]) => name) })}>すべて外す</button></h3>
        <div className="fields">{groups.map(([name]) => (
          <label key={name}><input type="checkbox" checked={!choice.off.includes(name)} onChange={(e) => setChoice({ ...choice, off: e.target.checked ? choice.off.filter((x) => x !== name) : [...choice.off, name] })} />{name}</label>
        ))}</div>
        <p className="note">外した項目は空欄になり、貼り付けても変わりません。</p>
        <h3>貼り付ける相手</h3>
        {([[true, "同じ名前の" + label, "名前も書きます。同じ名前がなければ、新しく加えます"], [false, "そのとき選んでいる" + label, "名前は書かず、値だけを、選んでいるもの全部に入れます"]] as const).map(([name, title, help]) => (
          <label key={title} className="choice"><input type="radio" name="csv-name" checked={choice.name === name} onChange={() => setChoice({ ...choice, name })} /><span>{title}<small>{help}</small></span></label>
        ))}
      </div>
      <footer>
        <button type="button" className={p.all ? "primary" : ""} disabled={!choice.name && wanted.length === 0} onClick={() => run(exportCsv)}>ファイルに書き出す…</button>
        <button type="button" className={p.all ? "" : "primary"} disabled={!choice.name && wanted.length === 0} onClick={() => run(copyItems)}>コピー</button>
      </footer>
    </dialog>
  );
}

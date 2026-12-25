/** キー割り当ての確認と変更。環境設定の中に出す。 */
import { useEffect, useMemo, useState } from "react";
import { allCommands, commandForKey, keysOf } from "../commands.ts";
import type { Command } from "../commands.ts";
import { attempt, getState, setKeymap, toast, useEditor } from "../editor.ts";
import { assign } from "../keymap.ts";
import { isAssignable, keyName, showKey } from "../keys.ts";
import { ask } from "../server.ts";
import { fold, IconButton, Toggle } from "./controls.tsx";
import { Icon } from "./icons.tsx";

/** 見出しと、そこに入れる操作の id の先頭 */
const groups: readonly (readonly [string, readonly string[]])[] = [
  ["ファイル", ["file", "texture"]], ["編集と変形", ["edit", "transform"]], ["選択", ["select"]], ["視点", ["view"]], ["隠す・表示する", ["hide", "show", "shading", "light"]], ["ツール", ["tool"]],
  ["プラグイン", ["run"]], ["パイメニュー", ["pie"]], ["物理とモーション", ["physics", "motion"]], ["一覧と情報", ["tab"]], ["画面の配置", ["panel", "area"]], ["アプリとAI", ["search", "ai", "app"]],
];
const fixed: readonly (readonly [string, string])[] = [
  ["クリック", "選択（Ctrlで追加）"], ["左ドラッグ", "範囲選択（Shiftで追加、Ctrlで除外）"], ["中ドラッグ", "パン"], ["右ドラッグ、Alt+左ドラッグ、Shift+中ドラッグ", "回転"],
  ["ホイール", "拡大"], ["右クリック", "選択への操作"], ["変形中に X Y Z", "軸を固定（Shiftを足すと、その軸以外）"], ["変形中に数字", "量を指定"], ["変形中に Enter", "確定"],
  ["Esc", "取り消し、閉じる"], ["一覧で ↑ ↓", "前後を選択（Shiftで追加）"], ["数値欄で ↑ ↓", "増減（Shiftで10倍、Altで10分の1）"],
];

/** 変えようとしているキー。index がキーの数と同じなら追加 */
interface Slot { readonly id: string; readonly index: number }
const setKeys = (id: string, keys: readonly string[]) => setKeymap(assign(allCommands(), getState().keymap, id, keys));
const isChanged = (c: Command) => keysOf(c.id).join("\n") !== (c.keys ?? []).join("\n");

export function KeyPane() {
  const keymap = useEditor((s) => s.keymap), plugins = useEditor((s) => s.plugins);
  const [query, setQuery] = useState(""), [onlyChanged, setOnlyChanged] = useState(false);
  const [waiting, setWaiting] = useState<Slot | null>(null), [clash, setClash] = useState<(Slot & { key: string; owner: Command }) | null>(null);

  const put = ({ id, index }: Slot, key: string) => { setKeys(id, keysOf(id).toSpliced(index, 1, key)); setClash(null); };
  useEffect(() => {
    if (!waiting) return;
    const abort = new AbortController(), options = { signal: abort.signal, capture: true };
    addEventListener("keydown", (e) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.repeat) return;
      if (e.key === "Escape") { setWaiting(null); return; }
      const key = keyName(e), owner = commandForKey(key);
      if (!isAssignable(key)) return;
      setWaiting(null);
      if (owner && owner.id !== waiting.id) setClash({ ...waiting, key, owner });
      else put(waiting, key);
    }, options);
    // 一覧の中のボタンは、それぞれが待つのをやめるか、待つ所を変える
    addEventListener("pointerdown", (e) => { if (!(e.target as Element).closest(".key-list button")) setWaiting(null); }, options);
    addEventListener("blur", () => setWaiting(null), options);
    return () => abort.abort();
  }, [waiting]);
  const wait = (slot: Slot) => { setClash(null); setWaiting(slot); };

  const shown = useMemo(() => {
    const words = fold(query).split(/\s+/).filter(Boolean);
    const match = (c: Command) => (!onlyChanged || isChanged(c)) && words.every((w) => fold(`${c.label} ${keysOf(c.id).map(showKey).join(" ")}`).includes(w));
    return groups.map(([title, prefixes]) => [title, allCommands().filter((c) => prefixes.includes(c.id.split(".")[0]) && match(c))] as const).filter(([, list]) => list.length > 0);
  }, [query, onlyChanged, keymap, plugins]);

  return (
    <div className="pane keys">
      <div className="key-tools">
        <span className="search"><Icon name="search" size={14} /><input placeholder="操作かキーで絞り込み" aria-label="操作かキーで絞り込み" value={query} onChange={(e) => setQuery(e.target.value)} /></span>
        <Toggle label="変えたものだけ" value={onlyChanged} onChange={setOnlyChanged} />
        <button type="button" disabled={Object.keys(keymap).length === 0} onClick={() => attempt(async () => { if (await ask("変えたキー割り当てを、すべて初めの状態に戻しますか？", "戻す")) { setClash(null); setKeymap({}); } })}>すべて戻す</button>
      </div>
      <div className="key-list">
        {shown.map(([title, list]) => (
          <section key={title}><h3>{title}</h3><ul>{list.map((c) => {
            const keys = keysOf(c.id), changed = isChanged(c), waits = waiting?.id === c.id ? waiting.index : -1;
            return (
              <li key={c.id} data-command={c.id} className={changed ? "changed" : ""}>
                <span className="name">{c.label}</span>
                <span className="assigned">
                  {keys.map((k, i) => waits === i ? <Waiting key={k} /> : (
                    <span key={k} className="key">
                      <button type="button" title="押してから、新しいキーを押す" onClick={() => wait({ id: c.id, index: i })}>{showKey(k)}</button>
                      <button type="button" className="remove" title={`${showKey(k)} を外す`} aria-label={`${showKey(k)} を外す`} onClick={() => { setWaiting(null); setClash(null); setKeys(c.id, keys.toSpliced(i, 1)); }}><Icon name="close" size={10} /></button>
                    </span>
                  ))}
                  {waits === keys.length && <Waiting />}
                  <IconButton icon="plus" className="tiny" label="キーを足す" onClick={() => wait({ id: c.id, index: keys.length })} />
                  <IconButton icon="reset" className="tiny" label="この操作を初めの割り当てに戻す" disabled={!changed} onClick={() => {
                    const lost = (c.keys ?? []).map((k) => commandForKey(k)).filter((o) => o && o.id !== c.id);
                    setWaiting(null);
                    setClash(null);
                    setKeys(c.id, c.keys ?? []);
                    if (lost.length > 0) toast(`「${[...new Set(lost.map((o) => o!.label))].join("」「")}」から、キーを戻しました`);
                  }} />
                </span>
                {clash?.id === c.id && <span className="clash">{showKey(clash.key)} は「{clash.owner.label}」が使っています
                  <button type="button" className="primary" onClick={() => put(clash, clash.key)}>こちらに移す</button><button type="button" onClick={() => setClash(null)}>やめる</button></span>}
              </li>
            );
          })}</ul></section>
        ))}
        {shown.length === 0 && <p className="note pad">{onlyChanged && query === "" ? "変えたキーはありません。" : "当てはまる操作はありません。"}</p>}
        {query === "" && !onlyChanged && <section><h3>マウスと、変えられないキー</h3><dl>{fixed.map(([key, text]) => <div key={key}><dt>{key}</dt><dd>{text}</dd></div>)}</dl></section>}
      </div>
    </div>
  );
}

const Waiting = () => <span className="key waiting"><button type="button" autoFocus>キーを押す（Escでやめる）</button></span>;

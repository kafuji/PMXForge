/** 数値の欄。表計算のセルのように、ドラッグで複数の欄を選び、まとめて入力できる。 */
import { tidyFloat } from "@pmxforge/core";
import type { Change } from "@pmxforge/core";
import { useEffect, useId, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { commandForKey, runCommand } from "../commands.ts";
import { editTogether } from "../editor.ts";
import { keyName } from "../keys.ts";

export type NumberAction = { action: NonNullable<Change["action"]>; value: number };
export const resolve = (current: number, c: NumberAction) => (c.action === "set" ? c.value : c.action === "add" ? current + c.value : current * c.value);

const degrees = 180 / Math.PI;
export const showNumber = (v: number, angle = false) => String(angle ? Number((v * degrees).toFixed(3)) : Math.abs(v) < 1e-6 ? 0 : tidyFloat(v));

/** 選んでいない欄に出す、短くした値。全部の桁は、選ぶと出る */
function brief(v: number, angle = false): string {
  if (angle) return `${Number((v * degrees).toFixed(1))}°`;
  const size = Math.abs(v);
  return size < 1e-6 ? "0" : String(Number(size < 0.01 ? v.toPrecision(2) : v.toFixed(3)));
}

/** 「0.5」は置き換え、「*1.2」「/2」「+=0.1」「-=0.1」は今の値を元にした変更。 */
export function parseNumber(text: string, angle = false): NumberAction | null {
  const m = /^\s*(\+=|-=|\*=?|\/=?|)\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*$/i.exec(text.normalize("NFKC"));
  if (!m) return null;
  const n = Number(m[2]), unit = angle ? 1 / degrees : 1;
  switch (m[1][0]) {
    case "*": return { action: "mul", value: n };
    case "/": return n === 0 ? null : { action: "mul", value: 1 / n };
    case "+": return { action: "add", value: n * unit };
    case "-": return { action: "add", value: -n * unit };
    default: return { action: "set", value: n * unit };
  }
}

interface NumberInputProps {
  value: number | null;
  step?: number;
  min?: number;
  max?: number;
  angle?: boolean;
  integer?: boolean;
  prefix?: string;
  label: string;
  /** live: 矢印キーでの増減の途中。終わりには onEnd を呼ぶ */
  onChange: (change: NumberAction, live: boolean) => void;
  onEnd: () => void;
}

// ---- 選んでいる欄 ----

/** active は文字を打つ欄。打っている途中の文字は、選んだすべての欄に出す */
interface Range { ids: readonly string[]; active: string; text: string | null; bad: boolean }
let range: Range | null = null;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
function setRange(next: Range | null): void { range = next; for (const l of listeners) l(); }
const select = (ids: readonly string[], active: string) => setRange({ ids, active, text: null, bad: false });

/** 画面に出ている欄の、今の値と操作 */
const cells = new Map<string, NumberInputProps>();
const boxOf = (id: string) => document.querySelector<HTMLElement>(`[data-cell="${id}"]`)!;
const shownOf = (id: string) => { const { value, angle } = cells.get(id)!; return value === null ? "" : showNumber(value, angle); };
/** 同じパネルにある欄を、並び順に返す */
const cellsNear = (id: string) => [...(boxOf(id).closest(".inspector, .preferences, .light-window, .pose-window, .virtual") ?? document).querySelectorAll<HTMLElement>("[data-cell]")];

/** 起点の欄から指している所までの四角に、かかる欄 */
function cellsBetween(id: string, x: number, y: number): string[] {
  const a = boxOf(id).getBoundingClientRect();
  const left = Math.min(a.left, x), right = Math.max(a.right, x), top = Math.min(a.top, y), bottom = Math.max(a.bottom, y);
  return cellsNear(id).filter((el) => {
    const r = el.getBoundingClientRect();
    return r.left < right && r.right > left && r.top < bottom && r.bottom > top;
  }).map((el) => el.dataset.cell!);
}

/** 欄ごとの変更を、1つの履歴として反映する。 */
function change(ids: readonly string[], actionFor: (id: string, i: number) => NumberAction, live: boolean): void {
  const first = cells.get(ids[0])!;
  const run = () => ids.forEach((id, i) => {
    // IKやモーフの中身は1つの値として書き換わるので、前の欄の結果を画面に反映してから次へ進む
    if (ids.length > 1) flushSync(() => {});
    cells.get(id)!.onChange(actionFor(id, i), live);
  });
  if (!live) first.onEnd();
  if (ids.length > 1) editTogether(`${first.label} ほか${ids.length - 1}項目`, `cells ${ids.join()}`, run);
  else run();
  if (!live) first.onEnd();
}

/** 打った文字を反映する。数値として読めなければ false。 */
function commit(): boolean {
  if (range === null || range.text === null) return true;
  const text = range.text.trim(), ids = range.ids.filter((id) => text !== "" && text !== shownOf(id));
  const actions = ids.map((id) => parseNumber(text, cells.get(id)!.angle));
  if (actions.includes(null)) { setRange({ ...range, bad: true }); return false; }
  select(range.ids, range.active);
  if (ids.length > 0) change(ids, (_, i) => actions[i]!, false);
  return true;
}

/** 矢印キーでの増減。揃っていない値は、それぞれを同じだけ動かす。 */
function nudge(direction: number): void {
  if (!commit()) return;
  flushSync(() => {});
  change(range!.ids, (id) => {
    const p = cells.get(id)!, delta = direction * (p.angle ? 1 / degrees : p.step ?? 0.01);
    if (p.value === null) return { action: "add", value: delta };
    const next = Math.min(p.max ?? Infinity, Math.max(p.min ?? -Infinity, p.value + delta));
    return { action: "set", value: p.integer ? Math.round(next) : Number(next.toPrecision(6)) };
  }, true);
}

/** 選んだ欄を、行は改行、列はタブで区切った文字にする。 */
function copyText(ids: readonly string[]): string {
  let text = "", top = NaN;
  for (const id of ids) {
    const y = boxOf(id).getBoundingClientRect().top;
    text += `${text === "" ? "" : Math.abs(y - top) < 4 ? "\t" : "\n"}${shownOf(id)}`;
    top = y;
  }
  return text;
}
/** 選んだ欄へ順に貼り付ける。1つだけ選んでいれば、その欄から後ろへ続ける。普通の文字として扱うときは false。 */
function paste(text: string): boolean {
  const values = text.trim().split(/[\s,]+/);
  if (range === null || (values.length === 1 && range.ids.length === 1) || values.some((v) => !parseNumber(v))) return false;
  const near = cellsNear(range.active).map((el) => el.dataset.cell!);
  const ids = range.ids.length > 1 ? range.ids : near.slice(near.indexOf(range.active)).slice(0, values.length);
  select(ids, range.active);
  change(ids, (id, i) => parseNumber(values[i % values.length], cells.get(id)!.angle)!, false);
  return true;
}

export function NumberInput(p: NumberInputProps) {
  const id = useId(), input = useRef<HTMLInputElement>(null);
  const picked = useSyncExternalStore(subscribe, () => (range?.ids.includes(id) ? range : null));
  const active = picked?.active === id, shown = p.value === null ? "" : showNumber(p.value, p.angle);
  useLayoutEffect(() => { cells.set(id, p); });
  useEffect(() => () => { cells.delete(id); if (range?.ids.includes(id)) setRange(null); }, [id]);
  // 選んだときと、値が変わったあとは、そのまま打てば置き換わるようにする
  const fresh = active && picked.text === null && picked.ids.join();
  useLayoutEffect(() => { if (fresh) input.current!.select(); }, [fresh, shown]);

  const inText = useRef(false);
  const press = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    // 打っている欄の中では、文字のカーソルを動かせるようにしておく
    inText.current = active && e.target === input.current && !e.shiftKey && !e.ctrlKey;
    if (range && !active && (e.shiftKey || e.ctrlKey)) {
      const { ids, active: from, text } = range;
      const next = e.shiftKey ? cellsBetween(from, e.clientX, e.clientY) : ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id];
      setRange({ ids: next, active: from, text, bad: false });
      return;
    }
    if (!active) { commit(); select([id], id); input.current!.focus(); }
    else if (picked.text === null && picked.ids.length > 1) select([id], id);
    const move = (m: PointerEvent) => {
      if (!range || range.active !== id) return;
      const ids = cellsBetween(id, m.clientX, m.clientY);
      if (ids.join() !== range.ids.join()) setRange({ ...range, ids });
    };
    const up = () => { removeEventListener("pointermove", move); removeEventListener("pointerup", up); removeEventListener("pointercancel", up); };
    addEventListener("pointermove", move);
    addEventListener("pointerup", up);
    addEventListener("pointercancel", up);
  };

  return (
    <span className={`number ${picked ? "picked" : ""} ${active ? "editing" : ""} ${picked?.bad ? "bad" : ""}`} data-cell={id} title={shown} onPointerDown={press}
      onMouseDown={(e) => { if (!inText.current) e.preventDefault(); }}>
      {p.prefix && <span className={`axis axis-${p.prefix.toLowerCase()}`}>{p.prefix}</span>}
      <input ref={input} aria-label={p.label} value={picked ? picked.text ?? shown : p.value === null ? "" : brief(p.value, p.angle)} placeholder={p.value === null ? "混在" : ""} spellCheck={false} autoComplete="off"
        onFocus={() => { if (range?.active !== id) select([id], id); }}
        onChange={(e) => { if (range) setRange({ ...range, text: e.target.value, bad: false }); }}
        onBlur={(e) => {
          if (range?.active !== id) return;
          commit();
          p.onEnd();
          // 別のウインドウへ移っただけなら、戻ったときのために選んだままにする
          if (document.activeElement !== e.currentTarget) setRange(null);
        }}
        onDragStart={(e) => e.preventDefault()}
        onCopy={(e) => {
          if (range === null || range.text !== null || range.ids.length < 2) return;
          e.preventDefault();
          e.clipboardData.setData("text/plain", copyText(range.ids));
        }}
        onPaste={(e) => { if (paste(e.clipboardData.getData("text/plain"))) e.preventDefault(); }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Enter") commit();
          // 打ちかけの文字を捨てるだけで、窓までは閉じない
          if (e.key === "Escape") { if (range?.text != null) e.preventDefault(); setRange(null); e.currentTarget.blur(); }
          if (e.key === "ArrowUp" || e.key === "ArrowDown") { e.preventDefault(); nudge((e.key === "ArrowUp" ? 1 : -1) * (e.shiftKey ? 10 : e.altKey ? 0.1 : 1)); }
          // 何も打っていなければ、文字ではなくモデルの変更を元に戻す
          const c = range?.text === null ? commandForKey(keyName(e)) : undefined;
          if (c?.id === "edit.undo" || c?.id === "edit.redo") { e.preventDefault(); runCommand(c); }
        }} />
    </span>
  );
}

/** つまみでも数値でも入れられる、0〜1の強さ。一覧の行の中に置く */
export function Weight(p: { value: number; label: string; onChange: (value: number) => void }) {
  // 行の選択や移動に使う操作を、ここより外へ伝えない
  return (
    <span className="weight" onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()} onKeyDown={(e) => { if (/^(?:Arrow|a$)/.test(e.key)) e.stopPropagation(); }}>
      <input type="range" min={0} max={1} step={0.01} aria-label={p.label} value={p.value} onChange={(e) => p.onChange(Number(e.target.value))} />
      <NumberInput label={`${p.label}（数値）`} value={p.value} step={0.05} min={0} max={1} onEnd={() => {}} onChange={(c) => p.onChange(Math.min(1, Math.max(0, resolve(p.value, c))))} />
    </span>
  );
}

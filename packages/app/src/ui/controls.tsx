/** 値の入力欄。複数の要素を選んでいるときは、値が揃っていない「混在」を null で受け取る。 */
import { collectionLabels, getCollection, itemName } from "@pmxforge/core";
import type { Choice, Collection, PmxModel } from "@pmxforge/core";
import { bodyModeColors, groupColors } from "@pmxforge/render";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";
import { createPortal } from "react-dom";
import { attempt, chooseEffect, rowHeightFor, useEditor } from "../editor.ts";
import { dropPosition } from "../rows.ts";
import { desktop } from "../server.ts";
import { Icon } from "./icons.tsx";
import type { IconName } from "./icons.tsx";

export function IconButton(p: { icon: IconName; label: string; onClick: (e: React.MouseEvent) => void; active?: boolean; disabled?: boolean; text?: string; className?: string }) {
  return (
    <button type="button" className={`icon-button ${p.active ? "active" : ""} ${p.className ?? ""}`} title={p.label} aria-label={p.label} aria-pressed={p.active} disabled={p.disabled} onClick={p.onClick}>
      <Icon name={p.icon} />{p.text && <span>{p.text}</span>}
    </button>
  );
}

export function TextInput(p: { value: string | null; label: string; multiline?: boolean; placeholder?: string; list?: string; onCommit: (v: string) => void }) {
  const [text, setText] = useState<string | null>(null);
  const cancelled = useRef(false);
  const props = {
    "aria-label": p.label, value: text ?? p.value ?? "", placeholder: p.value === null ? "混在" : p.placeholder ?? "", spellCheck: false,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setText(e.target.value),
    onBlur: () => {
      if (text !== null && text !== p.value && !cancelled.current) p.onCommit(p.multiline ? text.replace(/\r?\n/g, "\r\n") : text);
      cancelled.current = false;
      setText(null);
    },
    onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => {
      if (e.nativeEvent.isComposing) return;
      if (e.key === "Escape") { if (text !== null) e.preventDefault(); cancelled.current = true; e.currentTarget.blur(); }
      if (e.key === "Enter" && !p.multiline) e.currentTarget.blur();
    },
  };
  return p.multiline ? <textarea className="text" rows={4} {...props} /> : <input className="text" list={p.list} {...props} />;
}

/** MMDエフェクトの .fx のパス。今のモデルで使っているものから選ぶか、書くか、ファイルを選ぶ */
export function EffectInput(p: { model: PmxModel; value: string | null; label: string; placeholder: string; onCommit: (v: string) => void }) {
  const id = useId(), used = [...new Set([p.model.info, ...p.model.materials].map((x) => x.effect))].filter((x) => x !== "" && x !== "none");
  return (
    <span className="effect">
      <TextInput label={p.label} value={p.value} placeholder={p.placeholder} list={id} onCommit={(v) => p.onCommit(v.trim().replace(/^"|"$/g, ""))} />
      <datalist id={id}>{used.map((x) => <option key={x} value={x} />)}<option value="none">エフェクトを掛けない</option></datalist>
      {desktop && <button type="button" title="エフェクトのファイル（.fx）を選びます" onClick={() => attempt(async () => { const path = await chooseEffect(); if (path !== null) p.onCommit(path); })}>参照…</button>}
    </span>
  );
}

const hex = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, "0");
export const toHex = (c: readonly number[]) => `#${hex(c[0])}${hex(c[1])}${hex(c[2])}`;

/** 剛体グループの色。3D表示と同じ色を、文字が読める明暗と組にする */
export const groupStyles = groupColors.map((c) => ({
  "--group": toHex(c), "--on-group": c[0] * 0.3 + c[1] * 0.59 + c[2] * 0.11 > 0.45 ? "#10151a" : "#fff",
}) as React.CSSProperties);
/** 剛体の動き方の色。PMX Editor と同じく下線で示す */
export const modeStyles = bodyModeColors.map((c) => ({ "--mode": toHex(c) }) as React.CSSProperties);

export function ColorInput(p: { value: readonly number[] | null; label: string; onChange: (rgb: number[], live: boolean) => void; onEnd: () => void }) {
  return (
    <span className={`swatch ${p.value ? "" : "mixed"}`} style={p.value ? { background: toHex(p.value) } : undefined}>
      <input type="color" aria-label={p.label} title={p.label} value={p.value ? toHex(p.value) : "#808080"}
        onInput={(e) => p.onChange([1, 3, 5].map((i) => parseInt(e.currentTarget.value.slice(i, i + 2), 16) / 255), true)}
        onBlur={p.onEnd} />
    </span>
  );
}

export function Select(p: { value: number | null; label: string; options: readonly (readonly [number, string])[]; onChange: (v: number) => void }) {
  if (p.options.length <= 3 && p.options.reduce((n, [, l]) => n + l.length, 0) <= 10) {
    return (
      <span className="segments" role="group" aria-label={p.label}>
        {p.options.map(([v, l]) => <button key={v} type="button" className={p.value === v ? "active" : ""} aria-pressed={p.value === v} onClick={() => { if (v !== p.value) p.onChange(v); }}>{l}</button>)}
      </span>
    );
  }
  return (
    <select aria-label={p.label} value={p.value ?? ""} onChange={(e) => p.onChange(Number(e.target.value))}>
      {(p.value === null || !p.options.some(([v]) => v === p.value)) && <option value={p.value ?? ""}>{p.value === null ? "混在" : `不明（${p.value}）`}</option>}
      {p.options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
    </select>
  );
}

/** 文字列の値を、まとまりごとに並べて選ぶ。先頭は「指定なし」 */
export function ChoiceSelect(p: { value: string | null; label: string; choices: readonly Choice[]; onChange: (v: string) => void }) {
  const groups = [...new Set(p.choices.map((c) => c.group))], known = p.value === "" || p.choices.some((c) => c.value === p.value);
  return (
    <select aria-label={p.label} value={p.value ?? "\0"} onChange={(e) => p.onChange(e.target.value)}>
      {p.value === null && <option value={"\0"} disabled>混在</option>}
      {p.value !== null && !known && <option value={p.value}>不明（{p.value}）</option>}
      <option value="">指定なし</option>
      {p.choices.filter((c) => c.group === "").map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
      {groups.map((group) => group !== "" && <optgroup key={group} label={group}>{p.choices.filter((c) => c.group === group).map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}</optgroup>)}
    </select>
  );
}

export function Toggle(p: { value: boolean | null; label: string; onChange: (v: boolean) => void }) {
  return (
    <button type="button" className={`chip ${p.value ? "active" : ""} ${p.value === null ? "mixed" : ""}`} aria-pressed={p.value ?? "mixed"} onClick={() => p.onChange(!p.value)}>{p.label}</button>
  );
}

/** box が消えるときにフォーカスが中にあれば、to か、出す前にいた所へ戻す */
export function useFocusReturn(box: RefObject<HTMLElement | null>, to?: HTMLElement): void {
  const [before] = useState(() => to ?? document.activeElement as HTMLElement | null);
  useLayoutEffect(() => {
    const el = box.current!;
    return () => {
      if (!el.contains(document.activeElement)) return;
      // 画面を書き換えているあいだは、部品がフォーカスの知らせを受け取れないので、終わるのを待つ
      queueMicrotask(() => { if (document.activeElement === document.body) before?.focus({ preventScroll: true }); });
    };
  }, []);
}

/** 画面の端で切れないように位置を決める小さなパネル。外側を押すと閉じる。 */
export function Popover(p: { anchor: HTMLElement | { x: number; y: number }; inside?: HTMLElement; onClose: () => void; children: ReactNode; width?: number }) {
  const box = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState({ left: 0, top: 0 });
  const close = useRef(p.onClose);
  close.current = p.onClose;
  useFocusReturn(box, p.anchor instanceof HTMLElement ? p.anchor : undefined);
  useLayoutEffect(() => { if (!box.current!.contains(document.activeElement)) box.current!.focus(); }, []);
  useLayoutEffect(() => {
    const a = p.anchor instanceof HTMLElement ? p.anchor.getBoundingClientRect() : new DOMRect(p.anchor.x, p.anchor.y), b = box.current!.getBoundingClientRect();
    const below = a.bottom + 4 + b.height <= innerHeight - 8;
    setAt({ left: Math.max(8, Math.min(a.left, innerWidth - b.width - 8)), top: below ? a.bottom + 4 : Math.max(8, a.top - b.height - 4) });
  }, [p.anchor]);
  useEffect(() => {
    const keep = p.inside ?? (p.anchor instanceof HTMLElement ? p.anchor : null);
    const down = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node) && !keep?.contains(e.target as Node)) close.current(); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); close.current(); } };
    addEventListener("pointerdown", down, true);
    addEventListener("keydown", key, true);
    return () => { removeEventListener("pointerdown", down, true); removeEventListener("keydown", key, true); };
  }, [p.anchor, p.inside]);
  // 打った文字を、画面のショートカットに渡さない。React の中では、これまでどおり親へ伝える
  return createPortal(<div ref={box} className="popover" tabIndex={-1} style={{ width: p.width && `calc(${p.width} * var(--u))`, ...at }} onKeyDown={(e) => e.nativeEvent.stopPropagation()}>{p.children}</div>, document.body);
}

/** 開いたままほかを操作できる窓。見出しをつかんで動かせる。focus は、開いたときにフォーカスを置く所。 */
export function FloatingWindow(p: { title: string; className: string; focus?: string; onClose: () => void; children: ReactNode }) {
  const box = useRef<HTMLDialogElement>(null), [at, setAt] = useState<{ x: number; y: number } | null>(null), close = useRef(p.onClose);
  close.current = p.onClose;
  useFocusReturn(box);
  useEffect(() => { box.current!.show(); (p.focus ? box.current!.querySelector<HTMLElement>(p.focus) : null)?.focus(); }, []);
  // フォーカスがこの窓の外にあっても閉じる
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented && !document.querySelector("dialog:modal")) close.current(); };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, []);
  return (
    <dialog ref={box} className={`floating ${p.className}`} aria-label={p.title} style={at ? { left: `min(${at.x}px, 100vw - 60px)`, top: `min(${at.y}px, 100vh - 40px)`, right: "auto" } : undefined}>
      <header onPointerDown={(e) => {
        if ((e.target as Element).closest("button")) return;
        const r = box.current!.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top;
        e.currentTarget.setPointerCapture(e.pointerId);
        e.currentTarget.onpointermove = (m) => setAt({ x: Math.max(60 - r.width, m.clientX - dx), y: Math.max(0, m.clientY - dy) });
      }} onLostPointerCapture={(e) => { e.currentTarget.onpointermove = null; }}>
        <h2>{p.title}</h2><IconButton icon="close" label="閉じる" onClick={p.onClose} />
      </header>
      {p.children}
    </dialog>
  );
}

/** 見えている行だけを描く。 */
export function VirtualList(p: {
  count: number; row: (i: number) => ReactNode; reveal?: readonly number[]; label: string; height?: number;
  onKeyDown?: (e: React.KeyboardEvent) => void; onPointerDown?: (e: React.PointerEvent<HTMLElement>) => void; drop?: Drop | null;
}) {
  const box = useRef<HTMLDivElement>(null), rowHeight = useEditor((s) => rowHeightFor(s.textSize));
  const [range, setRange] = useState({ from: 0, to: 40 });
  const measure = () => {
    const el = box.current!;
    const from = Math.max(0, Math.floor(el.scrollTop / rowHeight) - 6), to = Math.ceil((el.scrollTop + el.clientHeight) / rowHeight) + 6;
    setRange((r) => (r.from === from && r.to === to ? r : { from, to }));
  };
  useLayoutEffect(() => {
    measure();
    const o = new ResizeObserver(measure);
    o.observe(box.current!);
    return () => o.disconnect();
  }, [rowHeight]);
  useEffect(() => {
    const el = box.current!;
    const rows = p.reveal?.filter((k) => k >= 0) ?? [];
    const visible = rows.some((k) => k * rowHeight >= el.scrollTop && (k + 1) * rowHeight <= el.scrollTop + el.clientHeight);
    if (rows.length > 0 && !visible) el.scrollTop = rows[0] * rowHeight - el.clientHeight / 2;
  }, [p.reveal?.join()]);
  // Tabキーが、行の数だけボタンに止まらないようにする
  useLayoutEffect(() => { for (const el of box.current!.querySelectorAll<HTMLElement>("button, input")) el.tabIndex = el.closest(".selected") ? 0 : -1; });
  const from = Math.min(range.from, p.count), to = Math.min(range.to, p.count);
  return (
    <div ref={box} className={`virtual ${p.onPointerDown ? "movable" : ""} ${p.drop ? "moving" : ""}`} style={p.height === undefined ? undefined : { flex: "none", height: p.height * rowHeight }}
      onScroll={measure} tabIndex={0} onKeyDown={p.onKeyDown} onPointerDown={p.onPointerDown} role="listbox" aria-multiselectable="true" aria-label={p.label}>
      <div className="rows" style={{ height: p.count * rowHeight, paddingTop: from * rowHeight }}>{Array.from({ length: to - from }, (_, i) => p.row(from + i))}
        {p.drop?.at != null && <div className={`drop-line ${p.drop.at === 0 ? "first" : ""}`} style={{ top: p.drop.at * rowHeight }}><span>{p.drop.count}個をここへ</span></div>}
      </div>
    </div>
  );
}

/** 検索で比べるための形。大文字と小文字、全角と半角、ひらがなとカタカナを区別しない */
export const fold = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
export function SearchBox(p: { label: string; value: string; onChange: (query: string) => void }) {
  return (
    <div className="search"><Icon name="search" size={14} /><input placeholder={`${p.label}を検索`} aria-label="検索" value={p.value} onChange={(e) => p.onChange(e.target.value)} />
      {p.value !== "" && <IconButton icon="close" label="検索を消す" onClick={() => p.onChange("")} />}</div>
  );
}

/** ドラッグ中の行を落とす位置。at は上から何番目の行の前か。落としても並びが変わらない所では null */
interface Drop { readonly at: number | null; readonly count: number }

/**
 * 一覧の行の選択と並べ替え。操作は表計算の行に合わせる。押した行からドラッグすると範囲を選び（Shiftで前に押した行から、Ctrlで追加）、
 * 選んである行をつかんで動かすと、選んだ行をまとめて move に渡す。
 * 戻り値の list は VirtualList にそのまま渡す。
 */
export function useRows(shown: readonly number[], selected: ReadonlySet<number>, actions: {
  /** extend は、Ctrl か Shift を押しながら選んだか */
  readonly select: (indices: Iterable<number>, extend: boolean) => void;
  /** すべて選択の対象。省くと、出ている行のすべて */
  readonly all?: () => Iterable<number>;
  readonly move: (to: number) => void;
}) {
  /** 範囲選択の始まりの行 */
  const anchor = useRef(-1), lead = selected.size === 1 ? shown.indexOf([...selected][0]) : -1;
  const rowHeight = useEditor((s) => rowHeightFor(s.textSize));
  const [drop, setDrop] = useState<Drop | null>(null);
  const latest = useRef({ shown, selected, actions });
  latest.current = { shown, selected, actions };

  const onPointerDown = (e: React.PointerEvent<HTMLElement>) => {
    const box = e.currentTarget, frame = box.getBoundingClientRect(), many = e.ctrlKey || e.metaKey;
    const rowAt = (y: number) => (y - frame.top + box.scrollTop) / rowHeight;
    const first = Math.floor(rowAt(e.clientY)), item = shown[first];
    // ボタンやつまみ、スクロールバー、行のない所は対象にしない
    if (e.button !== 0 || (e.target as Element).closest("button, input") || e.clientX - frame.left > box.clientWidth || item === undefined) return;

    if (!e.shiftKey || anchor.current < 0) anchor.current = first;
    const grabbed = !e.shiftKey && selected.has(item), base = many ? [...selected] : [];
    const selectTo = (k: number) => {
      const [a, b] = [anchor.current, k].sort((x, y) => x - y);
      latest.current.actions.select([...base, ...latest.current.shown.slice(a, b + 1)], many || e.shiftKey);
    };
    if (!grabbed) selectTo(first);
    else if (many) { actions.select(base.filter((i) => i !== item), true); return; }

    let y = e.clientY, last = first, dragging = false, timer = 0, to: number | null = null, at = 0;
    const follow = () => {
      const row = rowAt(y), { shown, selected } = latest.current;
      if (!grabbed) {
        const k = Math.max(0, Math.min(shown.length - 1, Math.floor(row)));
        if (k !== last) selectTo(last = k);
        return;
      }
      at = Math.max(0, Math.min(shown.length, Math.round(row)));
      // つかんだ行の上にいるうちは、動かさない
      to = Math.floor(row) === first ? null : dropPosition(shown, selected, at);
      const next = { at: to === null ? null : at, count: selected.size };
      setDrop((d) => (d?.at === next.at && d.count === next.count ? d : next));
    };
    /** 端まで動かしたら、離れた分だけ速く送る */
    const scroll = () => {
      const margin = grabbed ? rowHeight : 0, bottom = frame.top + box.clientHeight;
      const beyond = Math.min(0, y - frame.top - margin) + Math.max(0, y - bottom + margin);
      if (beyond !== 0) { box.scrollTop += Math.sign(beyond) * Math.min(rowHeight, 1 + Math.abs(beyond) * 0.2); follow(); }
      timer = requestAnimationFrame(scroll);
    };
    const controller = new AbortController(), on = { signal: controller.signal, capture: true };
    const end = () => { controller.abort(); cancelAnimationFrame(timer); setDrop(null); };
    addEventListener("pointermove", (m) => {
      if (m.pointerId !== e.pointerId) return;
      y = m.clientY;
      if (!dragging) {
        if (Math.hypot(m.clientX - e.clientX, y - e.clientY) < 4) return;
        dragging = true;
        box.setPointerCapture(e.pointerId);
        scroll();
      }
      follow();
    }, on);
    addEventListener("pointerup", (u) => {
      if (u.pointerId !== e.pointerId) return;
      end();
      if (!grabbed) return;
      if (!dragging) { latest.current.actions.select([item], false); return; }
      if (to === null) return;
      const { shown, selected, actions } = latest.current;
      anchor.current = at - shown.slice(0, at).filter((i) => selected.has(i)).length;
      actions.move(to);
    }, on);
    addEventListener("pointercancel", end, on);
    addEventListener("blur", end, on);
    addEventListener("keydown", (k) => { if (k.key === "Escape") { k.preventDefault(); k.stopPropagation(); end(); } }, on);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "a") { e.preventDefault(); e.stopPropagation(); actions.select(actions.all?.() ?? shown, false); }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const from = anchor.current >= 0 ? anchor.current : lead;
      const k = Math.max(0, Math.min(shown.length - 1, from + (e.key === "ArrowDown" ? 1 : -1)));
      anchor.current = k;
      actions.select(e.shiftKey ? [...selected, shown[k]] : [shown[k]], e.shiftKey);
    }
  };
  return { onPointerDown, onKeyDown, drop };
}

interface PickerProps { readonly model: PmxModel; readonly to: Collection; readonly label: string }
/** 他の一覧から1つ選ぶ。名前で絞り込める。none は、選ばないとき（-1）の呼び名で、null なら必ず選ぶ。 */
export function RefPicker(p: PickerProps & { value: number | null; none?: string | null; onChange: (i: number) => void; onJump?: (i: number) => void }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null), { none = "なし" } = p;
  const items = getCollection(p.model, p.to);
  const text = p.value === null ? "混在" : p.value < 0 ? none ?? "なし" : p.value < items.length ? itemName(p.to, items[p.value]) || "（名前なし）" : `不明（${p.value}）`;
  return (
    <span className="ref">
      <button type="button" className={`ref-button ${p.value === null || p.value < 0 ? "dim" : ""}`} aria-label={`${p.label}: ${text}`} aria-expanded={anchor !== null} title={text} onClick={(e) => setAnchor(anchor ? null : e.currentTarget)}>
        <span>{text}</span><Icon name="down" size={12} />
      </button>
      {p.onJump && <IconButton icon="right" label="選択する" disabled={p.value === null || p.value < 0 || p.value >= items.length} onClick={() => p.onJump!(p.value!)} />}
      {anchor && <Popover anchor={anchor} onClose={() => setAnchor(null)} width={260}>
        <RefSearch {...p} none={none} start={p.value} onPick={([i]) => { setAnchor(null); p.onChange(i); }} />
      </Popover>}
    </span>
  );
}
/** 他の一覧から選んで加えるボタン。いくつでも、まとめて選べる。 */
export function RefAdder(p: PickerProps & { none?: string; except?: (i: number) => boolean; used: Iterable<number>; start?: number; onAdd: (indices: readonly number[]) => void }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  return (
    <>
      <button type="button" className="add" aria-expanded={anchor !== null} onClick={(e) => setAnchor(anchor ? null : e.currentTarget)}><Icon name="plus" size={12} />{p.label}</button>
      {anchor && <Popover anchor={anchor} onClose={() => setAnchor(null)} width={260}>
        <RefSearch {...p} many used={new Set(p.used)} onPick={(indices) => { setAnchor(null); p.onAdd(indices); }} />
      </Popover>}
    </>
  );
}
function RefSearch(p: PickerProps & {
  none?: string | null; except?: (i: number) => boolean; start?: number | null; many?: boolean; used?: ReadonlySet<number>; onPick: (indices: readonly number[]) => void;
}) {
  const [query, setQuery] = useState(""), [ticked, setTicked] = useState<readonly number[]>([]);
  const items = getCollection(p.model, p.to), name = (i: number) => (i < 0 ? p.none! : itemName(p.to, items[i]) || "（名前なし）");
  const found = useMemo(() => {
    const q = fold(query);
    return [...(p.none != null && q === "" ? [-1] : []), ...[...items.keys()].filter((i) => !p.except?.(i) && fold(itemName(p.to, items[i])).includes(q))];
  }, [query, items]);
  const [at, setAt] = useState(() => Math.max(0, found.indexOf(p.start ?? 0)));
  const now = found[at] as number | undefined;
  const pick = () => { if (ticked.length > 0) p.onPick(ticked); else if (now !== undefined) p.onPick([now]); };
  return (
    <div className="ref-search">
      <input autoFocus role="combobox" aria-expanded aria-label={p.label} placeholder={`${collectionLabels[p.to]}を名前で絞り込み`} value={query} onChange={(e) => { setQuery(e.target.value); setAt(0); }} onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        const step = { ArrowDown: 1, ArrowUp: -1, PageDown: 10, PageUp: -10 }[e.key];
        if (step) { e.preventDefault(); setAt((k) => Math.max(0, Math.min(found.length - 1, k + step))); }
        if (e.key === "Enter") { e.preventDefault(); pick(); }
      }} />
      <VirtualList label="候補" count={found.length} reveal={[at]} row={(k) => {
        const i = found[k], on = p.many ? ticked.includes(i) : i === p.start;
        return (
          <div key={i} role="option" aria-selected={on} className={`row ${k === at ? "selected" : ""}`} onClick={() => {
            if (!p.many) { p.onPick([i]); return; }
            setAt(k);
            setTicked(on ? ticked.filter((x) => x !== i) : [...ticked, i]);
          }}>
            <span className="index">{i < 0 ? "" : i}</span>{on ? <Icon name="tick" size={14} /> : <span className="no-icon" />}<span className="name">{name(i)}</span>{p.used?.has(i) && <span className="note">追加済み</span>}
          </div>
        );
      }} />
      {found.length === 0 && <p className="note pad">当てはまる{collectionLabels[p.to]}はありません</p>}
      {p.many && <button type="button" className="primary" disabled={ticked.length === 0 && now === undefined} onClick={pick}>{ticked.length > 0 ? `選んだ${ticked.length}個を追加` : now === undefined ? "追加" : `「${name(now)}」を追加`}</button>}
    </div>
  );
}

/** 画面を区切るパネル。境目で大きさを変え、見出しをつかんで移動や入れ替えをする。 */
import { createContext, memo, useContext, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { withKey } from "../commands.ts";
import { maximize, setLayout, useEditor } from "../editor.ts";
import type { EditTarget, InfoPage, Tab } from "../editor.ts";
import { areasIn, arrange, closeArea, dockArea, editorOf, moveBorder, settle, splitArea, swapAreas } from "../layout.ts";
import type { Border, Rect, Side } from "../layout.ts";
import { AiPanel } from "./ai.tsx";
import { IconButton, Popover } from "./controls.tsx";
import { InfoArea } from "./info.tsx";
import { Inspector } from "./inspector.tsx";
import { ListArea } from "./lists.tsx";
import { Icon } from "./icons.tsx";
import { MenuList } from "./menus.tsx";
import type { MenuItem, Point } from "./menus.tsx";
import { ViewArea } from "./view.tsx";

const tabNames: Record<Tab, string> = {
  materials: "材質", bones: "ボーン", rigidBodies: "剛体", joints: "ジョイント", morphs: "モーフ", displayFrames: "表示枠",
  info: "情報", textures: "テクスチャ", check: "検証", history: "履歴",
};

type Drop = { readonly rect: Rect; readonly text: string; readonly apply: () => void };
const AreaContext = createContext<{ grab: (e: React.PointerEvent) => void; menu: (at: Point) => void; maximize: () => void; close: (() => void) | null } | null>(null);

/** パネルの見出し。何もないところかタブをつかむと移動、ダブルクリックで最大化、右クリックでメニュー。 */
export function AreaHeader({ children }: { children?: ReactNode }) {
  const { grab, menu, maximize, close } = useContext(AreaContext)!;
  const on = (e: React.SyntheticEvent, selector: string) => (e.target as HTMLElement).closest(selector) !== null;
  return (
    <header className="area-header" onPointerDown={(e) => { if (e.button === 0 && !on(e, "button:not([role=tab]), input, select, .popover")) { (document.activeElement as HTMLElement | null)?.blur(); grab(e); } }}
      onDoubleClick={(e) => { if (!on(e, "button, input, select, .popover")) maximize(); }} onContextMenu={(e) => { e.preventDefault(); menu({ x: e.clientX, y: e.clientY }); }}>
      {children}
      {close && <IconButton icon="close" className="tiny" label="閉じる（「ウィンドウ」メニューで出し直せます）" onClick={close} />}
    </header>
  );
}

/** 見出しに並ぶタブ。幅が足りなければ印を省き、それでも入らなければ折り返して、いつもすべての名前が見えるようにする。chosen は選んでいる数で、1つでもあるタブに印を付ける */
export function Tabs<T extends Tab>(p: { label: string; items: readonly T[]; now: T; chosen?: (tab: T) => number; onPick: (tab: T) => void }) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = box.current!, isWrapped = () => (el.lastElementChild as HTMLElement).offsetTop > (el.firstElementChild as HTMLElement).offsetTop;
    const fit = () => {
      el.classList.remove("plain", "wrapped");
      el.classList.toggle("plain", isWrapped());
      el.classList.toggle("wrapped", isWrapped());
    };
    const observer = new ResizeObserver(fit);
    observer.observe(el.closest(".area")!);
    return () => observer.disconnect();
  }, []);
  return <div ref={box} className="tabs" role="tablist" aria-label={p.label}>{p.items.map((key) => {
    const count = p.chosen?.(key) ?? 0;
    return <button key={key} type="button" role="tab" className={`${p.now === key ? "active" : ""} ${count > 0 ? "chosen" : ""}`} aria-selected={p.now === key} title={`${withKey(`tab.${key}`, tabNames[key])}${count > 0 ? `\n${count}個を選択中` : ""}`} onClick={() => p.onPick(key)}><Icon name={key} size={13} />{tabNames[key]}</button>;
  })}</div>;
}

const Body = memo(function Body({ id, tab }: { id: string; tab: Tab | null }) {
  const model = useEditor((s) => s.model);
  switch (editorOf(id)) {
    case "view": return <ViewArea />;
    case "ai": return <AiPanel />;
    case "inspector": return <><AreaHeader><span className="area-title">プロパティ</span></AreaHeader>{model ? <Inspector model={model} /> : <aside className="inspector" />}</>;
    case "list": return <ListArea id={id} target={tab as EditTarget} />;
    case "info": return <InfoArea id={id} page={tab as InfoPage} />;
  }
});

const sideNames: Record<Side, string> = { left: "左", right: "右", top: "上", bottom: "下" };
const at = ({ x, y, width, height }: Rect): React.CSSProperties => ({ left: x, top: y, width, height });

export function Areas() {
  const layout = useEditor((s) => s.layout), maximized = useEditor((s) => s.maximized);
  const box = useRef<HTMLDivElement>(null);
  const [whole, setWhole] = useState<Rect>({ x: 0, y: 0, width: 0, height: 0 });
  const [drop, setDrop] = useState<Drop | null>(null), [menu, setMenu] = useState<{ id: string; at: Point } | null>(null);
  useLayoutEffect(() => {
    const measure = () => setWhole({ x: 0, y: 0, width: box.current!.clientWidth, height: box.current!.clientHeight });
    const observer = new ResizeObserver(measure);
    observer.observe(box.current!);
    measure();
    return () => observer.disconnect();
  }, []);
  const { places, borders } = useMemo(() => arrange(layout, whole), [layout, whole]);
  const tabOf = new Map(areasIn(layout).map((a) => [a.id, a.tab]));

  /** 押してから離すまで move を呼ぶ。Escで取りやめる */
  const track = (e: React.PointerEvent, cursor: string, move: (x: number, y: number) => void, end: (done: boolean) => void) => {
    e.preventDefault();
    const { left, top } = box.current!.getBoundingClientRect();
    const abort = new AbortController(), { signal } = abort;
    const finish = (done: boolean) => { abort.abort(); document.documentElement.style.removeProperty("--dragging"); document.documentElement.classList.remove("dragging"); end(done); };
    document.documentElement.style.setProperty("--dragging", cursor);
    addEventListener("pointermove", (m) => { document.documentElement.classList.add("dragging"); move(m.clientX - left, m.clientY - top); }, { signal });
    addEventListener("pointerup", () => finish(true), { signal });
    addEventListener("pointercancel", () => finish(false), { signal });
    addEventListener("keydown", (k) => { k.preventDefault(); k.stopImmediatePropagation(); if (k.key === "Escape") finish(false); }, { signal, capture: true });
  };

  const resize = (e: React.PointerEvent, border: Border) => {
    if (e.button !== 0) return;
    const start = settle(layout, whole), row = border.direction === "row", from = row ? e.clientX : e.clientY, { left, top } = box.current!.getBoundingClientRect();
    track(e, row ? "ew-resize" : "ns-resize", (x, y) => setLayout(moveBorder(start, border, (row ? x + left : y + top) - from)), (done) => { if (!done) setLayout(layout); });
  };

  /** 見出しをつかんだとき。ほかのパネルの端で離せばそこへ移し、中央で離せば入れ替える */
  const grab = (id: string) => (e: React.PointerEvent) => {
    if (maximized !== null) return;
    const settled = settle(layout, whole), own = places.get(id)!, from = { x: e.clientX, y: e.clientY }, { left, top } = box.current!.getBoundingClientRect();
    let now: Drop | null = null;
    const find = (x: number, y: number): Drop | null => {
      if (Math.hypot(x + left - from.x, y + top - from.y) < 10) return null;
      const [target, r] = [...places].find(([, p]) => x >= p.x && x < p.x + p.width && y >= p.y && y < p.y + p.height) ?? [null, own];
      if (target === null || target === id) return null;
      const gaps: [Side, number][] = [["left", (x - r.x) / r.width], ["right", (r.x + r.width - x) / r.width], ["top", (y - r.y) / r.height], ["bottom", (r.y + r.height - y) / r.height]];
      const [side, distance] = gaps.reduce((a, b) => (b[1] < a[1] ? b : a));
      if (distance > 0.3) return { rect: r, text: "入れ替える", apply: () => setLayout(swapAreas(settled, id, target)) };
      const length = side === "left" || side === "right" ? Math.min(own.width, r.width / 2) : Math.min(own.height, r.height / 2);
      return { rect: part(r, side, length), text: `${sideNames[side]}に置く`, apply: () => setLayout(dockArea(settled, id, target, side, places)) };
    };
    track(e, "grabbing", (x, y) => { now = find(x, y); setDrop(now); }, (done) => { setDrop(null); if (done) now?.apply(); });
  };

  const divide = (id: string, side: Side) => { const r = places.get(id)!; setLayout(splitArea(settle(layout, whole), id, side, (side === "right" ? r.width : r.height) / 2, places)); };
  const close = (id: string) => setLayout(closeArea(settle(layout, whole), id));
  const areaMenu = (id: string): MenuItem[] => [
    ...(tabOf.get(id) ? [
      { label: "右にもう1つ並べる", icon: "splitRow", disabled: maximized !== null, run: () => divide(id, "right") }, { label: "下にもう1つ並べる", icon: "splitColumn", disabled: maximized !== null, run: () => divide(id, "bottom") }, null,
    ] satisfies MenuItem[] : []),
    { label: maximized ? "元の大きさに戻す" : "最大化", icon: "maximize", run: () => maximize(id) },
    ...(id === "view" ? [] : [{ label: "閉じる", icon: "close", run: () => close(id) } satisfies MenuItem]),
  ];

  // 並びはTabキーで移る順。配置に合わせて動かさないのは、スクロール位置が失われるため
  const order = ["list", "inspector", "view", "info", "ai"], ids = [...tabOf.keys()].sort((a, b) => order.indexOf(editorOf(a)) - order.indexOf(editorOf(b)) || (a < b ? -1 : 1));
  return (
    <div ref={box} className="areas">
      {ids.map((id) => {
        const place = id === maximized ? whole : places.get(id);
        return (
          <section key={id} className={`area area-${editorOf(id)}`} data-area={id} style={place ? { ...at(place), visibility: maximized !== null && id !== maximized ? "hidden" : undefined } : { display: "none" }}>
            <AreaContext.Provider value={{ grab: grab(id), menu: (point) => setMenu({ id, at: point }), maximize: () => maximize(id), close: id === "view" ? null : () => close(id) }}><Body id={id} tab={tabOf.get(id) ?? null} /></AreaContext.Provider>
          </section>
        );
      })}
      {maximized === null && borders.map((b) => <span key={`${b.path.join()}/${b.after}`} role="separator" className={`border ${b.direction}`} style={at(b)} onPointerDown={(e) => resize(e, b)} />)}
      {drop && <div className="drop" style={at(drop.rect)}><span>{drop.text}</span></div>}
      {menu && <Popover key={`${menu.at.x},${menu.at.y}`} anchor={menu.at} onClose={() => setMenu(null)}><MenuList items={areaMenu(menu.id)} onDone={() => setMenu(null)} /></Popover>}
    </div>
  );
}
function part(r: Rect, side: Side, size: number): Rect {
  const width = side === "left" || side === "right" ? size : r.width, height = side === "top" || side === "bottom" ? size : r.height;
  return { x: side === "right" ? r.x + r.width - width : r.x, y: side === "bottom" ? r.y + r.height - height : r.y, width, height };
}

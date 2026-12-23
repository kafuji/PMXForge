import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { command, pieMenu, runCommand } from "../commands.ts";
import type { Slot } from "../commands.ts";
import { closePie, useEditor } from "../editor.ts";
import type { OpenPie } from "../editor.ts";
import { useFocusReturn } from "./controls.tsx";
import { Icon } from "./icons.tsx";

/** 中心からの位置。角の4つは、文字が中央に寄るように内側の端をそろえる */
const places: Record<Slot, { x: number; y: number; angle: number }> = {
  8: { x: 0, y: -112, angle: -90 }, 2: { x: 0, y: 112, angle: 90 }, 4: { x: -98, y: 0, angle: 180 }, 6: { x: 98, y: 0, angle: 0 },
  7: { x: -68, y: -68, angle: -135 }, 9: { x: 68, y: -68, angle: -45 }, 1: { x: -68, y: 68, angle: 135 }, 3: { x: 68, y: 68, angle: 45 },
};
const slots = [4, 6, 2, 8, 7, 9, 1, 3] as const;
/** この距離より内側では、方向を決めない */
const deadZone = 14;

export function PieMenu() {
  const open = useEditor((s) => s.pie);
  return open && <Pie key={`${open.name}${open.x}${open.y}`} open={open} />;
}

function Pie({ open }: { open: OpenPie }) {
  const { title, items } = pieMenu(open.name);
  const [aim, setAim] = useState<{ slot: Slot; angle: number } | null>(null);
  const shown = useRef(aim), held = useRef(open.key);
  const box = useRef<HTMLDivElement>(null);
  // 画面の端で開いても項目がはみ出さないよう、中心をずらす
  const center = { x: Math.min(Math.max(open.x, 260), Math.max(260, innerWidth - 260)), y: Math.min(Math.max(open.y, 150), Math.max(150, innerHeight - 140)) };
  const usable = (slot: Slot) => { const item = items[slot]; return item !== undefined && (command(item.id).enabled?.() ?? true); };
  const choose = (slot: Slot) => {
    const item = items[slot];
    if (!item || !usable(slot)) return;
    closePie();
    runCommand(command(item.id), { x: open.x, y: open.y, code: null });
  };
  const point = (x: number, y: number) => {
    const dx = x - open.x, dy = y - open.y;
    let next: typeof aim = null;
    if (Math.hypot(dx, dy) > deadZone) {
      const angle = Math.atan2(dy, dx) * 180 / Math.PI;
      const gap = (slot: Slot) => Math.abs(((angle - places[slot].angle + 540) % 360) - 180);
      const nearest = slots.filter((s) => items[s]).sort((a, b) => gap(a) - gap(b))[0];
      if (nearest !== undefined && gap(nearest) < 60) next = { slot: nearest, angle };
    }
    shown.current = next;
    setAim(next);
  };
  const act = useRef({ choose, point });
  act.current = { choose, point };

  useFocusReturn(box);
  useLayoutEffect(() => { box.current!.focus({ preventScroll: true }); }, []);
  useEffect(() => {
    const opened = performance.now();
    const move = (e: PointerEvent) => act.current.point(e.clientX, e.clientY);
    const down = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.repeat) return;
      const digit = Number(/^(?:Numpad|Digit)([1-46-9])$/.exec(e.code)?.[1]) as Slot;
      if (digit) act.current.choose(digit);
      else closePie();
    };
    const up = (e: KeyboardEvent) => {
      if (held.current === null || e.code !== held.current) return;
      e.preventDefault();
      held.current = null;
      if (shown.current) act.current.choose(shown.current.slot);
      // 長く押して方向を選ばなかったときは、やめたとみなす
      else if (performance.now() - opened > 400) closePie();
    };
    addEventListener("pointermove", move);
    addEventListener("keydown", down, true);
    addEventListener("keyup", up, true);
    addEventListener("blur", closePie);
    return () => { removeEventListener("pointermove", move); removeEventListener("keydown", down, true); removeEventListener("keyup", up, true); removeEventListener("blur", closePie); };
  }, []);

  return (
    <div ref={box} className="pie" role="menu" aria-label={title} tabIndex={-1} onContextMenu={(e) => e.preventDefault()} onPointerDown={(e) => { if (e.button === 2) closePie(); }}
      onPointerUp={(e) => { if (e.button === 0) { point(e.clientX, e.clientY); if (shown.current) choose(shown.current.slot); else closePie(); } }}>
      <div className="pie-center" style={{ left: center.x, top: center.y }}>
        <span className="pie-title">{title}</span>
        <span className="pie-ring" />
        {aim && <span className="pie-arc" style={{ transform: `translate(-50%, -50%) rotate(${aim.angle}deg)` }} />}
        {slots.map((slot) => {
          const item = items[slot];
          if (!item) return null;
          const { x, y } = places[slot], c = command(item.id);
          return (
            <button key={slot} type="button" role="menuitem" disabled={!usable(slot)} aria-checked={c.checked?.()}
              className={`pie-item ${x < 0 ? "west" : x > 0 ? "east" : ""} ${aim?.slot === slot ? "aimed" : ""} ${c.checked?.() ? "checked" : ""}`}
              style={{ left: `calc(${x} * var(--u))`, top: `calc(${y} * var(--u))` }} onPointerUp={(e) => { if (e.button === 0) { e.stopPropagation(); choose(slot); } }}>
              {c.icon && <Icon name={c.icon} size={15} />}<span>{item.label}</span><small>{slot}</small>
            </button>
          );
        })}
      </div>
    </div>
  );
}

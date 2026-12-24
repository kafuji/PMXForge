/** メニュー。項目は操作の一覧（commands.ts）の id で書く。 */
import { useLayoutEffect, useRef, useState } from "react";
import { command, keysOf, runCommand } from "../commands.ts";
import { showKey } from "../keys.ts";
import { Popover } from "./controls.tsx";
import { Icon } from "./icons.tsx";
import type { IconName } from "./icons.tsx";

export interface MenuEntry { readonly label: string; readonly icon?: IconName; readonly checked?: boolean; readonly disabled?: boolean; readonly run: () => void }
/** 文字列は操作の id、null は区切り線 */
export type MenuItem = string | null | MenuEntry;
export type Point = { readonly x: number; readonly y: number };

export function MenuList({ items, onDone }: { items: readonly MenuItem[]; onDone: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { box.current!.focus(); }, []);
  const move = (e: React.KeyboardEvent<HTMLElement>) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const buttons = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")], at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    buttons.at((at + (e.key === "ArrowDown" ? 1 : at < 0 ? 0 : -1)) % buttons.length)?.focus();
  };
  return (
    <div ref={box} className="menu" role="menu" tabIndex={-1} onKeyDown={move}>
      {items.map((item, i) => {
        if (item === null) return <hr key={i} />;
        const c = typeof item === "string" ? command(item) : null, entry = c ?? (item as MenuEntry);
        const checked = c ? c.checked?.() : (item as MenuEntry).checked, disabled = c ? c.enabled?.() === false : (item as MenuEntry).disabled, key = c && keysOf(c.id)[0];
        return (
          <button key={i} type="button" role="menuitem" disabled={disabled} aria-checked={checked} onClick={() => {
            onDone();
            // メニューが消えて、キー操作が元の場所に戻ってから実行する
            setTimeout(() => (c ? runCommand(c) : (item as MenuEntry).run()));
          }}>
            {checked ? <Icon name="tick" size={14} /> : entry.icon ? <Icon name={entry.icon} size={14} /> : <span className="no-icon" />}
            <span className="name">{entry.label.replace(/^(?:[^:：]{1,3}|シェーディング): /, "")}</span>{key && <kbd>{showKey(key)}</kbd>}
          </button>
        );
      })}
    </div>
  );
}

/** 横に並んだメニュー。1つ開いているあいだは、隣へ動かすだけで切り替わる。 */
export function MenuBar({ menus }: { menus: readonly (readonly [string, () => readonly MenuItem[]])[] }) {
  const [open, setOpen] = useState<number | null>(null);
  const bar = useRef<HTMLDivElement>(null);
  return (
    <div ref={bar} className="menu-bar" role="menubar" onKeyDown={(e) => {
      const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 0 }[e.key];
      if (step === undefined || (step === 0 && open !== null)) return;
      e.preventDefault();
      const next = ((open ?? [...bar.current!.children].indexOf(document.activeElement!)) + step + menus.length) % menus.length;
      if (open !== null || step === 0) setOpen(next); else (bar.current!.children[next] as HTMLElement).focus();
    }}>
      {menus.map(([label], i) => (
        <button key={label} type="button" role="menuitem" aria-haspopup="menu" aria-expanded={open === i} className={open === i ? "active" : ""}
          onClick={() => setOpen(open === i ? null : i)} onPointerEnter={() => { if (open !== null) setOpen(i); }}>{label}</button>
      ))}
      {open !== null && <Popover key={open} anchor={bar.current!.children[open] as HTMLElement} inside={bar.current!} onClose={() => setOpen(null)}><MenuList items={menus[open][1]()} onDone={() => setOpen(null)} /></Popover>}
    </div>
  );
}

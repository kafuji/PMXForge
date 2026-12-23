import type { ReactNode } from "react";
import { togglePanelBody, useEditor } from "../editor.ts";
import { Icon } from "./icons.tsx";

/** 折りたためるパネル。見出しをCtrl+クリックすると、ほかをすべて閉じる。 */
export function Section({ title, count, tools, children }: { title: string; count?: number; tools?: ReactNode; children: ReactNode }) {
  const closed = useEditor((s) => s.closedPanels.includes(title));
  return (
    <section className={`group ${closed ? "closed" : ""}`} data-section={title}>
      <h3><button type="button" aria-expanded={!closed} onClick={(e) => {
        const near = e.currentTarget.closest("[data-area]")?.querySelectorAll<HTMLElement>("[data-section]") ?? [];
        togglePanelBody(title, e.ctrlKey ? [...near].map((el) => el.dataset.section!) : null);
      }}><Icon name="right" size={12} />{title}{count !== undefined && `（${count}）`}</button>{tools}</h3>
      {!closed && children}
    </section>
  );
}

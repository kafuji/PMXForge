/** 画像のファイルを落とせる欄と、3Dビューのモデル。 */
import { useEffect, useRef, useState } from "react";
import type { DragEvent } from "react";
import { attempt, materialAt, setSelection, showDropTarget, useEditor } from "../editor.ts";
import { fileName } from "../text.ts";
import { assignImage, imageFrom, isImage, slotLabels } from "../textures.ts";
import type { ImageFile, TextureSlot } from "../textures.ts";
import { Popover } from "./controls.tsx";
import { MenuList } from "./menus.tsx";
import type { Point } from "./menus.tsx";

/** 落とす前は、ファイルの名前が分からない。TGA やスフィア（.spa、.sph）は種類も分からないので、false になる */
export function draggingImages(data: DataTransfer): boolean {
  // ブラウザから引いた画像には、アドレスなどの文字も付いてくる
  const files = [...data.items].filter((x) => x.kind === "file");
  return files.length > 0 && files.every((x) => x.type.startsWith("image/"));
}

/** 落とされた画像を受け取る。画像でなければ null を返し、画面全体の「落として開く」に任せる */
function take(e: DragEvent, many: boolean): readonly ImageFile[] | null {
  const files = [...e.dataTransfer.files];
  if (files.length === 0 || !files.every((f) => isImage(f.name))) return null;
  e.preventDefault();
  e.stopPropagation();
  if (files.length > 1 && !many) { attempt(() => { throw new Error("ここに落とせる画像は1つです"); }); return []; }
  return files.map(imageFrom);
}
const leaving = (e: DragEvent) => !e.currentTarget.contains(e.relatedTarget as Node | null);

/** 画像を落とせる欄にする。要素には image-drop のクラスを付ける */
export function useImageDrop(run: (images: readonly ImageFile[]) => Promise<void>, many = false) {
  const [over, setOver] = useState(false);
  return { over, drop: {
    onDragOver: () => setOver(true), onDragLeave: (e: DragEvent) => { if (leaving(e)) setOver(false); },
    onDrop: (e: DragEvent) => { setOver(false); const images = take(e, many); if (images?.length) attempt(() => run(images)); },
  } };
}

/** 3Dビューのモデルに落とした画像を、その場所の材質に使う。どこに使うかは、落とした後に選ぶ */
export function useMaterialDrop() {
  const model = useEditor((s) => s.model), [over, setOver] = useState<number | null | undefined>(undefined);
  const [asked, setAsked] = useState<{ at: Point; material: number; image: ImageFile } | null>(null);
  const last = useRef({ x: -1, y: -1, time: 0 });
  // 落とす先を選び終えるまで、その材質を目立たせておく
  const lit = asked?.material ?? over ?? null;
  useEffect(() => {
    if (lit === null) return;
    showDropTarget(lit);
    return () => showDropTarget(null);
  }, [lit]);
  // 選ぶ前にモデルが変わると、番号がずれる
  useEffect(() => setAsked(null), [model]);
  const name = (i: number) => model?.materials[i]?.name || `材質 ${i}`;
  const close = () => setAsked(null);
  return {
    hint: over === undefined ? null : over === null ? "モデルの上に落とすと、その場所の材質に使えます" : `「${name(over)}」に使う`,
    drop: {
      onDragOver: (e: DragEvent) => {
        if (!model || !draggingImages(e.dataTransfer)) return;
        // 動かさなくても続けて届く。調べるたびに描くので、間を空ける
        const { x, y, time } = last.current, now = performance.now();
        if (over !== undefined && ((x === e.clientX && y === e.clientY) || now - time < 60)) return;
        last.current = { x: e.clientX, y: e.clientY, time: now };
        setOver(materialAt(e.clientX, e.clientY));
      },
      onDragLeave: (e: DragEvent) => { if (leaving(e)) setOver(undefined); },
      onDrop: (e: DragEvent) => {
        setOver(undefined);
        const images = model && take(e, false);
        if (!images?.length) return;
        const at = { x: e.clientX, y: e.clientY }, material = materialAt(at.x, at.y);
        attempt(() => {
          if (material === null) throw new Error("画像は、モデルの上に落としてください");
          setAsked({ at, material, image: images[0] });
        });
      },
    },
    menu: asked && model && <Popover anchor={asked.at} onClose={close}><div className="drop-menu">
      <strong>「{name(asked.material)}」に使う</strong><p className="note">{asked.image.name}</p>
      <MenuList onDone={close} items={(Object.keys(slotLabels) as TextureSlot[]).map((slot) => {
        const m = model.materials[asked.material], now = slot === "toon" && m.sharedToon ? `共有 toon${String(m.toon + 1).padStart(2, "0")}` : fileName(model.textures[m[slot]] ?? "") || "なし";
        return { label: `${slotLabels[slot]}（今は ${now}）`, run: () => attempt(async () => { await assignImage([asked.material], slot, asked.image); setSelection("materials", [asked.material]); }) };
      })} />
    </div></Popover>,
  };
}

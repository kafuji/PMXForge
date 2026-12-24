import type { OrbitCamera } from "./camera.ts";
import type { Gizmo } from "./gizmo.ts";

export interface BoxArea { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
export interface PointerHooks {
  readonly click: (event: PointerEvent) => void;
  /** 右ボタンを動かさずに離した */
  readonly menu: (event: PointerEvent) => void;
  /** 範囲選択の枠。done で確定し、area が null なら取り消し */
  readonly box: (area: BoxArea | null, done: boolean, event: PointerEvent | null) => void;
  /** 円形ブラシを使っているか。左ボタンで塗り、ホイールで太さを変える */
  readonly brushing: () => boolean;
  readonly brush: (phase: "start" | "move" | "end" | "cancel", x: number, y: number, erase: boolean) => void;
  readonly brushSize: (factor: number) => void;
  /** カーソルの位置。外に出たら null */
  readonly hover: (at: { x: number; y: number } | null) => void;
  readonly changed: () => void;
}
export interface PointerControl {
  /** 次の左ドラッグを、取っ手の上でも範囲選択にする（Bキー） */
  boxNext(): void;
  /** 範囲選択の途中なら取り消す */
  cancel(): boolean;
  dispose(): void;
}

type Mode = "orbit" | "pan" | "zoom" | "box" | "brush" | "gizmo" | "none";

/**
 * 左クリックで選択、左ドラッグで範囲選択。中ドラッグで視点の移動、右ドラッグかAlt+左ドラッグで回転。
 * Shiftを足すと移動と回転が入れ替わり、Ctrlを足すと拡大になる。
 */
export function attachPointer(element: HTMLElement, camera: OrbitCamera, gizmo: Gizmo, hooks: PointerHooks): PointerControl {
  const pointers = new Map<number, { x: number; y: number }>();
  let mode: Mode = "none", button = -1, moved = false, boxNext = false;
  let start = { x: 0, y: 0 };
  /** 変形を確定・取り消した押し下げから、離すまで */
  let swallow = false;
  const abort = new AbortController();
  const options = { signal: abort.signal }, capture = { signal: abort.signal, capture: true };

  const local = (event: { clientX: number; clientY: number }) => {
    const rect = element.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };
  const fromCenter = (p: { x: number; y: number }): [number, number] => [p.x - element.clientWidth / 2, element.clientHeight / 2 - p.y];
  const area = (p: { x: number; y: number }): BoxArea => ({
    x: Math.min(start.x, p.x), y: Math.min(start.y, p.y), width: Math.abs(p.x - start.x), height: Math.abs(p.y - start.y),
  });
  const viewMode = (event: PointerEvent): Mode => (event.ctrlKey ? "zoom" : (event.button === 1) !== event.shiftKey ? "pan" : "orbit");
  const setCursor = (cursor: string) => { element.style.cursor = cursor; };

  // キー操作の変形中は、どこを押しても確定（左）か取り消し（右）になる
  addEventListener("pointerdown", (event) => {
    if (gizmo.active !== "keys" || event.button === 1) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    swallow = true;
    if (event.button === 2) gizmo.cancel(); else gizmo.commit();
    hooks.changed();
  }, capture);
  for (const type of ["pointerup", "click", "contextmenu", "mousedown", "mouseup"] as const) {
    addEventListener(type, (event) => {
      if (!swallow) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      // 右ボタンでは contextmenu、左ボタンでは click が最後に届く
      if (type === "click" || type === "contextmenu") swallow = false;
      if (type === "pointerup") setTimeout(() => { swallow = false; });
    }, capture);
  }
  addEventListener("pointermove", (event) => {
    if (gizmo.active === "keys" && !pointers.size) { const p = local(event); gizmo.move(p.x, p.y, { ctrl: event.ctrlKey, shift: event.shiftKey }); }
  }, options);

  element.addEventListener("pointerdown", (event) => {
    const p = local(event);
    pointers.set(event.pointerId, p);
    element.setPointerCapture(event.pointerId);
    if (pointers.size > 1) { moved = true; if (mode === "box") hooks.box(null, true, null); if (mode === "brush") hooks.brush("cancel", p.x, p.y, false); mode = "none"; return; }
    start = p;
    moved = false;
    button = event.button;
    if (event.pointerType === "touch") mode = "orbit";
    else if (button === 1) { event.preventDefault(); mode = viewMode(event); }
    else if (button === 2) mode = viewMode(event);
    else if (event.altKey) mode = viewMode(event);
    else if (hooks.brushing()) { mode = "brush"; hooks.brush("start", p.x, p.y, event.shiftKey); hooks.changed(); }
    else if (!boxNext && gizmo.grab(p.x, p.y)) { mode = "gizmo"; hooks.changed(); }
    else mode = "box";
  }, options);
  // 中ボタンの自動スクロールを止める
  element.addEventListener("mousedown", (event) => { if (event.button === 1) event.preventDefault(); }, options);

  element.addEventListener("pointermove", (event) => {
    const last = pointers.get(event.pointerId), next = local(event);
    hooks.hover(next);
    if (!last) {
      if (!gizmo.active) setCursor(boxNext || hooks.brushing() ? "crosshair" : gizmo.hover(next.x, next.y) ? "grab" : "");
      return;
    }
    const height = element.clientHeight || 1;
    if (pointers.size === 1) {
      const limit = event.pointerType === "mouse" ? 3 : 8;
      if (!moved && Math.hypot(next.x - start.x, next.y - start.y) < limit) return;
      if (mode === "box" && !moved) setCursor("crosshair");
      moved = true;
      const dx = next.x - last.x, dy = next.y - last.y;
      if (mode === "pan") camera.pan(dx, dy, height);
      else if (mode === "zoom") camera.zoom(Math.exp(dy * 0.006), 0, 0, height);
      else if (mode === "orbit") camera.orbit(dx, dy, height);
      else if (mode === "gizmo") gizmo.move(next.x, next.y, { ctrl: event.ctrlKey, shift: event.shiftKey });
      else if (mode === "brush") hooks.brush("move", next.x, next.y, false);
      else if (mode === "box") hooks.box(area(next), false, event);
    } else if (pointers.size === 2) {
      const other = [...pointers].find(([id]) => id !== event.pointerId)![1];
      const before = Math.hypot(last.x - other.x, last.y - other.y), after = Math.hypot(next.x - other.x, next.y - other.y);
      camera.pan((next.x - last.x) / 2, (next.y - last.y) / 2, height);
      if (before > 8 && after > 8) camera.zoom(before / after, ...fromCenter({ x: (next.x + other.x) / 2, y: (next.y + other.y) / 2 }), height);
    }
    pointers.set(event.pointerId, next);
    hooks.changed();
  }, options);

  const release = (event: PointerEvent, cancelled: boolean) => {
    if (!pointers.delete(event.pointerId) || pointers.size) return;
    const finished = mode;
    mode = "none";
    boxNext = false;
    setCursor("");
    if (finished === "gizmo") { if (cancelled) gizmo.cancel(); else gizmo.commit(); return; }
    if (finished === "brush") { const p = local(event); hooks.brush(cancelled ? "cancel" : "end", p.x, p.y, false); hooks.changed(); return; }
    if (finished === "box" && moved) { hooks.box(cancelled ? null : area(local(event)), true, event); return; }
    if (cancelled || moved) return;
    if (button === 0) hooks.click(event);
    if (button === 2) hooks.menu(event);
  };
  element.addEventListener("pointerup", (event) => release(event, false), options);
  element.addEventListener("pointercancel", (event) => release(event, true), options);
  element.addEventListener("pointerleave", () => hooks.hover(null), options);
  element.addEventListener("contextmenu", (event) => event.preventDefault(), options);
  element.addEventListener("wheel", (event) => {
    event.preventDefault();
    const pixels = event.deltaY * (event.deltaMode === 1 ? 33 : event.deltaMode === 2 ? 400 : 1);
    // トラックパッドのピンチは ctrlKey 付きの小さな値で届く
    if (hooks.brushing() && !event.ctrlKey) { hooks.brushSize(pixels < 0 ? 1.1 : 1 / 1.1); return; }
    const factor = Math.exp(Math.max(-240, Math.min(240, pixels)) * (event.ctrlKey ? 0.008 : 0.0016));
    camera.zoom(factor, ...fromCenter(local(event)), element.clientHeight || 1);
    hooks.changed();
  }, { passive: false, signal: abort.signal });

  return {
    boxNext: () => { boxNext = true; setCursor("crosshair"); },
    cancel: () => {
      const waiting = boxNext, dragging = mode === "box" && moved;
      boxNext = false;
      setCursor("");
      if (dragging) { mode = "none"; hooks.box(null, true, null); }
      if (mode === "brush") { mode = "none"; hooks.brush("cancel", 0, 0, false); return true; }
      if (mode === "gizmo") { mode = "none"; gizmo.cancel(); return true; }
      return waiting || dragging;
    },
    dispose: () => abort.abort(),
  };
}

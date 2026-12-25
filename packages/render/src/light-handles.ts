/** 3Dビューの中で灯りをつかんで動かすための、番号の付いた玉。向きは光の窓でも数値で決められるので、キー操作はそちらに任せる */
export interface PlacedLight {
  readonly index: number;
  readonly x: number;
  readonly y: number;
  readonly color: string;
  /** モデルの向こう側にあるか */
  readonly behind: boolean;
  readonly selected: boolean;
  /** 今の式で効かないか */
  readonly idle: boolean;
}

export class LightHandles {
  readonly root = document.createElement("div");
  onStart: ((index: number) => void) | null = null;
  onMove: ((dx: number, dy: number) => void) | null = null;
  onEnd: (() => void) | null = null;

  constructor() {
    this.root.style.cssText = "position:absolute;inset:0;overflow:hidden;pointer-events:none";
    this.root.className = "light-handles";
  }

  place(lights: readonly PlacedLight[]): void {
    while (this.root.childElementCount > lights.length) this.root.lastElementChild!.remove();
    while (this.root.childElementCount < lights.length) this.root.append(this.create());
    lights.forEach(({ index, x, y, color, behind, selected, idle }, i) => {
      const handle = this.root.children[i] as HTMLElement, { style } = handle;
      handle.dataset.light = handle.textContent = String(index + 1);
      handle.title = `灯り${index + 1}（ドラッグでモデルのまわりを回る）`;
      style.transform = `translate(${x - 13}px,${y - 13}px)`;
      style.background = color;
      style.opacity = idle ? "0.35" : behind ? "0.6" : "1";
      style.borderStyle = behind ? "dashed" : "solid";
      style.outline = selected ? "2px solid #ff9a4d" : "none";
    });
  }

  private create(): HTMLElement {
    const handle = document.createElement("div");
    handle.style.cssText = "position:absolute;left:0;top:0;box-sizing:border-box;width:26px;height:26px;border:2px solid #222;border-radius:50%;box-shadow:0 0 0 1.5px #fff,0 0 12px 3px #fff8;outline-offset:3px;color:#161616;font:700 12px/22px system-ui,sans-serif;text-align:center;text-shadow:0 0 3px #fff,0 0 3px #fff;cursor:grab;pointer-events:auto;touch-action:none;user-select:none";
    let at: { x: number; y: number } | null = null;
    const end = () => { if (at) { at = null; handle.style.cursor = "grab"; this.onEnd?.(); } };
    handle.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      handle.setPointerCapture(e.pointerId);
      handle.style.cursor = "grabbing";
      at = { x: e.clientX, y: e.clientY };
      this.onStart?.(Number(handle.dataset.light) - 1);
    });
    handle.addEventListener("pointermove", (e) => {
      if (!at) return;
      const dx = e.clientX - at.x, dy = e.clientY - at.y;
      at = { x: e.clientX, y: e.clientY };
      this.onMove?.(dx, dy);
    });
    handle.addEventListener("lostpointercapture", end);
    return handle;
  }
}

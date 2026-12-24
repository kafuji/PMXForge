/** 利用者が指した所に出す、番号の札。左下の角が、指した所に当たる */
import type { Theme } from "./theme.ts";

const size = 20;
const css = (rgb: readonly number[]) => `rgb(${rgb.map((v) => Math.round(v * 255)).join(" ")})`;
/** 札の色の上で読める、数字と縁の色 */
const ink = ([r, g, b]: readonly number[]) => (r * 0.3 + g * 0.59 + b * 0.11 > 0.55 ? "#161616" : "#fff");

type Point = { readonly x: number; readonly y: number };
/** 点が、線分 a-b から radius 以内にあるか */
export function nearSegment(p: Point, a: Point, b: Point, radius: number): boolean {
  const dx = b.x - a.x, dy = b.y - a.y, length = dx * dx + dy * dy;
  const t = length > 0 ? Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length)) : 0;
  return (p.x - a.x - dx * t) ** 2 + (p.y - a.y - dy * t) ** 2 <= radius * radius;
}

export class MarkBadges {
  readonly root = document.createElement("div");

  constructor() { this.root.style.cssText = "position:absolute;inset:0;overflow:hidden;pointer-events:none"; }

  setTheme({ mark }: Theme): void {
    this.root.style.setProperty("--mark", css(mark));
    this.root.style.setProperty("--ink", ink(mark));
  }

  place(marks: readonly { number: number; x: number; y: number }[]): void {
    while (this.root.childElementCount > marks.length) this.root.lastElementChild!.remove();
    while (this.root.childElementCount < marks.length) {
      const badge = document.createElement("div");
      badge.style.cssText = `position:absolute;left:0;top:${-size}px;width:${size}px;height:${size}px;border-radius:50% 50% 50% 0;background:var(--mark);color:var(--ink);box-shadow:0 0 0 1.5px var(--ink);font:700 12px/${size}px system-ui,sans-serif;text-align:center`;
      this.root.append(badge);
    }
    marks.forEach(({ number, x, y }, i) => {
      const badge = this.root.children[i] as HTMLElement;
      badge.textContent = String(number);
      badge.style.transform = `translate(${x}px,${y}px)`;
    });
  }
}

/** 画像に、画面と同じ札を描く */
export function drawBadge(context: OffscreenCanvasRenderingContext2D, number: number, x: number, y: number, scale: number, { mark }: Theme): void {
  const side = size * scale, r = side / 2;
  context.beginPath();
  context.roundRect(x, y - side, side, side, [r, r, r, 0]);
  context.fillStyle = css(mark);
  context.fill();
  context.lineWidth = 1.5 * scale;
  context.strokeStyle = context.fillStyle = ink(mark);
  context.stroke();
  context.font = `700 ${12 * scale}px system-ui, sans-serif`;
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.fillText(String(number), x + r, y - r);
}

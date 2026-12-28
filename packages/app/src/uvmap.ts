/** テクスチャの上に、UVの線を重ねた図を作る。AIの view_uv だけが使う。 */
import { faceRanges, selectMesh } from "@pmxforge/core";
import type { MeshSelector, PmxModel } from "@pmxforge/core";

export interface UvMapOptions { readonly where: MeshSelector; readonly texture?: number; readonly zoom?: boolean; readonly size: number }
const front = "#ffb000", mirrored = "#00d5ff";

export async function drawUvMap(model: PmxModel, { where, texture, zoom = false, size }: UvMapOptions, load: (path: string) => Promise<ImageBitmap | null>): Promise<{ image: Blob; about: object }> {
  const chosen = new Set(selectMesh(model, where).faces), { indices, vertices: { uvs } } = model;
  if (chosen.size === 0) throw new Error("where に合う面がありません");
  const ranges = faceRanges(model), has = model.materials.map((_, m) => { for (let f = ranges[m][0] / 3; f < ranges[m][1] / 3; f++) if (chosen.has(f)) return true; return false; });
  const index = texture ?? model.materials.find((x, m) => has[m] && x.texture >= 0)?.texture ?? -1, path = model.textures[index];
  if (texture !== undefined && path === undefined) throw new Error(`テクスチャ ${texture} はありません`);
  const image = path === undefined ? null : await load(path);

  let [left, top, right, bottom] = zoom ? [Infinity, Infinity, -Infinity, -Infinity] : [0, 0, 1, 1];
  for (const f of chosen) for (let k = 0; k < 3; k++) {
    const i = indices[f * 3 + k] * 2;
    left = Math.min(left, uvs[i]); right = Math.max(right, uvs[i]); top = Math.min(top, uvs[i + 1]); bottom = Math.max(bottom, uvs[i + 1]);
  }
  const pad = Math.max(right - left, bottom - top, 1e-4) * (zoom ? 0.08 : 0);
  [left, top, right, bottom] = [left - pad, top - pad, right + pad, bottom + pad];
  // 遠くへ飛んだUVがあっても、絵が見える大きさにとどめる
  const wide = Math.min(right - left, 4), high = Math.min(bottom - top, 4), aspect = image ? image.width / image.height : 1, scale = size / Math.max(wide * aspect, high);
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(wide * aspect * scale)), Math.max(1, Math.round(high * scale))), context = canvas.getContext("2d")!;
  const x = (u: number) => (u - left) * aspect * scale, y = (v: number) => (v - top) * scale;
  context.fillStyle = "#777";
  context.fillRect(0, 0, canvas.width, canvas.height);
  if (image) for (let u = Math.floor(left); u < left + wide; u++) for (let v = Math.floor(top); v < top + high; v++) context.drawImage(image, x(u), y(v), aspect * scale, scale);
  image?.close();
  context.strokeStyle = "#ff3b6b";
  context.lineWidth = 2;
  context.strokeRect(x(0), y(0), aspect * scale, scale);

  const others = new Path2D(), ahead = new Path2D(), behind = new Path2D();
  model.materials.forEach((material, m) => {
    if (!has[m] && material.texture !== index) return;
    for (let f = ranges[m][0] / 3; f < ranges[m][1] / 3; f++) {
      const [a, b, c] = [0, 1, 2].map((k) => { const i = indices[f * 3 + k] * 2; return [uvs[i], uvs[i + 1]] as const; });
      const line = !chosen.has(f) ? others : (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]) < 0 ? behind : ahead;
      line.moveTo(x(a[0]), y(a[1])); line.lineTo(x(b[0]), y(b[1])); line.lineTo(x(c[0]), y(c[1])); line.closePath();
    }
  });
  for (const [line, color, width] of [[others, "#0006", 1], [ahead, "#000a", 2.5], [behind, "#000a", 2.5], [ahead, front, 1], [behind, mirrored, 1]] as const) { context.strokeStyle = color; context.lineWidth = width; context.stroke(line); }
  return {
    image: await canvas.convertToBlob({ type: "image/png" }),
    about: {
      texture: path === undefined ? null : { index, path, found: image !== null }, faces: chosen.size, materials: model.materials.flatMap((x, m) => (has[m] ? [x.name] : [])),
      shown: { min: [left, top].map((n) => Number(n.toFixed(4))), max: [left + wide, top + high].map((n) => Number(n.toFixed(4))) },
      legend: "橙: 選んだ面、水色: 選んだ面のうち左右逆に貼られたもの、黒い細線: 同じテクスチャを使うほかの面、赤い枠: 0〜1",
    },
  };
}

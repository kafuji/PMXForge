/** UVの計算。UVは左上が (0, 0) で、下へ行くほど v が増える。 */
import type { PmxModel } from "../model.ts";
import { Groups } from "../mesh.ts";
import type { Topology } from "./topology.ts";

/** 符号付きの広さの2倍 */
export function uvArea(uvs: ArrayLike<number>, indices: ArrayLike<number>, f: number): number {
  const [a, b, c] = [indices[f * 3] * 2, indices[f * 3 + 1] * 2, indices[f * 3 + 2] * 2];
  return (uvs[b] - uvs[a]) * (uvs[c + 1] - uvs[a + 1]) - (uvs[c] - uvs[a]) * (uvs[b + 1] - uvs[a + 1]);
}
export function outsideFaces({ model: { indices, vertices: { uvs } }, faceCount }: Topology): number[] {
  const out: number[] = [], edge = 1e-3;
  for (let f = 0; f < faceCount; f++) if ([0, 1, 2].some((k) => { const i = indices[f * 3 + k] * 2; return !(uvs[i] >= -edge && uvs[i] <= 1 + edge && uvs[i + 1] >= -edge && uvs[i + 1] <= 1 + edge); })) out.push(f);
  return out;
}
/** 表から見て、絵が左右逆になる面。表は時計回りで、v は下向き */
export function mirroredFaces({ model: { indices, vertices: { uvs } }, faceCount }: Topology): number[] {
  const out: number[] = [];
  for (let f = 0; f < faceCount; f++) if (uvArea(uvs, indices, f) < -1e-10) out.push(f);
  return out;
}

const grid = 1024;
/** 同じ材質の、別の面と重なる面。升目の中心がどちらの面にも入るかで見るので、縁が触れるだけでは数えない */
export function crossed({ model: { indices, materials, vertices: { uvs } }, faceCount, material }: Topology): number[] {
  const out = new Set<number>(), owner = new Int32Array(grid * grid), lists: number[][] = materials.map(() => []);
  for (let f = 0; f < faceCount; f++) if (material[f] >= 0) lists[material[f]].push(f);
  for (const list of lists) {
    owner.fill(-1);
    for (const f of list) {
      const area = uvArea(uvs, indices, f);
      if (Math.abs(area) < 1e-10) continue;
      const [a, b, c] = [indices[f * 3] * 2, indices[f * 3 + 1] * 2, indices[f * 3 + 2] * 2], sign = Math.sign(area);
      const ax = uvs[a] * grid, ay = uvs[a + 1] * grid, bx = uvs[b] * grid, by = uvs[b + 1] * grid, cx = uvs[c] * grid, cy = uvs[c + 1] * grid;
      const left = Math.min(ax, bx, cx), right = Math.max(ax, bx, cx), top = Math.min(ay, by, cy), bottom = Math.max(ay, by, cy);
      // くり返しで何枚分も広がる面は、重なって当たり前なので見ない
      if (!(right - left <= grid && bottom - top <= grid)) continue;
      for (let y = Math.ceil(top - 0.5); y + 0.5 <= bottom; y++) for (let x = Math.ceil(left - 0.5); x + 0.5 <= right; x++) {
        const px = x + 0.5, py = y + 0.5;
        if (!(((bx - ax) * (py - ay) - (by - ay) * (px - ax)) * sign > 1e-3 && ((cx - bx) * (py - by) - (cy - by) * (px - bx)) * sign > 1e-3 && ((ax - cx) * (py - cy) - (ay - cy) * (px - cx)) * sign > 1e-3)) continue;
        const at = (((y % grid) + grid) % grid) * grid + (((x % grid) + grid) % grid);
        if (owner[at] >= 0 && owner[at] !== f) { out.add(f); out.add(owner[at]); }
        owner[at] = f;
      }
    }
  }
  return [...out].sort((a, b) => a - b);
}

/** UVの上でつながった面のかたまり。頂点の番号でまとめ、位置もUVも同じ頂点はつながっているとみなす */
export function uvIslands({ model, mesh, faceCount }: Topology, faces: ReadonlySet<number> | null = null): Groups {
  const { indices, vertices: { count, uvs } } = model as PmxModel, groups = new Groups(count);
  for (let f = 0; f < faceCount; f++) if (!faces || faces.has(f)) { groups.join(indices[f * 3], indices[f * 3 + 1]); groups.join(indices[f * 3], indices[f * 3 + 2]); }
  for (const list of mesh.seams) for (let a = 0; a < list.length; a++) for (let b = a + 1; b < list.length; b++) {
    const [i, j] = [list[a] * 2, list[b] * 2];
    if (Math.abs(uvs[i] - uvs[j]) < 1e-5 && Math.abs(uvs[i + 1] - uvs[j + 1]) < 1e-5) groups.join(list[a], list[b]);
  }
  return groups;
}

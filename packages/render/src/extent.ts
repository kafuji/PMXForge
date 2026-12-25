/** モデルの広がり。ボーンごとに、動かす頂点を囲む球を覚えておき、今の姿勢での範囲を頂点を見ずに求める。 */
import type { PmxModel, PmxVertexOffsets, Vec3 } from "@pmxforge/core";

export class Extent {
  private vertices: PmxModel["vertices"] | null = null;
  private morphs: PmxModel["morphs"] | null = null;
  /** ボーンごとの球（中心 x, y, z と半径）。動かす頂点がなければ半径は負。最後の1つは、どのボーンにも付かない頂点 */
  private spheres = new Float32Array(0);
  /** 初めの姿勢での、中心から隅までの長さ。モデルがなければ人の大きさとみなす */
  size = 12;
  /** 初めの姿勢での中心（PMXの座標系） */
  center: Vec3 = [0, 10, 0];

  update(model: PmxModel | null): void {
    if (!model) { this.vertices = this.morphs = null; this.spheres = new Float32Array(0); this.size = 12; this.center = [0, 10, 0]; return; }
    if (this.vertices === model.vertices && this.morphs === model.morphs && this.spheres.length === (model.bones.length + 1) * 4) return;
    this.vertices = model.vertices;
    this.morphs = model.morphs;
    const { positions, boneIndices, boneWeights, count } = model.vertices, bones = model.bones.length;
    const boxes = new Float32Array((bones + 1) * 6).map((_, i) => (i % 6 < 3 ? Infinity : -Infinity)), all = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    const moves = morphReach(model);
    for (let v = 0; v < count; v++) {
      const move = moves?.[v] ?? 0;
      for (let k = 0; k < 3; k++) {
        const x = positions[v * 3 + k];
        if (x < all[k]) all[k] = x;
        if (x > all[k + 3]) all[k + 3] = x;
      }
      for (let b = v * 4; b < v * 4 + 4; b++) {
        if (!boneWeights[b]) continue;
        const bone = boneIndices[b], at = (bone >= 0 && bone < bones ? bone : bones) * 6;
        for (let k = 0; k < 3; k++) {
          const x = positions[v * 3 + k];
          if (x - move < boxes[at + k]) boxes[at + k] = x - move;
          if (x + move > boxes[at + k + 3]) boxes[at + k + 3] = x + move;
        }
      }
    }
    this.spheres = new Float32Array((bones + 1) * 4);
    for (let i = 0; i <= bones; i++) {
      const [x0, y0, z0, x1, y1, z1] = boxes.subarray(i * 6, i * 6 + 6), radius = Math.hypot(x1 - x0, y1 - y0, z1 - z0) / 2;
      this.spheres.set(Number.isFinite(radius) ? [(x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2, radius] : [0, 0, 0, -1], i * 4);
    }
    const size = Math.hypot(all[3] - all[0], all[4] - all[1], all[5] - all[2]) / 2;
    this.size = Number.isFinite(size) && size > 1e-4 ? size : 12;
    this.center = Number.isFinite(size) ? [(all[0] + all[3]) / 2, (all[1] + all[4]) / 2, (all[2] + all[5]) / 2] : [0, 10, 0];
  }

  /** 平面 ax + by + cz + d からの距離の範囲（PMXの座標系）。頂点がなければ null */
  range(skinMatrices: Float32Array, a: number, b: number, c: number, d: number): [min: number, max: number] | null {
    const { spheres } = this;
    let min = Infinity, max = -Infinity;
    for (let i = 0; i < spheres.length; i += 4) {
      const radius = spheres[i + 3], m = i * 4;
      if (radius < 0) continue;
      let x = spheres[i], y = spheres[i + 1], z = spheres[i + 2];
      if (m + 16 <= skinMatrices.length) {
        const e = skinMatrices;
        [x, y, z] = [e[m] * x + e[m + 4] * y + e[m + 8] * z + e[m + 12], e[m + 1] * x + e[m + 5] * y + e[m + 9] * z + e[m + 13], e[m + 2] * x + e[m + 6] * y + e[m + 10] * z + e[m + 14]];
      }
      const at = a * x + b * y + c * z + d;
      if (at - radius < min) min = at - radius;
      if (at + radius > max) max = at + radius;
    }
    return min <= max ? [min, max] : null;
  }
}

/** 頂点ごとの、頂点モーフで動く長さの上限 */
function morphReach(model: PmxModel): Float32Array | null {
  const morphs = model.morphs.filter((m) => m.type === 1);
  if (morphs.length === 0) return null;
  const reach = new Float32Array(model.vertices.count);
  for (const { offsets } of morphs) {
    const { indices, values } = offsets as PmxVertexOffsets;
    for (let i = 0; i < indices.length; i++) {
      const length = Math.hypot(values[i * 3], values[i * 3 + 1], values[i * 3 + 2]);
      if (length > reach[indices[i]]) reach[indices[i]] = length;
    }
  }
  return reach;
}

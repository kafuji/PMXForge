/** 面の向きから法線を計算する。 */
import type { Vec3 } from "../model.ts";
import { at3, degrees, dot, faceNormal, plus, sub, unit } from "./topology.ts";
import type { Topology } from "./topology.ts";

/** 角の大きさで重みを付けるので、三角形の分け方に左右されにくい */
function corner(positions: ArrayLike<number>, indices: ArrayLike<number>, face: number, k: number): number {
  const p = at3(positions, indices[face * 3 + k]), a = unit(sub(at3(positions, indices[face * 3 + (k + 1) % 3]), p)), b = unit(sub(at3(positions, indices[face * 3 + (k + 2) % 3]), p));
  return a && b ? degrees(dot(a, b)) : 0;
}

/** 同じ面の集まりで、何度も法線を計算する */
export class NormalMaker {
  readonly #topology: Topology;
  readonly #limit: number;
  /** どの面を一緒にならすかは、初めの形で決める。形を動かした前後で比べられる */
  readonly #basis: readonly (Vec3 | null)[];
  /** sharp 度より大きく折れた所は、角として残す。表裏を重ねた面も、これで混ざらない */
  constructor(topology: Topology, sharp: number) {
    this.#topology = topology;
    this.#limit = Math.cos(Math.min(180, sharp) * Math.PI / 180) - 1e-6;
    const { model: { vertices: { positions }, indices } } = topology;
    this.#basis = Array.from({ length: topology.faceCount }, (_, f) => unit(faceNormal(positions, indices, f)));
  }
  /** 頂点の法線。面がなければ null */
  at(vertex: number, positions: ArrayLike<number> = this.#topology.model.vertices.positions): Vec3 | null {
    const { mesh: { point }, vertexFaces, pointFaces } = this.#topology, own = this.#sum(vertexFaces.of(vertex), (i) => i === vertex, this.#topology.model.vertices.positions, null), base = unit(own);
    if (!base) return null;
    return unit(this.#sum(pointFaces.of(point[vertex]), (i) => point[i] === point[vertex], positions, base));
  }
  #sum(faces: Int32Array, is: (vertex: number) => boolean, positions: ArrayLike<number>, base: Vec3 | null): Vec3 {
    const { indices } = this.#topology.model;
    let sum: Vec3 = [0, 0, 0], last = -1;
    for (const f of faces) {
      const basis = this.#basis[f];
      if (f === last || !basis || (base && dot(basis, base) < this.#limit)) continue;
      last = f;
      const n = unit(faceNormal(positions, indices, f));
      if (n) for (let k = 0; k < 3; k++) if (is(indices[f * 3 + k])) sum = plus(sum, n, corner(positions, indices, f, k));
    }
    return sum;
  }
}

/** a を b に向ける最小の回転を、v に掛ける */
export function turn(v: Vec3, a: Vec3, b: Vec3): Vec3 {
  const c = dot(a, b);
  if (c > 1 - 1e-9) return v;
  // 真後ろへ回す向きは決められない
  if (c < -1 + 1e-6) return [-v[0], -v[1], -v[2]];
  const x = a[1] * b[2] - a[2] * b[1], y = a[2] * b[0] - a[0] * b[2], z = a[0] * b[1] - a[1] * b[0], k = (x * v[0] + y * v[1] + z * v[2]) / (1 + c);
  return [v[0] * c + y * v[2] - z * v[1] + x * k, v[1] * c + z * v[0] - x * v[2] + y * k, v[2] * c + x * v[1] - y * v[0] + z * k];
}

/** 形を変えた頂点と周りの法線を、面の傾きが変わった分だけ回す。手で整えた法線の癖は残る */
export function carryNormals(topology: Topology, positions: Float32Array, moved: ReadonlySet<number>): Float32Array {
  const { model: { vertices, indices }, mesh: { point }, pointFaces, pointVertices } = topology, maker = new NormalMaker(topology, 80), normals = vertices.normals.slice(), touched = new Set<number>();
  for (const v of moved) for (const f of pointFaces.of(point[v])) for (let k = 0; k < 3; k++) for (const w of pointVertices.of(point[indices[f * 3 + k]])) touched.add(w);
  for (const v of touched) {
    const before = maker.at(v), after = maker.at(v, positions), old = unit(at3(normals, v));
    if (before && after && old) normals.set(turn(old, before, after), v * 3);
  }
  return normals;
}

/** 頂点・面・法線・UV・ウェイトの編集。編集コマンド editMesh の中身。 */
import { CommandError, fail, select } from "../commands.ts";
import type { Selector } from "../commands.ts";
import { NearFaces } from "../mesh.ts";
import type { Near } from "../mesh.ts";
import { origin } from "../model.ts";
import type { PmxModel, Vec2, Vec3 } from "../model.ts";
import { compactVertices, remapReferences } from "../references.ts";
import { setWeights, weightsOf } from "../weights.ts";
import { addVertices, refuseSoftBody, replaceFaces } from "./build.ts";
import type { Mix } from "./build.ts";
import { carryNormals, NormalMaker, turn } from "./normals.ts";
import { sameVertex } from "./problems.ts";
import { isNumbers, pick, vector } from "./select.ts";
import type { MeshSelector, Picked } from "./select.ts";
import { at3, boundsOf, dot, faceNormal, heightOf, mixed, plus, sub, Topology, unit } from "./topology.ts";
import { uvArea, uvIslands } from "./uv.ts";

type Center<V> = V | "center";
/** 角度はどれも度 */
export type MeshEdit =
  // 形
  | { readonly edit: "transform"; readonly move?: Vec3; readonly rotateDegrees?: Vec3; readonly scale?: number | Vec3; readonly pivot?: Center<Vec3>; readonly falloff?: number }
  | { readonly edit: "push"; readonly distance: number; readonly falloff?: number }
  | { readonly edit: "smooth"; readonly times?: number; readonly strength?: number; readonly keepVolume?: boolean }
  | { readonly edit: "liftOff"; readonly from: MeshSelector; readonly gap?: number; readonly reach?: number; readonly falloff?: number }
  | { readonly edit: "weld"; readonly distance?: number; readonly acrossSeams?: boolean }
  | { readonly edit: "subdivide"; readonly round?: number }
  | { readonly edit: "deleteFaces" }
  | { readonly edit: "separate"; readonly name?: string }
  | { readonly edit: "duplicateFaces"; readonly name?: string; readonly flip?: boolean; readonly push?: number }
  | { readonly edit: "flipFaces"; readonly normals?: boolean }
  // 法線
  | { readonly edit: "recalcNormals"; readonly sharpDegrees?: number; readonly split?: boolean; readonly strength?: number }
  | { readonly edit: "repairNormals" }
  | { readonly edit: "smoothNormals"; readonly times?: number; readonly strength?: number }
  | { readonly edit: "copyNormals"; readonly from: MeshSelector; readonly reach?: number; readonly strength?: number }
  | { readonly edit: "aimNormals"; readonly center?: Center<Vec3>; readonly direction?: Vec3; readonly strength?: number }
  // UV
  | { readonly edit: "transformUv"; readonly move?: Vec2; readonly rotateDegrees?: number; readonly scale?: number | Vec2; readonly pivot?: Center<Vec2> }
  | { readonly edit: "fitUv"; readonly min: Vec2; readonly max: Vec2; readonly keepAspect?: boolean }
  | { readonly edit: "wrapUv" }
  | { readonly edit: "projectUv"; readonly direction: Vec3; readonly up?: Vec3; readonly unitsPerTexture?: number }
  | { readonly edit: "relaxUv"; readonly times?: number; readonly strength?: number }
  // ウェイト
  | { readonly edit: "setWeights"; readonly bones: readonly { readonly name: string; readonly weight: number }[]; readonly strength?: number; readonly falloff?: number }
  | { readonly edit: "smoothWeights"; readonly times?: number; readonly strength?: number }
  | { readonly edit: "copyWeights"; readonly from: MeshSelector; readonly reach?: number; readonly strength?: number };
export type MeshCommand = { readonly op: "editMesh"; readonly where: MeshSelector } & MeshEdit;

const allowed: Readonly<Record<MeshEdit["edit"], string>> = {
  transform: "move rotateDegrees scale pivot falloff", push: "distance falloff", smooth: "times strength keepVolume", liftOff: "from gap reach falloff", weld: "distance acrossSeams", subdivide: "round",
  deleteFaces: "", separate: "name", duplicateFaces: "name flip push", flipFaces: "normals",
  recalcNormals: "sharpDegrees split strength", repairNormals: "", smoothNormals: "times strength", copyNormals: "from reach strength", aimNormals: "center direction strength",
  transformUv: "move rotateDegrees scale pivot", fitUv: "min max keepAspect", wrapUv: "", projectUv: "direction up unitsPerTexture", relaxUv: "times strength",
  setWeights: "bones strength falloff", smoothWeights: "times strength", copyWeights: "from reach strength",
};
export const meshEdits = Object.keys(allowed) as MeshEdit["edit"][];

const num = (v: unknown, name: string, fallback: number, min = -Infinity, max = Infinity): number => {
  if (v === undefined) return fallback;
  if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max) return fail(`${name} は${min > -Infinity ? `${min}以上` : ""}${max < Infinity ? `${max}以下` : ""}の数値にしてください: ${JSON.stringify(v)}`);
  return v;
};
const pair = (v: unknown, name: string): Vec2 => (isNumbers(v, 2) ? v as unknown as Vec2 : fail(`${name} は2つの数値の配列にしてください`));
const times = (v: unknown, fallback: number) => Math.round(num(v, "times", fallback, 1, 200));
const strengthOf = (v: unknown, fallback = 1) => num(v, "strength", fallback, 0, 1);

export function editMesh(model: PmxModel, c: MeshCommand): PmxModel {
  const known = Object.hasOwn(allowed, c.edit) ? allowed[c.edit].split(" ") : fail(`edit は ${meshEdits.join(", ")} のどれかです`);
  const unknown = Object.keys(c).find((k) => !["op", "where", "edit", ...known].includes(k));
  if (unknown) fail(`${c.edit} に「${unknown}」は使えません（使える項目: ${known.filter(Boolean).join(", ") || "なし"}）`);
  const topology = new Topology(model), picked = pick(topology, c.where);
  if (picked.vertices.size === 0) return fail("where に合う頂点がありません");
  const next = new Editor(topology, picked).run(c);
  if (next.vertices.positions.some((x) => !Number.isFinite(x)) || next.vertices.normals.some((x, i) => !Number.isFinite(x) && next.vertices.normals.length === model.vertices.normals.length && Number.isFinite(model.vertices.normals[i]))) throw new CommandError("計算の結果が数値になりませんでした");
  return next;
}

/** X、Y、Z の軸の順に回す */
function rotator(angles: Vec3): (v: Vec3) => Vec3 {
  const [x, y, z] = angles.map((a) => a * Math.PI / 180), [cx, sx, cy, sy, cz, sz] = [Math.cos(x), Math.sin(x), Math.cos(y), Math.sin(y), Math.cos(z), Math.sin(z)];
  return ([a, b, c]) => {
    [b, c] = [b * cx - c * sx, b * sx + c * cx];
    [a, c] = [a * cy + c * sy, c * cy - a * sy];
    [a, b] = [a * cz - b * sz, a * sz + b * cz];
    return [a, b, c];
  };
}

class Editor {
  readonly #t: Topology;
  readonly #p: Picked;
  readonly #m: PmxModel;
  constructor(topology: Topology, picked: Picked) { this.#t = topology; this.#p = picked; this.#m = topology.model; }

  run(c: MeshEdit): PmxModel {
    switch (c.edit) {
      case "transform": return this.#transform(c);
      case "push": { const by = num(c.distance, "distance", NaN), along = this.#pointNormals(); return this.#move((p) => plus([0, 0, 0], along(p), Number.isNaN(by) ? fail("distance を指定してください") : by), c.falloff); }
      case "smooth": return this.#smooth(c);
      case "liftOff": return this.#liftOff(c);
      case "weld": return this.#weld(c);
      case "subdivide": return this.#subdivide(num(c.round, "round", 0, 0, 1));
      case "deleteFaces": { const { faces } = this.#needFaces(); return compactVertices(replaceFaces(this.#m, this.#t.material, (f) => (faces.has(f) ? [] : this.#corners(f)))); }
      case "separate": return this.#toNewMaterials(this.#m, this.#needFaces().faces, c.name, "");
      case "duplicateFaces": return this.#duplicate(c);
      case "flipFaces": return this.#flip(c.normals ?? false);
      case "recalcNormals": return this.#recalc(c);
      case "repairNormals": return this.#repair();
      case "smoothNormals": return this.#smoothNormals(times(c.times, 3), strengthOf(c.strength, 0.5));
      case "copyNormals": return this.#copyNormals(c);
      case "aimNormals": return this.#aim(c);
      case "transformUv": return this.#transformUv(c);
      case "fitUv": return this.#fitUv(c);
      case "wrapUv": return this.#wrapUv();
      case "projectUv": return this.#projectUv(c);
      case "relaxUv": return this.#relaxUv(times(c.times, 20), strengthOf(c.strength, 0.5));
      case "setWeights": return this.#setWeights(c);
      case "smoothWeights": return this.#smoothWeights(times(c.times, 3), strengthOf(c.strength, 0.5));
      case "copyWeights": return this.#copyWeights(c);
    }
  }

  // ---- 共通 ----

  #corners(f: number): [number, number, number] { const { indices } = this.#m; return [indices[f * 3], indices[f * 3 + 1], indices[f * 3 + 2]]; }
  #needFaces(): Picked { return this.#p.faces.size > 0 ? this.#p : fail("3つの頂点がすべて where に合う面がありません"); }
  #points(): Set<number> { const { point } = this.#t.mesh; return new Set([...this.#p.vertices].map((v) => point[v])); }
  /** 選んだ点を1、そこから面に沿って離れるほど0に近い強さにする */
  #reach(falloff: number): Map<number, number> {
    const chosen = this.#points(), out = new Map([...chosen].map((p) => [p, 1]));
    if (!(falloff > 0)) return out;
    const { positions } = this.#m.vertices, { around } = this.#t, far = new Map([...chosen].map((p) => [p, 0])), queue = new Queue();
    for (const p of chosen) queue.push(p, 0);
    for (let top = queue.pop(); top; top = queue.pop()) {
      const [p, d] = top;
      if (d > far.get(p)!) continue;
      for (const q of around.of(p)) {
        const next = d + Math.hypot(...sub(at3(positions, p), at3(positions, q)));
        if (next < falloff && next < (far.get(q) ?? Infinity)) { far.set(q, next); queue.push(q, next); }
      }
    }
    for (const [p, d] of far) { const x = 1 - d / falloff; if (!chosen.has(p)) out.set(p, x * x * (3 - 2 * x)); }
    return out;
  }
  /** 点ごとの動きを当てる。同じ位置の頂点は一緒に動かし、法線は傾きの変わった分だけ回す */
  #move(by: (point: number, strength: number) => Vec3, falloff?: number): PmxModel {
    const { vertices } = this.#m, positions = vertices.positions.slice(), moved = new Set<number>();
    for (const [p, strength] of this.#reach(num(falloff, "falloff", 0, 0))) {
      const d = by(p, strength), full = strength === 1 ? d : plus([0, 0, 0], d, strength);
      if (full.every((x) => x === 0)) continue;
      for (const v of this.#t.pointVertices.of(p)) { positions.set(plus(at3(vertices.positions, v), full), v * 3); moved.add(v); }
    }
    return { ...this.#m, vertices: { ...vertices, positions, normals: carryNormals(this.#t, positions, moved) } };
  }
  /** 境目の両側をならした、点の法線 */
  #pointNormals(): (point: number) => Vec3 {
    const { normals } = this.#m.vertices, { pointVertices } = this.#t;
    return (p) => unit([...pointVertices.of(p)].reduce<Vec3>((sum, v) => plus(sum, unit(at3(normals, v)) ?? [0, 0, 0]), [0, 0, 0])) ?? [0, 0, 0];
  }
  #normals(change: (vertex: number, now: Vec3) => Vec3 | null, strength = 1): PmxModel {
    const { vertices } = this.#m, normals = vertices.normals.slice();
    for (const v of this.#p.vertices) {
      const now = at3(vertices.normals, v), want = change(v, now), base = unit(now);
      const made = want && (base && strength < 1 ? unit(mixed(base, want, strength)) : want);
      if (made) normals.set(made, v * 3);
    }
    return { ...this.#m, vertices: { ...vertices, normals } };
  }
  /** from の面のうち、いちばん近い所を探す */
  #nearest(from: MeshSelector, reach: number | undefined): (position: Vec3, facing?: Vec3 | null) => (Near & { readonly corners: readonly number[] }) | null {
    const { indices, vertices: { positions } } = this.#m, faces = [...pick(this.#t, from ?? fail("from に、手本にする面の条件を書いてください")).faces].filter((f) => !this.#p.faces.has(f));
    if (faces.length === 0) fail("from に合う面がありません");
    const limit = num(reach, "reach", heightOf(this.#m) * 0.02, 1e-6), part = Uint32Array.from(faces.flatMap((f) => this.#corners(f)));
    // 升目が面に比べて細かすぎると、NearFaces が大きな面を飛ばす
    const { min, max } = boundsOf(positions, part)!, near = new NearFaces({ ...this.#m, indices: part }, Math.max(limit, Math.max(...sub(max, min)) / 100)), ways = faces.map((f) => unit(faceNormal(positions, indices, f)));
    return ([x, y, z], facing) => {
      // 裏地や反対側の面を、手本にしない
      const found = near.find(x, y, z, (f) => facing !== undefined && facing !== null && ways[f] !== null && dot(ways[f], facing) < 0);
      return found && found.distance <= limit ? { ...found, corners: [0, 1, 2].map((k) => part[found.face * 3 + k]) } : null;
    };
  }

  // ---- 形 ----

  #transform(c: Extract<MeshEdit, { edit: "transform" }>): PmxModel {
    if (!c.move && !c.rotateDegrees && c.scale === undefined) fail("move、rotateDegrees、scale のどれかを指定してください");
    const { positions } = this.#m.vertices, move = c.move ? vector(c.move, "move") : [0, 0, 0] as const, spin = c.rotateDegrees ? rotator(vector(c.rotateDegrees, "rotateDegrees")) : (v: Vec3) => v;
    const scale = typeof c.scale === "number" ? [c.scale, c.scale, c.scale] as const : c.scale ? vector(c.scale, "scale") : [1, 1, 1] as const;
    const pivot = c.pivot === undefined || c.pivot === "center" ? boundsOf(positions, this.#p.vertices)!.center : vector(c.pivot, "pivot");
    return this.#move((p) => {
      const at = at3(positions, p), from = sub(at, pivot), to = spin([from[0] * scale[0], from[1] * scale[1], from[2] * scale[2]]);
      return plus(sub(to, from), move);
    }, c.falloff);
  }
  #smooth(c: Extract<MeshEdit, { edit: "smooth" }>): PmxModel {
    const { positions } = this.#m.vertices, { around, edges } = this.#t, chosen = [...this.#points()], strength = strengthOf(c.strength, 0.5);
    // 開いた縁は、縁の中だけでならす。内側へ縮んで、つながっていた隣の部品と離れないように
    const open = new Map<number, number[]>();
    for (const e of edges) if (e.faces.length === 1) for (const [a, b] of [[e.a, e.b], [e.b, e.a]]) { const list = open.get(a); if (list) list.push(b); else open.set(a, [b]); }
    const seat = new Map<number, Vec3>(chosen.map((p) => [p, at3(positions, p)])), at = (p: number) => seat.get(p) ?? at3(positions, p);
    const pass = (amount: number) => {
      const next = chosen.map((p): Vec3 => {
        const near = open.get(p) ?? around.of(p), here = at(p);
        if (near.length === 0 || (open.has(p) && near.length !== 2)) return here;
        let sum: Vec3 = [0, 0, 0];
        for (const q of near) sum = plus(sum, at(q));
        return mixed(here, [sum[0] / near.length, sum[1] / near.length, sum[2] / near.length], amount);
      });
      chosen.forEach((p, i) => seat.set(p, next[i]));
    };
    for (let n = times(c.times, 5); n > 0; n--) { pass(strength); if (c.keepVolume ?? true) pass(-strength * 1.05); }
    return this.#move((p) => sub(at(p), at3(positions, p)));
  }
  /** 下の面から gap だけ離れるよう、めり込んだ頂点を持ち上げる */
  #liftOff(c: Extract<MeshEdit, { edit: "liftOff" }>): PmxModel {
    const { vertices: { positions, normals } } = this.#m, near = this.#nearest(c.from, c.reach), gap = num(c.gap, "gap", heightOf(this.#m) * 1e-3, 0), along = this.#pointNormals(), lift = new Map<number, Vec3>();
    for (const p of this.#points()) {
      const at = at3(positions, p), found = near(at, along(p));
      if (!found) continue;
      const foot = found.corners.reduce<Vec3>((s, v, k) => plus(s, at3(positions, v), found.share[k]), [0, 0, 0]), up = unit(found.corners.reduce<Vec3>((s, v, k) => plus(s, at3(normals, v), found.share[k]), [0, 0, 0]));
      const height = up ? dot(sub(at, foot), up) : gap;
      if (up && height < gap - 1e-6) lift.set(p, plus([0, 0, 0], up, gap - height));
    }
    if (lift.size === 0) return fail("めり込んでいる頂点はありません。離れているのに見えるなら、gap か reach を大きくしてください");
    const reach = num(c.falloff, "falloff", gap * 4, 0), inner = new Editor(this.#t, { vertices: new Set([...lift.keys()].flatMap((p) => [...this.#t.pointVertices.of(p)])), faces: new Set() });
    // 周りには、いちばん近い持ち上げた点の動きを弱めて渡す
    const spread = inner.#reach(reach), { around } = this.#t, chosen = this.#points();
    for (let ring = [...lift.keys()]; ring.length > 0;) {
      const next: number[] = [];
      for (const p of ring) for (const q of around.of(p)) if (spread.has(q) && chosen.has(q) && !lift.has(q)) { lift.set(q, lift.get(p)!); next.push(q); }
      ring = next;
    }
    return inner.#move((p) => lift.get(p) ?? [0, 0, 0], reach);
  }
  #weld(c: Extract<MeshEdit, { edit: "weld" }>): PmxModel {
    refuseSoftBody(this.#m);
    const { vertices } = this.#m, { point } = this.#t.mesh, distance = num(c.distance, "distance", 0, 0), chosen = this.#points();
    // 1. 離れた点を、真ん中に寄せる
    const seat = new Map<number, number>([...chosen].map((p) => [p, p])), positions = vertices.positions.slice(), moved = new Set<number>();
    if (distance > 0) {
      const cells = new Map<string, number[]>(), cell = (p: number) => at3(vertices.positions, p).map((x) => Math.floor(x / distance)), taken = new Set<number>();
      for (const p of chosen) { const key = cell(p).join(), list = cells.get(key); if (list) list.push(p); else cells.set(key, [p]); }
      for (const p of chosen) {
        if (taken.has(p)) continue;
        const [x, y, z] = cell(p), group = [p];
        for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) for (const q of cells.get(`${x + dx},${y + dy},${z + dz}`) ?? []) if (q !== p && !taken.has(q) && Math.hypot(...sub(at3(vertices.positions, p), at3(vertices.positions, q))) <= distance) group.push(q);
        for (const q of group) { taken.add(q); seat.set(q, p); }
        if (group.length === 1) continue;
        const sum = group.reduce<Vec3>((s, q) => plus(s, at3(vertices.positions, q)), [0, 0, 0]);
        for (const q of group) for (const v of this.#t.pointVertices.of(q)) { positions.set(sum.map((n) => n / group.length), v * 3); moved.add(v); }
      }
    }
    const near: PmxModel = { ...this.#m, vertices: { ...vertices, positions, normals: moved.size > 0 ? carryNormals(this.#t, positions, moved) : vertices.normals } }, now = new Topology(near);
    // 2. 同じ位置に来た頂点のうち、UVや法線も合うものを1つにする
    const into = new Map<number, number>(), kept = new Map<number, number[]>(), across = c.acrossSeams ?? false;
    for (const v of [...this.#p.vertices].sort((a, b) => a - b)) {
      const place = seat.get(point[v])!, list = kept.get(place) ?? [], same = list.find((w) => across || sameVertex(now, v, w, distance > 0 ? 0.2 : 1e-4));
      if (same === undefined) kept.set(place, [...list, v]); else into.set(v, same);
    }
    if (into.size === 0 && moved.size === 0) return fail("まとめられる頂点はありません。UVや法線が違う頂点もまとめるなら acrossSeams、離れた頂点もまとめるなら distance を指定してください");
    if (into.size === 0) return near;
    return compactVertices(replaceFaces(near, this.#t.material, (f) => { const face = this.#corners(f), next = face.map((v) => into.get(v) ?? v); return new Set(next).size === 3 || new Set(face).size < 3 ? next : []; }));
  }
  #subdivide(round: number): PmxModel {
    const { faces } = this.#needFaces(), { point } = this.#t.mesh, { count } = this.#m.vertices, cut = new Set<number>(), mixes: Mix[] = [], made = new Map<number, number>();
    const key = (a: number, b: number) => Math.min(a, b) * count + Math.max(a, b);
    // 隣の面にもすき間ができないよう、切る辺は位置で決める
    for (const f of faces) { const v = this.#corners(f); for (let k = 0; k < 3; k++) cut.add(key(point[v[k]], point[v[(k + 1) % 3]])); }
    const ends: [number, number][] = [], middle = (a: number, b: number): number => {
      const id = key(a, b), old = made.get(id);
      if (old !== undefined) return old;
      made.set(id, count + mixes.length);
      // 同じ位置の頂点は、混ぜる順も同じにして、ぴったり重ねる
      const [x, y] = point[a] < point[b] ? [a, b] : [b, a];
      mixes.push([[x, 0.5], [y, 0.5]]);
      ends.push([x, y]);
      return count + mixes.length - 1;
    };
    const split = replaceFaces(this.#m, this.#t.material, (f) => {
      const v = this.#corners(f), m = [0, 1, 2].map((k) => (point[v[k]] !== point[v[(k + 1) % 3]] && cut.has(key(point[v[k]], point[v[(k + 1) % 3]])) ? middle(v[k], v[(k + 1) % 3]) : -1)), n = m.filter((x) => x >= 0).length;
      if (n === 0) return v;
      if (n === 3) return [v[0], m[0], m[2], m[0], v[1], m[1], m[2], m[1], v[2], m[0], m[1], m[2]];
      const k = n === 1 ? m.findIndex((x) => x >= 0) : (m.findIndex((x) => x < 0) + 1) % 3, [a, b, c] = [v[k], v[(k + 1) % 3], v[(k + 2) % 3]];
      if (n === 1) return [a, m[k], c, m[k], b, c];
      const [p, q] = [m[k], m[(k + 1) % 3]];
      return [p, b, q, a, p, q, a, q, c];
    });
    const grown = addVertices(split, mixes);
    if (!(round > 0)) return grown;
    // 両端の法線に合わせて、中点を曲面の上へふくらませる
    const along = this.#pointNormals(), { positions } = this.#m.vertices, seats = grown.vertices.positions;
    ends.forEach(([a, b], i) => {
      const [p, q] = [at3(positions, a), at3(positions, b)], [n, m] = [along(point[a]), along(point[b])], mid = mixed(p, q, 0.5);
      const lift = plus(plus([0, 0, 0], n, -dot(sub(mid, p), n) / 2), m, -dot(sub(mid, q), m) / 2);
      seats.set(plus(mid, lift, round * 0.75), (count + i) * 3);
    });
    return grown;
  }
  #duplicate(c: Extract<MeshEdit, { edit: "duplicateFaces" }>): PmxModel {
    const { faces } = this.#needFaces(), { count } = this.#m.vertices, flip = c.flip ?? false, by = num(c.push, "push", 0), copies = new Map<number, number>();
    for (const f of faces) for (const v of this.#corners(f)) if (!copies.has(v)) copies.set(v, count + copies.size);
    const grown = addVertices(this.#m, [...copies.keys()].map((v) => [[v, 1]])), along = this.#pointNormals();
    for (const [v, w] of copies) {
      const n = at3(grown.vertices.normals, v);
      if (by !== 0) grown.vertices.positions.set(plus(at3(grown.vertices.positions, v), along(this.#t.mesh.point[v]), by), w * 3);
      if (flip) grown.vertices.normals.set([-n[0], -n[1], -n[2]], w * 3);
    }
    return this.#toNewMaterials(grown, faces, c.name, "の写し", (v) => { const [a, b, d] = v.map((x) => copies.get(x)!); return flip ? [a, d, b] : [a, b, d]; });
  }
  /** 面を、元の材質のすぐ後ろの新しい材質に移す。copy があれば、元の面を残して写しを移す */
  #toNewMaterials(model: PmxModel, faces: ReadonlySet<number>, name: string | undefined, suffix: string, copy?: (face: readonly [number, number, number]) => number[]): PmxModel {
    refuseSoftBody(model);
    const { material } = this.#t, sources = [...new Set([...faces].map((f) => material[f]))].filter((m) => m >= 0).sort((a, b) => a - b);
    if (sources.length === 0) return fail("選んだ面は、どの材質にも属していません");
    if (!copy) for (const m of sources) if (material.every((x, f) => x !== m || faces.has(f))) fail(`材質「${model.materials[m].name}」の面がすべて選ばれています。分けるには、一部の面だけを選んでください`);
    const names = new Set(model.materials.map((m) => m.name)), unique = (wanted: string) => { let out = wanted; for (let n = 2; names.has(out); n++) out = `${wanted}${n}`; names.add(out); return out; };
    const lists = model.materials.map((): number[] => []), taken = new Map(sources.map((m) => [m, [] as number[]])), rest: number[] = [];
    for (let f = 0; f < material.length; f++) {
      const v = this.#corners(f), m = material[f], move = m >= 0 && faces.has(f);
      if (move) taken.get(m)!.push(...(copy ? copy(v) : v));
      if (!move || copy) for (const x of v) (m >= 0 ? lists[m] : rest).push(x);
    }
    const order: { readonly from: number; readonly fresh: boolean; readonly faces: number[] }[] = model.materials.flatMap((_, m) => [{ from: m, fresh: false, faces: lists[m] }, ...(taken.has(m) ? [{ from: m, fresh: true, faces: taken.get(m)! }] : [])]);
    const map = new Int32Array(model.materials.length);
    order.forEach((x, i) => { if (!x.fresh) map[x.from] = i; });
    const moved = remapReferences(model, "materials", map, model.materials), fresh = new Map(order.flatMap((x, i) => (x.fresh ? [[map[x.from], i] as const] : [])));
    return {
      ...moved, indices: Uint32Array.from([...order.map((x) => x.faces), rest].flat()),
      materials: order.map(({ from, fresh, faces }) => {
        const base = model.materials[from];
        if (!fresh) return base.indexCount === faces.length ? base : { ...base, indexCount: faces.length };
        return { ...base, [origin]: {}, name: unique(name ? (sources.length > 1 ? `${name}_${base.name}` : name) : `${base.name}${suffix || "_2"}`), indexCount: faces.length };
      }),
      // 材質モーフは、分けた先にも同じように効かせる
      morphs: moved.morphs.map((m) => (m.type !== 8 || !m.offsets.some((o) => fresh.has(o.material)) ? m : { ...m, offsets: m.offsets.flatMap((o) => { const to = fresh.get(o.material); return to === undefined ? [o] : [o, { ...o, material: to }]; }) })),
    };
  }
  #flip(turnNormals: boolean): PmxModel {
    const { faces } = this.#needFaces(), { indices, vertices } = this.#m, next = indices.slice();
    for (const f of faces) [next[f * 3 + 1], next[f * 3 + 2]] = [indices[f * 3 + 2], indices[f * 3 + 1]];
    if (!turnNormals) return { ...this.#m, indices: next };
    const normals = vertices.normals.slice(), done = new Set([...faces].flatMap((f) => this.#corners(f)));
    for (const v of done) for (let k = v * 3; k < v * 3 + 3; k++) normals[k] = -normals[k];
    return { ...this.#m, indices: next, vertices: { ...vertices, normals } };
  }

  // ---- 法線 ----

  #recalc(c: Extract<MeshEdit, { edit: "recalcNormals" }>): PmxModel {
    const sharp = num(c.sharpDegrees, "sharpDegrees", 80, 0, 180);
    if (c.split) {
      const model = this.#splitSharp(sharp);
      // 分けた頂点は末尾に足されるので、元の選択に続けて選ぶ
      if (model !== this.#m) return new Editor(new Topology(model), { vertices: new Set([...this.#p.vertices, ...Array.from({ length: model.vertices.count - this.#m.vertices.count }, (_, i) => this.#m.vertices.count + i)]), faces: this.#p.faces }).#recalc({ ...c, split: false });
    }
    const maker = new NormalMaker(this.#t, sharp);
    return this.#normals((v) => maker.at(v), strengthOf(c.strength));
  }
  /** 折れ目で頂点を分ける。1つの頂点が、折れ目の両側の面に使われている所だけ */
  #splitSharp(sharp: number): PmxModel {
    const { indices, vertices: { positions, count } } = this.#m, { vertexFaces } = this.#t, limit = Math.cos(sharp * Math.PI / 180) - 1e-6, mixes: Mix[] = [], swap = new Map<number, number>();
    const ways = Array.from({ length: this.#t.faceCount }, (_, f) => unit(faceNormal(positions, indices, f)));
    for (const v of this.#p.vertices) {
      const left = new Set([...vertexFaces.of(v)].filter((f) => ways[f])), groups: number[][] = [];
      // 辺を共有し、折れが浅い面どうしを同じ組にする
      while (left.size > 0) {
        const [first] = left, group = [first];
        left.delete(first);
        for (const f of group) for (const g of left) {
          const shared = this.#corners(g).filter((x) => x !== v && this.#corners(f).includes(x)).length > 0;
          if (shared && dot(ways[f]!, ways[g]!) >= limit) { left.delete(g); group.push(g); }
        }
        groups.push(group);
      }
      for (const group of groups.slice(1)) {
        for (const f of group) for (let k = 0; k < 3; k++) if (indices[f * 3 + k] === v) swap.set(f * 3 + k, count + mixes.length);
        mixes.push([[v, 1]]);
      }
    }
    if (mixes.length === 0) return this.#m;
    return { ...addVertices(this.#m, mixes), indices: indices.map((v, i) => swap.get(i) ?? v) };
  }
  #repair(): PmxModel {
    const maker = new NormalMaker(this.#t, 80);
    return this.#normals((v, now) => (Math.abs(Math.hypot(...now) - 1) < 1e-4 ? null : unit(now) ?? maker.at(v) ?? [0, 1, 0]));
  }
  #smoothNormals(n: number, strength: number): PmxModel {
    const { normals } = this.#m.vertices, { point } = this.#t.mesh, { around, pointVertices } = this.#t, now = new Map([...this.#p.vertices].map((v) => [v, unit(at3(normals, v)) ?? [0, 0, 0] as Vec3]));
    const at = (v: number) => now.get(v) ?? unit(at3(normals, v)) ?? [0, 0, 0];
    for (; n > 0; n--) {
      const next = [...now].map(([v, here]): [number, Vec3] => {
        let sum: Vec3 = [0, 0, 0];
        for (const p of [point[v], ...around.of(point[v])]) for (const w of pointVertices.of(p)) if (w !== v && dot(at(w), here) > 0) sum = plus(sum, at(w));
        const mean = unit(sum);
        return [v, (mean && unit(mixed(here, mean, strength))) ?? here];
      });
      for (const [v, x] of next) now.set(v, x);
    }
    return this.#normals((v) => unit(now.get(v)!));
  }
  #copyNormals(c: Extract<MeshEdit, { edit: "copyNormals" }>): PmxModel {
    const { positions, normals } = this.#m.vertices, near = this.#nearest(c.from, c.reach);
    let found = 0;
    const next = this.#normals((v, now) => {
      const at = near(at3(positions, v), unit(now)), n = at && unit(at.corners.reduce<Vec3>((s, w, k) => plus(s, at3(normals, w), at.share[k]), [0, 0, 0]));
      if (n) found++;
      return n;
    }, strengthOf(c.strength));
    return found > 0 ? next : fail("reach の中に、手本になる面がありません");
  }
  #aim(c: Extract<MeshEdit, { edit: "aimNormals" }>): PmxModel {
    const { positions } = this.#m.vertices, strength = strengthOf(c.strength);
    if (c.direction) { const d = unit(vector(c.direction, "direction")) ?? fail("direction の長さが0です"); return this.#normals(() => d, strength); }
    const center = c.center === undefined || c.center === "center" ? boundsOf(positions, this.#p.vertices)!.center : vector(c.center, "center");
    return this.#normals((v) => unit(sub(at3(positions, v), center)), strength);
  }

  // ---- UV ----

  #uvs(change: (vertex: number, u: number, v: number) => Vec2): PmxModel {
    const { vertices } = this.#m, uvs = vertices.uvs.slice();
    for (const i of this.#p.vertices) uvs.set(change(i, vertices.uvs[i * 2], vertices.uvs[i * 2 + 1]), i * 2);
    return { ...this.#m, vertices: { ...vertices, uvs } };
  }
  #uvBounds(): { min: Vec2; max: Vec2 } {
    const { uvs } = this.#m.vertices, min: [number, number] = [Infinity, Infinity], max: [number, number] = [-Infinity, -Infinity];
    for (const i of this.#p.vertices) for (const k of [0, 1] as const) { min[k] = Math.min(min[k], uvs[i * 2 + k]); max[k] = Math.max(max[k], uvs[i * 2 + k]); }
    return { min, max };
  }
  #transformUv(c: Extract<MeshEdit, { edit: "transformUv" }>): PmxModel {
    if (!c.move && c.rotateDegrees === undefined && c.scale === undefined) fail("move、rotateDegrees、scale のどれかを指定してください");
    const { min, max } = this.#uvBounds(), move = c.move ? pair(c.move, "move") : [0, 0], angle = num(c.rotateDegrees, "rotateDegrees", 0) * Math.PI / 180, [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    const scale = typeof c.scale === "number" ? [c.scale, c.scale] : c.scale ? pair(c.scale, "scale") : [1, 1], pivot = c.pivot === undefined || c.pivot === "center" ? [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2] : pair(c.pivot, "pivot");
    return this.#uvs((_, u, v) => { const x = (u - pivot[0]) * scale[0], y = (v - pivot[1]) * scale[1]; return [pivot[0] + x * cos - y * sin + move[0], pivot[1] + x * sin + y * cos + move[1]]; });
  }
  #fitUv(c: Extract<MeshEdit, { edit: "fitUv" }>): PmxModel {
    const from = this.#uvBounds(), min = pair(c.min, "min"), max = pair(c.max, "max"), size = [0, 1].map((k) => from.max[k] - from.min[k]);
    let scale = [0, 1].map((k) => (size[k] > 0 ? (max[k] - min[k]) / size[k] : 1));
    if (c.keepAspect ?? true) scale = scale.map(() => Math.min(...scale.filter((_, k) => size[k] > 0), Infinity)).map((x) => (Number.isFinite(x) ? x : 1));
    const [x, y] = [0, 1].map((k) => (min[k] + max[k] - size[k] * scale[k]) / 2);
    return this.#uvs((_, u, v) => [x + (u - from.min[0]) * scale[0], y + (v - from.min[1]) * scale[1]]);
  }
  #wrapUv(): PmxModel {
    const { uvs } = this.#m.vertices, groups = uvIslands(this.#t), box = new Map<number, [number, number, number, number]>();
    for (const i of this.#p.vertices) {
      const g = groups.of(i), b = box.get(g) ?? [Infinity, Infinity, -Infinity, -Infinity], u = uvs[i * 2], v = uvs[i * 2 + 1];
      box.set(g, [Math.min(b[0], u), Math.min(b[1], v), Math.max(b[2], u), Math.max(b[3], v)]);
    }
    // かたまりの中心が 0〜1 に入るように、整数だけずらす。くり返して貼られるので、絵は変わらない
    const next = this.#uvs((i, u, v) => { const [a, b, c, d] = box.get(groups.of(i))!; return [u - Math.floor((a + c) / 2), v - Math.floor((b + d) / 2)]; });
    return next.vertices.uvs.some((x, i) => x !== uvs[i]) ? next : fail("どのかたまりも、中心は 0〜1 の中にあります。はみ出した分は fitUv か transformUv で縮めてください");
  }
  #projectUv(c: Extract<MeshEdit, { edit: "projectUv" }>): PmxModel {
    const { positions } = this.#m.vertices, d = unit(vector(c.direction, "direction")) ?? fail("direction の長さが0です"), up = c.up ? vector(c.up, "up") : Math.abs(d[1]) > 0.9 ? [0, 0, 1] as const : [0, 1, 0] as const;
    const y = unit(plus(up, d, -dot(up, d))) ?? fail("up と direction が平行です");
    // 面を direction の側から見たときの、画面の右（左手系）
    const x: Vec3 = [d[1] * y[2] - d[2] * y[1], d[2] * y[0] - d[0] * y[2], d[0] * y[1] - d[1] * y[0]];
    const { center } = boundsOf(positions, this.#p.vertices)!, flat = [...this.#p.vertices].map((v) => { const p = sub(at3(positions, v), center); return [v, dot(p, x), -dot(p, y)] as const; });
    const reach = flat.reduce((far, [, a, b]) => Math.max(far, Math.abs(a), Math.abs(b)), 0) * 2, units = num(c.unitsPerTexture, "unitsPerTexture", reach || 1, 1e-6), at = new Map(flat.map(([v, a, b]) => [v, [0.5 + a / units, 0.5 + b / units] as const]));
    return this.#uvs((i) => at.get(i)!);
  }
  /** UVのかたまりの縁を留めて、中だけを、面の形に近い割合へならす */
  #relaxUv(n: number, strength: number): PmxModel {
    const { faces } = this.#needFaces(), { vertices: { uvs, positions } } = this.#m, weights = new Map<number, Map<number, number>>(), uses = new Map<string, number>(), key = (i: number) => `${this.#t.mesh.point[i]},${uvs[i * 2].toFixed(5)},${uvs[i * 2 + 1].toFixed(5)}`;
    const first = new Map<string, number>(), same = (i: number) => { const k = key(i); if (!first.has(k)) first.set(k, i); return first.get(k)!; };
    const add = (a: number, b: number, w: number) => { let row = weights.get(a); if (!row) weights.set(a, row = new Map()); row.set(b, (row.get(b) ?? 0) + w); };
    for (const f of faces) {
      const v = this.#corners(f).map(same), p = v.map((i) => at3(positions, i));
      for (let k = 0; k < 3; k++) {
        const [i, j, o] = [k, (k + 1) % 3, (k + 2) % 3], [a, b] = [unit(sub(p[j], p[i])), unit(sub(p[o], p[i]))];
        // 平均値座標。向かいの角の大きさで重みを付けるので、絵がつぶれにくい
        const half = a && b ? Math.tan(Math.acos(Math.max(-1, Math.min(1, dot(a, b)))) / 2) : 0;
        add(v[i], v[j], half / Math.max(1e-9, Math.hypot(...sub(p[j], p[i]))));
        add(v[i], v[o], half / Math.max(1e-9, Math.hypot(...sub(p[o], p[i]))));
        const e = [v[i], v[j]].sort((s, t) => s - t).join();
        uses.set(e, (uses.get(e) ?? 0) + 1);
      }
    }
    const fixed = new Set<number>();
    for (const [e, count] of uses) if (count === 1) for (const i of e.split(",")) fixed.add(Number(i));
    // 選んでいない面とつながる所も留める
    for (let f = 0; f < this.#t.faceCount; f++) if (!faces.has(f)) for (const v of this.#corners(f)) { const k = first.get(key(v)); if (k !== undefined) fixed.add(k); }
    const free = [...weights.keys()].filter((i) => !fixed.has(i)), now = new Map<number, Vec2>([...weights.keys()].map((i) => [i, [uvs[i * 2], uvs[i * 2 + 1]]]));
    if (free.length === 0) return fail("動かせる頂点がありません。縁は留めるので、内側に頂点のある、広めの範囲を選んでください");
    for (; n > 0; n--) for (const i of free) {
      let [u, v, sum] = [0, 0, 0];
      for (const [j, w] of weights.get(i)!) { const [a, b] = now.get(j)!; u += a * w; v += b * w; sum += w; }
      const [a, b] = now.get(i)!;
      if (sum > 0) now.set(i, [a + (u / sum - a) * strength, b + (v / sum - b) * strength]);
    }
    return this.#uvs((i, u, v) => now.get(first.get(key(i)) ?? -1) ?? [u, v]);
  }

  // ---- ウェイト ----

  #weights(change: (vertex: number) => readonly (readonly [number, number])[] | null, strength: (vertex: number) => number, chosen: Iterable<number> = this.#p.vertices): PmxModel {
    const { vertices: v } = this.#m, next = { ...v, weightTypes: v.weightTypes.slice(), boneIndices: v.boneIndices.slice(), boneWeights: v.boneWeights.slice() };
    for (const i of chosen) {
      const want = change(i), s = strength(i);
      if (!want) continue;
      const old = weightsOf(v, i), total = (list: readonly (readonly [number, number])[]) => list.reduce((sum, [, w]) => sum + w, 0) || 1, [a, b] = [total(old), total(want)];
      const mix = [...(s < 1 ? old.filter(([bone]) => bone in this.#m.bones).map(([bone, w]) => [bone, w / a * (1 - s)] as const) : []), ...want.map(([bone, w]) => [bone, w / b * s] as const)];
      const gap = new Map<number, number>(old.map(([bone, w]) => [bone, w]));
      for (const [bone, w] of mix) gap.set(bone, (gap.get(bone) ?? 0) - w);
      // 変わらない頂点は、変形方法も含めてそのままにする
      if ([...gap.values()].some((x) => Math.abs(x) > 1e-4)) setWeights(next, i, mix);
    }
    return { ...this.#m, vertices: next };
  }
  #setWeights(c: Extract<MeshEdit, { edit: "setWeights" }>): PmxModel {
    if (!Array.isArray(c.bones) || c.bones.length === 0) return fail("bones に [{ name, weight }] を書いてください");
    const list = c.bones.map(({ name, weight }) => [select(this.#m, "bones", { names: [name] } satisfies Selector)[0], num(weight, "weight", NaN, 0)] as const), s = strengthOf(c.strength), reach = this.#reach(num(c.falloff, "falloff", 0, 0)), { point } = this.#t.mesh;
    if (!(list.reduce((sum, [, w]) => sum + w, 0) > 0)) fail("weight の合計を0より大きくしてください");
    return this.#weights(() => list, (v) => (this.#p.vertices.has(v) ? 1 : reach.get(point[v]) ?? 0) * s, [...reach.keys()].flatMap((p) => [...this.#t.pointVertices.of(p)]));
  }
  #smoothWeights(n: number, strength: number): PmxModel {
    const { vertices: v } = this.#m, { around, mesh: { point } } = this.#t, now = new Map<number, Map<number, number>>(), at = (p: number) => { let w = now.get(p); if (!w) now.set(p, w = new Map(weightsOf(v, p).filter(([b]) => b in this.#m.bones))); return w; }, chosen = [...this.#points()];
    for (; n > 0; n--) {
      const next = chosen.map((p) => {
        const near = around.of(p), out = new Map<number, number>();
        const add = (w: ReadonlyMap<number, number>, share: number) => { const sum = [...w.values()].reduce((s, x) => s + x, 0); if (sum > 0) for (const [b, x] of w) out.set(b, (out.get(b) ?? 0) + x / sum * share); };
        add(at(p), near.length > 0 ? 1 - strength : 1);
        for (const q of near) add(at(q), strength / near.length);
        return out;
      });
      chosen.forEach((p, i) => now.set(p, next[i]));
    }
    return this.#weights((i) => [...now.get(point[i])!], () => 1);
  }
  #copyWeights(c: Extract<MeshEdit, { edit: "copyWeights" }>): PmxModel {
    const { vertices: v } = this.#m, near = this.#nearest(c.from, c.reach), s = strengthOf(c.strength);
    let found = 0;
    const next = this.#weights((i) => {
      const at = near(at3(v.positions, i), unit(at3(v.normals, i)));
      if (at) found++;
      return at && at.corners.flatMap((w, k) => weightsOf(v, w).map(([b, x]) => [b, x * at.share[k]] as const));
    }, () => s);
    return found > 0 ? next : fail("reach の中に、手本になる面がありません");
  }
}

/** 近い順に取り出す列 */
class Queue {
  readonly #items: [number, number][] = [];
  push(id: number, distance: number): void {
    const a = this.#items;
    let i = a.push([id, distance]) - 1;
    for (let up = (i - 1) >> 1; i > 0 && a[up][1] > a[i][1]; i = up, up = (i - 1) >> 1) [a[i], a[up]] = [a[up], a[i]];
  }
  pop(): [number, number] | undefined {
    const a = this.#items, top = a[0], last = a.pop();
    if (a.length === 0 || !last) return top;
    a[0] = last;
    for (let i = 0; ;) {
      const l = i * 2 + 1, r = l + 1;
      let m = i;
      if (l < a.length && a[l][1] < a[m][1]) m = l;
      if (r < a.length && a[r][1] < a[m][1]) m = r;
      if (m === i) return top;
      [a[i], a[m]] = [a[m], a[i]];
      i = m;
    }
  }
}

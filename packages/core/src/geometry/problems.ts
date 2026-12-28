/** 頂点・面・法線・UVの、よくある問題を見つける。直し方は edit.ts。 */
import type { Vec3 } from "../model.ts";
import { weightsOf } from "../weights.ts";
import { NormalMaker } from "./normals.ts";
import { at3, cross, degrees, dot, faceNormal, heightOf, plus, sub, unit } from "./topology.ts";
import type { Topology } from "./topology.ts";
import { crossed, mirroredFaces, outsideFaces, uvArea } from "./uv.ts";

interface Kind {
  readonly label: string;
  /** warning は見た目が壊れやすいもの、info は意図してそうなっていることも多いもの */
  readonly level: "warning" | "info";
  readonly group: "normals" | "shape" | "uv" | "weights";
  readonly hint: string;
}
export const problemKinds = {
  zeroNormal: { label: "法線が0か、数値でない頂点", level: "warning", group: "normals", hint: "repairNormals で直る。顔の陰影を消すために、わざと0にしたモデルもある" },
  longNormal: { label: "法線の長さが1でない頂点", level: "info", group: "normals", hint: "MMDでは見た目は変わらない。ほかのアプリで明るさが狂うなら repairNormals" },
  againstFace: { label: "面の表と法線の向きが逆の面", level: "warning", group: "normals", hint: "裏返った面なら flipFaces、法線だけが逆なら recalcNormals。髪や顔でわざと傾けた法線もあるので、screenshot の shading: \"facing\" で見て決める" },
  normalSeam: { label: "なめらかな面の途中で、法線が分かれている所", level: "info", group: "normals", hint: "陰影に線が出るなら recalcNormals。服の縁や折り目は、そのままでよい" },
  windingMismatch: { label: "隣と表裏が食い違う面の境目", level: "warning", group: "shape", hint: "裏返っている側を選んで flipFaces" },
  flatFace: { label: "面積のない面", level: "info", group: "shape", hint: "deleteFaces で消せる。つぶして隠した部品のこともある" },
  sameFace: { label: "同じ3点を使う、重なった面", level: "info", group: "shape", hint: "同じ向きなら片方は要らない。逆向きの組は、裏地のことが多い" },
  crowdedEdge: { label: "3つ以上の面が集まる辺", level: "info", group: "shape", hint: "形としては珍しくない。法線の計算で、思わぬ面と混ざることがある" },
  openEdge: { label: "面が片側にしかない、開いた縁", level: "info", group: "shape", hint: "首、袖、髪の根元など、ふつうにある" },
  gap: { label: "開いた縁どうしの、わずかなすき間", level: "warning", group: "shape", hint: "同じ所のはずなら weld に distance を付けて閉じる" },
  twinVertex: { label: "位置もUVも法線もウェイトも同じ、重なった頂点", level: "info", group: "shape", hint: "weld でまとめると軽くなる。見た目は変わらない" },
  uvFlat: { label: "UVがつぶれた面", level: "info", group: "uv", hint: "1色で塗る面なら、そのままでよい。模様が要るなら projectUv" },
  uvOutside: { label: "UVが 0〜1 の外に出た面", level: "info", group: "uv", hint: "くり返しの模様か、ずらして置いただけのことが多い。wrapUv は、絵を変えずに中へ戻す" },
  uvStretch: { label: "テクスチャが、周りより大きく伸び縮みする面", level: "info", group: "uv", hint: "絵が流れて見えるなら relaxUv か projectUv。描いてある絵とずれるので、テクスチャも見て決める" },
  uvMirrored: { label: "絵が左右逆に貼られた面", level: "info", group: "uv", hint: "左右で絵を使い回すと必ず出る。文字や模様があるときだけ気にする" },
  uvOverlap: { label: "同じ材質の中で、UVが重なった面", level: "info", group: "uv", hint: "左右の使い回しではふつう。絵を片方だけ変えたいときは、transformUv でずらす" },
  badWeight: { label: "ウェイトの合計が1でないか、ボーンのない頂点", level: "warning", group: "weights", hint: "setWeights か smoothWeights で直る" },
} as const satisfies Readonly<Record<string, Kind>>;
export type ProblemKind = keyof typeof problemKinds;
export const problemNames = Object.keys(problemKinds) as ProblemKind[];

/** 面の問題なら faces、頂点か辺の問題なら vertices */
export interface Found { readonly faces?: readonly number[]; readonly vertices?: readonly number[] }

const facesWhere = ({ faceCount }: Topology, test: (f: number) => boolean): Found => { const faces: number[] = []; for (let f = 0; f < faceCount; f++) if (test(f)) faces.push(f); return { faces }; };
const verticesWhere = ({ model }: Topology, test: (v: number) => boolean): Found => { const vertices: number[] = []; for (let v = 0; v < model.vertices.count; v++) if (test(v)) vertices.push(v); return { vertices }; };
const ends = (topology: Topology, edges: Iterable<{ readonly a: number; readonly b: number }>): Found => {
  const points = new Set<number>();
  for (const { a, b } of edges) { points.add(a); points.add(b); }
  return { vertices: [...points].flatMap((p) => [...topology.pointVertices.of(p)]) };
};

export function findProblem(topology: Topology, kind: ProblemKind): Found {
  const { model, mesh, faceCount } = topology, { indices, vertices: v } = model, { positions, normals } = v;
  const corners = (f: number) => [indices[f * 3], indices[f * 3 + 1], indices[f * 3 + 2]] as const;
  const flat = (f: number) => { const [a, b, c] = corners(f).map((i) => at3(positions, i)), n = Math.hypot(...cross(sub(b, a), sub(c, a))), long = Math.max(Math.hypot(...sub(b, a)), Math.hypot(...sub(c, a)), Math.hypot(...sub(c, b))); return !(n > long * long * 1e-6); };
  switch (kind) {
    case "zeroNormal": return verticesWhere(topology, (i) => unit(at3(normals, i)) === null);
    case "longNormal": return verticesWhere(topology, (i) => { const n = at3(normals, i); return unit(n) !== null && Math.abs(Math.hypot(...n) - 1) >= 0.02; });
    case "againstFace": return facesWhere(topology, (f) => {
      const n = flat(f) ? null : unit(faceNormal(positions, indices, f));
      return n !== null && corners(f).every((i) => { const m = unit(at3(normals, i)); return m !== null && dot(m, n) < -0.1; });
    });
    case "normalSeam": {
      const maker = new NormalMaker(topology, 30), out: number[] = [];
      for (const list of mesh.seams) {
        const all = list.filter((i) => topology.vertexFaces.of(i).length > 0), want = all.map((i) => maker.at(i)), have = all.map((i) => unit(at3(normals, i)));
        // 形はなめらかに続くのに、付いている法線だけが違う
        if (all.some((_, i) => all.some((_, j) => i < j && want[i] && want[j] && have[i] && have[j] && degrees(dot(want[i], want[j])) < 5 && degrees(dot(have[i], have[j])) > 10))) out.push(...all);
      }
      return { vertices: out };
    }
    case "windingMismatch": return ends(topology, topology.edges.filter((e) => e.faces.length === 2 && e.forward[0] === e.forward[1]));
    case "flatFace": return facesWhere(topology, flat);
    case "sameFace": {
      const seen = new Map<string, number>(), again = new Set<number>();
      for (let f = 0; f < faceCount; f++) {
        const points = corners(f).map((i) => mesh.point[i]).sort((a, b) => a - b);
        if (points[0] === points[1] || points[1] === points[2]) continue;
        const key = points.join(), first = seen.get(key);
        if (first === undefined) seen.set(key, f); else { again.add(first); again.add(f); }
      }
      return { faces: [...again].sort((a, b) => a - b) };
    }
    case "crowdedEdge": return ends(topology, topology.edges.filter((e) => e.faces.length > 2));
    case "openEdge": return ends(topology, topology.edges.filter((e) => e.faces.length === 1));
    case "gap": return ends(topology, gaps(topology).map(([a, b]) => ({ a, b })));
    case "twinVertex": {
      const out: number[] = [];
      for (const list of mesh.seams) for (const i of list) if (list.some((j) => j !== i && sameVertex(topology, i, j))) out.push(i);
      return { vertices: out };
    }
    case "uvFlat": return facesWhere(topology, (f) => !flat(f) && Math.abs(uvArea(v.uvs, indices, f)) < 1e-10);
    case "uvOutside": return { faces: outsideFaces(topology) };
    case "uvStretch": return { faces: stretchedFaces(topology, flat) };
    case "uvMirrored": return { faces: mirroredFaces(topology) };
    case "uvOverlap": return { faces: crossed(topology) };
    case "badWeight": return verticesWhere(topology, (i) => {
      const w = weightsOf(v, i), sum = w.reduce((s, [, x]) => s + x, 0);
      return !(Math.abs(sum - 1) < 0.01) || w.some(([b]) => !(b in model.bones));
    });
  }
}

export function sameVertex({ model: { header, vertices: v } }: Topology, i: number, j: number, loose = 1e-4): boolean {
  const close = (list: ArrayLike<number>, width: number, limit: number) => { for (let k = 0; k < width; k++) if (Math.abs(list[i * width + k] - list[j * width + k]) > limit) return false; return true; };
  if (!close(v.uvs, 2, 1e-5) || !close(v.normals, 3, Math.max(loose, 0.01)) || !close(v.edgeScales, 1, 1e-3) || !close(v.additionalUvs, header.additionalUvCount * 4, 1e-4)) return false;
  return v.weightTypes[i] === v.weightTypes[j] && close(v.boneIndices, 4, 0) && close(v.boneWeights, 4, 1e-3) && (v.sdef === null || v.weightTypes[i] !== 3 || close(v.sdef, 9, 1e-3));
}

/** 離れているのに、辺の長さに比べてごく近い、開いた縁の点の組 */
function gaps(topology: Topology): [number, number][] {
  const { positions } = topology.model.vertices, reach = heightOf(topology.model) * 5e-4, short = new Map<number, number>();
  for (const e of topology.edges) {
    if (e.faces.length !== 1) continue;
    const l = Math.hypot(...sub(at3(positions, e.a), at3(positions, e.b)));
    for (const p of [e.a, e.b]) short.set(p, Math.min(short.get(p) ?? Infinity, l));
  }
  const cells = new Map<string, number[]>(), cell = (p: number) => at3(positions, p).map((x) => Math.floor(x / reach));
  for (const p of short.keys()) { const key = cell(p).join(), list = cells.get(key); if (list) list.push(p); else cells.set(key, [p]); }
  // 縁から面のある側への向き。同じ側にあれば、すき間ではなく、重ねた薄い層（瞳のハイライトなど）
  const inward = (p: number) => unit([...topology.around.of(p)].reduce<Vec3>((sum, q) => plus(sum, unit(sub(at3(positions, q), at3(positions, p))) ?? [0, 0, 0]), [0, 0, 0]));
  const out: [number, number][] = [];
  for (const p of short.keys()) {
    const [x, y, z] = cell(p);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) for (const q of cells.get(`${x + dx},${y + dy},${z + dz}`) ?? []) {
      if (q <= p) continue;
      const d = Math.hypot(...sub(at3(positions, p), at3(positions, q)));
      if (d < reach && d < Math.min(short.get(p)!, short.get(q)!) * 0.2) { const [a, b] = [inward(p), inward(q)]; if (a && b && dot(a, b) < 0.5) out.push([p, q]); }
    }
  }
  return out;
}

/** 面の広さあたりのUVの広さが、同じ材質のふつうの面と大きく違うか、縦横の伸びが大きく違う面 */
function stretchedFaces({ model: { indices, vertices: { positions, uvs } }, faceCount, material, model }: Topology, flat: (f: number) => boolean): number[] {
  const density = new Float64Array(faceCount), skew = new Float64Array(faceCount), lists: number[][] = model.materials.map(() => []);
  for (let f = 0; f < faceCount; f++) {
    const area = uvArea(uvs, indices, f);
    if (material[f] < 0 || flat(f) || Math.abs(area) < 1e-10) continue;
    const [a, b, c] = [0, 1, 2].map((k) => indices[f * 3 + k]), p = at3(positions, a), e1 = sub(at3(positions, b), p), e2 = sub(at3(positions, c), p), x = unit(e1)!, y = unit(cross(unit(cross(e1, e2))!, x))!;
    const [x1, x2, y2] = [dot(e1, x), dot(e2, x), dot(e2, y)], uv = (i: number) => [uvs[i * 2] - uvs[a * 2], uvs[i * 2 + 1] - uvs[a * 2 + 1]], [u1, v1] = uv(b), [u2, v2] = uv(c);
    // 面の上で1進んだとき、UVがどれだけ進むか（2×2の行列）と、その伸びの大小
    const m = [u1 / x1, v1 / x1, (u2 - u1 * x2 / x1) / y2, (v2 - v1 * x2 / x1) / y2], sum = m.reduce((s, n) => s + n * n, 0), det = Math.abs(m[0] * m[3] - m[1] * m[2]), root = Math.sqrt(Math.max(0, sum * sum - 4 * det * det));
    skew[f] = Math.sqrt((sum + root) / Math.max(1e-30, sum - root));
    density[f] = Math.sqrt(det);
    lists[material[f]].push(f);
  }
  const median = (list: number[], of: Float64Array) => list.map((f) => of[f]).sort((a, b) => a - b)[Math.floor(list.length / 2)];
  return lists.flatMap((list) => {
    const usual = median(list, density), tilt = median(list, skew);
    return list.filter((f) => density[f] > usual * 4 || density[f] < usual / 4 || skew[f] > Math.max(4, tilt * 3));
  }).sort((a, b) => a - b);
}

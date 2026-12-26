/** Blenderのアドオンから届いた形を受け取る。書式は、頭の長さ（4バイト）、JSONの頭、数値の配列の順。 */
import { applyBridge, linkBridge } from "@pmxforge/core";
import type { BridgeLink, BridgeMesh, PmxModel } from "@pmxforge/core";

interface Head {
  readonly object: string; readonly materials: readonly string[]; readonly groups: readonly string[]; readonly keys: readonly string[];
  readonly slow: boolean; readonly parts: readonly (readonly [name: string, type: "f4" | "i4", at: number, size: number])[];
}
type Parts = Record<string, Float32Array | Int32Array>;

const sessions = new Map<string, { parts: Parts; link: BridgeLink }>();

function decode(bytes: ArrayBuffer): { head: Head; parts: Parts } {
  const size = new DataView(bytes).getUint32(0, true), base = 4 + size;
  const head = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 4, size))) as Head;
  return { head, parts: Object.fromEntries(head.parts.map(([name, type, at, n]) => [name, type === "f4" ? new Float32Array(bytes, base + at, n) : new Int32Array(bytes, base + at, n)])) };
}

/** 届いた分を、前に届いた分に重ねて当てる。変わらなければ model は null */
export function receiveBridge(bytes: ArrayBuffer, model: PmxModel): { model: PmxModel | null; note: object } {
  const { head, parts: given } = decode(bytes), last = sessions.get(head.object), parts: Parts = { ...last?.parts, ...given };
  const p = parts as Record<string, never>;
  const mesh: BridgeMesh = {
    object: head.object, materials: head.materials, co: p.co, loopVert: p.loopVert, uv: p.uv, normal: p.normal, tris: p.tris, poly: p.poly, mat: p.mat, start: p.start, slot: p.slot,
    ...(head.slow ? {
      weights: { groups: head.groups, start: p["w.start"], group: p["w.group"], weight: p["w.weight"] },
      keys: head.keys.map((name, i) => ({ name, index: p[`k${i}.index`], value: p[`k${i}.value`] })),
    } : {}),
  };
  let link = last?.link;
  // こちらで頂点の数や面を変えていたら、番号がずれているので、直前の形でつなぎ直す
  if (link && link.model !== model) {
    link = link.model.vertices.count === model.vertices.count && link.model.indices === model.indices
      ? { ...link, model, base: null } : linkBridge(model, link.mesh);
  }
  if (!link) {
    link = linkBridge(model, mesh);
    if (link.linked === 0) throw new Error("開いているモデルに、このメッシュと形の合う材質がありません");
    sessions.set(head.object, { parts, link });
    return { model: null, note: { linked: link.linked, vertices: model.vertices.count, corners: mesh.loopVert.length, unmatchedCorners: link.vertexOf.reduce((n, x) => n + (x < 0 ? 1 : 0), 0) } };
  }
  const { model: next, link: after, ...note } = applyBridge(link, mesh);
  sessions.set(head.object, { parts, link: after });
  return { model: next === model ? null : next, note };
}

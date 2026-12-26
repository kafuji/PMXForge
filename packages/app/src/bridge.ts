/**
 * Blenderのアドオン（blender/pmxforge_bridge）から届いたものを読み、開いているモデルに当てる。
 * 書式は、頭の長さ（4バイト）、JSONの頭、数値の配列（8バイト境界から）の順。頭だけなら、つながっているという合図。
 */
import { Bridge, UnmatchedMeshError } from "@pmxforge/core";
import type { BridgeMesh, PmxModel } from "@pmxforge/core";

/** アドオンと食い違うと読めないので、書式を変えたら上げる */
export const bridgeProtocol = 1;

interface MeshHead {
  readonly id: string; readonly object: string; readonly materials: readonly string[]; readonly groups: readonly string[]; readonly keys: readonly string[];
  /** 前の続きでなく、全部を送ってきたか */
  readonly full: boolean;
  /** モデルにない所を、新しい頂点と面として足すか */
  readonly add: boolean;
  readonly parts: readonly (readonly [name: string, type: "f4" | "i4", at: number, size: number])[];
}
interface Head {
  readonly protocol: number;
  /** つないでいるオブジェクト。空なら、つなぐのをやめた。waiting は、Blender側で送るのを待っている理由 */
  readonly objects: readonly { readonly id: string; readonly name: string; readonly waiting: string }[];
  readonly mesh: MeshHead | null;
}
type Parts = Readonly<Record<string, Float32Array | Int32Array>>;

export interface BridgeStatus { readonly objects: readonly { readonly name: string; readonly problem: string }[] }
/** アドオンへの返事。epoch が変わったら、別のモデルになったので、全部を送り直してもらう */
export interface BridgeReply {
  readonly epoch: string; readonly model: string | null;
  readonly state: "ok" | "resend" | "wait" | "unmatched" | "error";
  readonly message?: string; readonly linked?: number; readonly unmatched?: number; readonly missingBones?: readonly string[];
}

const fail = (why: string): never => { throw new Error(`Blenderから届いた形を読めません（${why}）。アドオンと PMX Forge を、同じ版にそろえてください`); };

function decode(bytes: ArrayBuffer): { head: Head; parts: Parts } {
  if (bytes.byteLength < 4) return fail("短すぎます");
  const size = new DataView(bytes).getUint32(0, true), base = 4 + size;
  if (base > bytes.byteLength) return fail("途中で切れています");
  const head = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 4, size))) as Head;
  if (head.protocol !== bridgeProtocol) return fail(`書式の版が ${head.protocol} です`);
  const parts = (head.mesh?.parts ?? []).map(([name, type, at, n]) => {
    if (!(at >= 0 && n >= 0 && base + at + n * 4 <= bytes.byteLength)) return fail(`${name} が途中で切れています`);
    return [name, type === "f4" ? new Float32Array(bytes, base + at, n) : new Int32Array(bytes, base + at, n)] as const;
  });
  return { head, parts: Object.fromEntries(parts) };
}

/** 届いた配列をメッシュにまとめる。番号の範囲と長さを、ここで1度だけ確かめる */
function meshFrom(head: MeshHead, parts: Parts): BridgeMesh {
  const floats = (name: string, size?: number): Float32Array => {
    const x = parts[name];
    if (!(x instanceof Float32Array) || (size !== undefined && x.length !== size)) return fail(`${name} の長さが合いません`);
    for (let i = 0; i < x.length; i++) if (!Number.isFinite(x[i])) return fail(`${name} に数でない値があります`);
    return x;
  };
  const ints = (name: string, limit: number, size?: number): Int32Array => {
    const x = parts[name];
    if (!(x instanceof Int32Array) || (size !== undefined && x.length !== size)) return fail(`${name} の長さが合いません`);
    for (let i = 0; i < x.length; i++) if (x[i] < 0 || x[i] >= limit) return fail(`${name} の番号が範囲の外です`);
    return x;
  };
  const co = floats("co"), verts = co.length / 3, uv = floats("uv"), loops = uv.length / 2, start = ints("start", loops + 1), faces = start.length;
  const poly = ints("poly", faces), slots = Math.max(1, head.materials.length);
  const ranges = (name: string, limit: number) => {
    const x = ints(name, limit + 1, verts + 1);
    for (let i = 0; i < verts; i++) if (x[i] > x[i + 1]) return fail(`${name} の順番が合いません`);
    return x[verts] === limit ? x : fail(`${name} の長さが合いません`);
  };
  const weight = floats("w.weight");
  return {
    object: head.object, materials: head.materials, co, uv, start, poly,
    loopVert: ints("loopVert", verts, loops), normal: floats("normal", loops * 3), slot: ints("slot", slots, faces),
    tris: ints("tris", loops, poly.length * 3), mat: ints("mat", slots, poly.length),
    weights: { groups: head.groups, start: ranges("w.start", weight.length), group: ints("w.group", head.groups.length, weight.length), weight },
    keys: head.keys.map((name, i) => { const index = ints(`k${i}.index`, verts); return { name, index, value: floats(`k${i}.value`, index.length * 3) }; }),
  };
}

export class BridgeReceiver {
  #bridge = new Bridge();
  #epoch = crypto.randomUUID();
  /** オブジェクトごとの、これまでに届いた配列。変わったものだけが届くので、前の分に重ねる */
  #parts = new Map<string, Parts>();
  #problems = new Map<string, string>();

  /** 別のモデルを開いた。つながりは初めからやり直す */
  reset(): void {
    this.#bridge = new Bridge();
    this.#epoch = crypto.randomUUID();
    this.#parts.clear();
    this.#problems.clear();
  }

  /** model が null なら、今は受け取れない。status は、つなぐのをやめたら null。返す model は、変わらなければ null */
  receive(bytes: ArrayBuffer, model: PmxModel | null): { reply: BridgeReply; status: BridgeStatus | null; model: PmxModel | null } {
    const { head, parts } = decode(bytes), ids = new Set(head.objects.map((x) => x.id));
    this.#bridge.keep(ids);
    for (const list of [this.#parts, this.#problems]) for (const id of list.keys()) if (!ids.has(id)) list.delete(id);
    const { state, next, ...note } = this.#take(head.mesh, parts, model);
    return {
      model: next && next !== model ? next : null, reply: { epoch: this.#epoch, model: model?.info.name ?? null, state, ...note },
      status: head.objects.length === 0 ? null : { objects: head.objects.map(({ id, name, waiting }) => ({ name, problem: waiting || (this.#problems.get(id) ?? "") })) },
    };
  }

  #take(mesh: MeshHead | null, given: Parts, model: PmxModel | null): Omit<BridgeReply, "epoch" | "model"> & { next?: PmxModel } {
    if (!model) return { state: "wait", message: "PMX Forge でモデルを開いてください" };
    if (!mesh) return { state: "ok" };
    const before = this.#parts.get(mesh.id);
    if (!before && !mesh.full) return { state: "resend" };
    const parts = mesh.full ? given : { ...before, ...given };
    try {
      const { model: next, linked, unmatched, missingBones } = this.#bridge.receive(model, mesh.id, meshFrom(mesh, parts), mesh.add);
      this.#parts.set(mesh.id, parts);
      this.#problems.delete(mesh.id);
      return { state: "ok", next, linked, unmatched, missingBones };
    } catch (e) {
      const { message } = e as Error;
      this.#parts.delete(mesh.id);
      this.#problems.set(mesh.id, message);
      return { state: e instanceof UnmatchedMeshError ? "unmatched" : "error", message };
    }
  }
}

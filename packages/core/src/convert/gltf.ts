/** VRMの入れ物（glTF 2.0 のバイナリ形式）を読む。 */
import { PmxFormatError } from "../binary.ts";
import type { Vec3, Vec4 } from "../model.ts";
import { compose, identity, multiply } from "./vector.ts";
import type { Matrix } from "./vector.ts";

interface TextureInfo { readonly index: number }
export interface GltfNode { readonly name?: string; readonly children?: readonly number[]; readonly mesh?: number; readonly skin?: number; readonly matrix?: Matrix; readonly translation?: Vec3; readonly rotation?: Vec4; readonly scale?: Vec3; readonly extensions?: any }
export interface GltfMaterial { readonly name?: string; readonly alphaMode?: string; readonly alphaCutoff?: number; readonly doubleSided?: boolean; readonly pbrMetallicRoughness?: { readonly baseColorFactor?: Vec4; readonly baseColorTexture?: TextureInfo }; readonly extensions?: any }
interface Accessor { readonly bufferView?: number; readonly byteOffset?: number; readonly componentType: number; readonly normalized?: boolean; readonly count: number; readonly type: string; readonly sparse?: { readonly count: number; readonly indices: { readonly bufferView: number; readonly byteOffset?: number; readonly componentType: number }; readonly values: { readonly bufferView: number; readonly byteOffset?: number } } }
export interface GltfPrimitive { readonly attributes: Readonly<Record<string, number>>; readonly indices?: number; readonly material?: number; readonly mode?: number; readonly targets?: readonly Readonly<Record<string, number>>[]; readonly extras?: any; readonly extensions?: any }
export interface GltfJson {
  readonly nodes: readonly GltfNode[];
  readonly meshes?: readonly { readonly name?: string; readonly primitives: readonly GltfPrimitive[]; readonly extras?: any }[];
  readonly skins?: readonly { readonly joints: readonly number[]; readonly inverseBindMatrices?: number }[];
  readonly materials?: readonly GltfMaterial[];
  readonly textures?: readonly { readonly source?: number }[];
  readonly images?: readonly { readonly name?: string; readonly mimeType?: string; readonly bufferView?: number }[];
  readonly accessors?: readonly Accessor[];
  readonly bufferViews?: readonly { readonly byteOffset?: number; readonly byteLength: number; readonly byteStride?: number }[];
  readonly extensionsRequired?: readonly string[];
  readonly extensions?: any;
}

const widths: Readonly<Record<string, number>> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
/** 種類ごとの、大きさ、読み方、1とみなす値 */
const components: Readonly<Record<number, readonly [size: number, read: (v: DataView, at: number) => number, one: number]>> = {
  5120: [1, (v, at) => v.getInt8(at), 127], 5121: [1, (v, at) => v.getUint8(at), 255], 5122: [2, (v, at) => v.getInt16(at, true), 32767], 5123: [2, (v, at) => v.getUint16(at, true), 65535],
  5125: [4, (v, at) => v.getUint32(at, true), 1], 5126: [4, (v, at) => v.getFloat32(at, true), 1],
};

export class Gltf {
  readonly json: GltfJson;
  private readonly data: Uint8Array;
  private readonly view: DataView;

  constructor(bytes: Uint8Array) {
    const head = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (bytes.length < 20 || head.getUint32(0, true) !== 0x46546c67 || head.getUint32(4, true) !== 2) throw new PmxFormatError("VRM（glTF 2.0）のファイルではありません");
    let json: GltfJson | null = null, data: Uint8Array = new Uint8Array(0);
    for (let at = 12; at + 8 <= bytes.length;) {
      const size = head.getUint32(at, true), type = head.getUint32(at + 4, true), chunk = bytes.subarray(at + 8, at + 8 + size);
      if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(chunk)); else if (type === 0x004e4942 && data.length === 0) data = chunk;
      at += 8 + size;
    }
    if (!json) throw new PmxFormatError("VRMの中身（JSON）がありません");
    const packed = json.extensionsRequired?.find((x) => /draco|meshopt|basisu/i.test(x));
    if (packed) throw new PmxFormatError(`圧縮されたVRM（${packed}）には対応していません`);
    this.json = json;
    this.data = data;
    this.view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  }

  chunk(index: number): Uint8Array { const { byteOffset = 0, byteLength } = this.json.bufferViews![index]; return this.data.slice(byteOffset, byteOffset + byteLength); }

  read(index: number): Float64Array {
    const { bufferView, byteOffset = 0, componentType, normalized, count, type, sparse } = this.json.accessors![index], width = widths[type], component = components[componentType];
    if (!width || !component || count * width > 1e8) throw new PmxFormatError("VRMのデータの形が不正です");
    const [size, read, one] = component, scale = normalized ? 1 / one : 1, out = new Float64Array(count * width);
    const fill = (from: number, stride: number, n: number, place: (i: number) => number) => {
      for (let i = 0; i < n; i++) for (let k = 0; k < width; k++) out[place(i) * width + k] = read(this.view, from + i * stride + k * size) * scale;
    };
    if (bufferView !== undefined) { const v = this.json.bufferViews![bufferView]; fill((v.byteOffset ?? 0) + byteOffset, v.byteStride ?? width * size, count, (i) => i); }
    if (sparse) {
      const { indices, values } = sparse, ids = this.json.bufferViews![indices.bufferView], [idSize, readId] = components[indices.componentType];
      const start = (ids.byteOffset ?? 0) + (indices.byteOffset ?? 0);
      fill((this.json.bufferViews![values.bufferView].byteOffset ?? 0) + (values.byteOffset ?? 0), width * size, sparse.count, (i) => readId(this.view, start + i * idSize));
    }
    return out;
  }

  /** ノードごとの、親の番号と、全体の座標での行列 */
  placeNodes(): { parents: number[]; world: Matrix[] } {
    const { nodes } = this.json, parents = nodes.map(() => -1), world: Matrix[] = nodes.map(() => identity), done = new Set<number>();
    nodes.forEach((n, i) => n.children?.forEach((c) => { if (parents[c] === -1 && c !== i) parents[c] = i; }));
    const visit = (i: number, above: Matrix) => {
      if (done.has(i)) return;
      done.add(i);
      const { matrix, translation = [0, 0, 0], rotation = [0, 0, 0, 1], scale = [1, 1, 1], children = [] } = nodes[i];
      world[i] = multiply(above, matrix ?? compose(translation, rotation, scale));
      for (const c of children) visit(c, world[i]);
    };
    parents.forEach((p, i) => { if (p < 0) visit(i, identity); });
    return { parents, world };
  }
}

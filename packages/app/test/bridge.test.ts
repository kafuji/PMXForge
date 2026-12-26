import assert from "node:assert/strict";
import { test } from "node:test";
import { BridgeReceiver, bridgeProtocol } from "../src/bridge.ts";
import { makeModel } from "../../core/test/fixture.ts";

const model = makeModel(), v = model.vertices;
/** fixture の1つめの材質（三角形1枚）だけのメッシュ */
const arrays = {
  co: v.positions.slice(0, 9), uv: v.uvs.slice(0, 6), normal: v.normals.slice(0, 9), loopVert: Int32Array.of(0, 1, 2), start: Int32Array.of(0), slot: Int32Array.of(0),
  tris: Int32Array.of(0, 1, 2), poly: Int32Array.of(0), mat: Int32Array.of(0), "w.start": Int32Array.of(0, 0, 0, 0), "w.group": new Int32Array(0), "w.weight": new Float32Array(0),
};
function pack(parts: Record<string, Float32Array | Int32Array> | null, more: object = {}, full = true): ArrayBuffer {
  const list = Object.entries(parts ?? {});
  let at = 0;
  const mesh = parts && { id: "1", object: "顔", materials: ["肌"], groups: [], keys: [], full, add: false, parts: list.map(([k, x]) => { const row = [k, x instanceof Float32Array ? "f4" : "i4", at, x.length]; at += x.byteLength; return row; }) };
  let text = JSON.stringify({ protocol: bridgeProtocol, objects: [{ id: "1", name: "顔", waiting: "" }], mesh, ...more });
  while ((Buffer.byteLength(text) + 4) % 8) text += " ";
  const size = Buffer.alloc(4);
  size.writeUInt32LE(Buffer.byteLength(text));
  return new Uint8Array(Buffer.concat([size, Buffer.from(text), ...list.map(([, x]) => Buffer.from(x.buffer, x.byteOffset, x.byteLength))])).buffer;
}

test("変わった配列だけを前の分に重ね、続きが分からなければ全部を送り直してもらう", () => {
  const receiver = new BridgeReceiver(), co = arrays.co.slice();
  co[1] += 1;
  assert.equal(receiver.receive(pack({ co }, {}, false), model).reply.state, "resend");
  assert.deepEqual([receiver.receive(pack(arrays), model).reply.state, receiver.receive(pack(null), model).model], ["ok", null]);
  assert.equal(receiver.receive(pack({ co }, {}, false), model).model!.vertices.positions[1], co[1]);
  const before = receiver.receive(pack(null), model).reply.epoch;
  receiver.reset();
  assert.notEqual(receiver.receive(pack(null), model).reply.epoch, before);
  assert.equal(receiver.receive(pack({ co }, {}, false), model).reply.state, "resend");
});

test("壊れた形はモデルに当てない", () => {
  const bad = (change: Partial<typeof arrays>) => new BridgeReceiver().receive(pack({ ...arrays, ...change }), model);
  for (const x of [{ co: Float32Array.of(0, 0, NaN, 0, 0, 0, 0, 0, 0) }, { loopVert: Int32Array.of(0, 1, 3) }, { normal: new Float32Array(3) }, { "w.start": Int32Array.of(0, 0, 0, 1) }, { slot: Int32Array.of(5) }]) {
    const { reply, model: next, status } = bad(x);
    assert.deepEqual([reply.state, next, status!.objects[0].problem === ""], ["error", null, false]);
  }
  assert.throws(() => new BridgeReceiver().receive(pack(null, { protocol: 99 }), model), /同じ版/);
  assert.throws(() => new BridgeReceiver().receive(pack(arrays).slice(0, -8), model), /途中で切れて/);
});

test("モデルがなければ待ってもらい、つなぐのをやめたら印を消す", () => {
  const receiver = new BridgeReceiver();
  assert.deepEqual([receiver.receive(pack(arrays), null).reply.state, receiver.receive(pack(null, { objects: [] }), model).status], ["wait", null]);
});

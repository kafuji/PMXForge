import assert from "node:assert/strict";
import { test } from "node:test";
import { deflateSync } from "node:zlib";
import { convertModel, readPmx, validateModel, writePmx } from "../src/index.ts";
import type { PmxModel, Vec3 } from "../src/index.ts";

const at = (m: PmxModel, name: string) => m.bones.find((b) => b.name === name)!;
const near = (a: ArrayLike<number>, b: readonly number[]) => Array.from(a).forEach((v, i) => assert.ok(Math.abs(v - b[i]) < 1e-3, `${a} ≠ ${b}`));
const sound = (m: PmxModel) => { readPmx(writePmx(m)); assert.deepEqual(validateModel(m).filter((x) => x.severity === "error"), []); };

/** T ポーズの人型。メートル、+Z 向き、左が +X */
const body: readonly (readonly [vrm: string, xps: string, parent: number, at: Vec3])[] = [
  ["hips", "pelvis", -1, [0, 1, 0]], ["spine", "spine lower", 0, [0, 1.1, 0]], ["head", "head neck upper", 1, [0, 1.5, 0]],
  ...([["left", 1, 3], ["right", -1, 9]] as const).flatMap(([s, x, n]): [string, string, number, Vec3][] => [
    [`${s}UpperArm`, `arm ${s} shoulder 2`, 1, [0.2 * x, 1.4, 0]], [`${s}LowerArm`, `arm ${s} elbow`, n, [0.45 * x, 1.4, 0]], [`${s}Hand`, `arm ${s} wrist`, n + 1, [0.7 * x, 1.4, 0]],
    [`${s}UpperLeg`, `leg ${s} thigh`, 0, [0.1 * x, 0.9, 0]], [`${s}LowerLeg`, `leg ${s} knee`, n + 3, [0.1 * x, 0.5, 0]], [`${s}Foot`, `leg ${s} ankle`, n + 4, [0.1 * x, 0.1, 0]],
  ]),
];
/** 左手（5番）と頭（2番）に付いた三角形 */
const points: readonly Vec3[] = [[0.7, 1.4, 0], [0.8, 1.4, 0], [0.7, 1.4, 0.1], [0, 1.5, 0.1], [0.1, 1.5, 0.1], [0, 1.6, 0.1]], owners = [5, 5, 5, 2, 2, 2];

test("XPS: 標準ボーンとIKを付け、Tポーズの腕を下げ、隠れた部品をモーフにする", async () => {
  const mesh = (name: string, from: number) => [name, 1, 1, "C:\\work\\skin.dds", 0, 3, ...[0, 1, 2].flatMap((i) => [points[from + i].join(" "), "0 0 1", "255 255 255 255", "0 0", `${owners[from + i]} 0 0 0`, "1 0 0 0"]), 1, "0 2 1"];
  const text = [body.length, ...body.flatMap(([, name, parent, p]) => [name, parent, p.join(" ")]), 2, ...mesh("5_body_0.1_0_0", 0), ...mesh("5_-mask_0.1_0_0", 3)].join("\n");
  const { model } = await convertModel("a.mesh.ascii", new TextEncoder().encode(text), ["Skin.png"]);
  sound(model);
  assert.deepEqual(model.textures, ["Skin.png"]);
  const [arm, elbow] = ["左腕", "左ひじ"].map((x) => at(model, x).position), down = Math.atan2(arm[1] - elbow[1], elbow[0] - arm[0]) * 180 / Math.PI;
  assert.ok(Math.abs(down - 35) < 0.1);
  near(model.vertices.positions.subarray(0, 3), at(model, "左手首").position);
  near(at(model, "頭").position, [0, 18.75, 0]);
  assert.equal(at(model, "左足ＩＫ").ik!.target, model.bones.indexOf(at(model, "左足首")));
  assert.deepEqual(model.materials.map((x) => x.diffuse[3]), [1, 0]);
  assert.equal(model.morphs[0].type, 8);
  await assert.rejects(convertModel("a.mesh.ascii", new TextEncoder().encode(text.slice(0, 200))), { name: "PmxFormatError" });
});

/** 左半分が不透明、右半分が透明の、2×1 の画像 */
function halfClear(): Buffer {
  const chunk = (type: string, data: Buffer) => { const size = Buffer.alloc(4); size.writeUInt32BE(data.length); return Buffer.concat([size, Buffer.from(type), data, Buffer.alloc(4)]); };
  const head = Buffer.alloc(13); head.writeUInt32BE(8, 0); head.writeUInt32BE(1, 4); head.set([8, 6], 8);
  const row = Buffer.concat([Buffer.from([0]), ...Array.from({ length: 8 }, (_, i) => Buffer.from([200, 0, 0, i < 4 ? 255 : 0]))]);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(row)), chunk("IEND", Buffer.alloc(0))]);
}

test("VRM 1.0: 左右と向き、表情、揺れもの、透明な面", async () => {
  const parts: Buffer[] = [], bufferViews: object[] = [], accessors: object[] = [];
  let size = 0;
  const view = (data: Buffer) => { const padded = Buffer.concat([data, Buffer.alloc((4 - data.length % 4) % 4)]); bufferViews.push({ byteOffset: size, byteLength: data.length }); parts.push(padded); size += padded.length; return bufferViews.length - 1; };
  const floats = (type: string, rows: readonly (readonly number[])[]) => accessors.push({ bufferView: view(Buffer.from(Float32Array.from(rows.flat()).buffer)), componentType: 5126, count: rows.length, type }) - 1;
  const bytes = (type: string, rows: readonly (readonly number[])[]) => accessors.push({ bufferView: view(Buffer.from(rows.flat())), componentType: 5121, count: rows.length, type }) - 1;
  const hair: readonly Vec3[] = [[0, 1.5, -0.1], [0, 1.3, -0.1], [0, 1.1, -0.1]], all = [...body.map(([, , parent, p]) => ({ parent, p })), ...hair.map((p, i) => ({ parent: i === 0 ? 2 : body.length + i - 1, p }))];
  const nodes: Record<string, unknown>[] = all.map(({ parent, p }, i) => ({
    name: body[i]?.[0] ?? `hair${i}`, translation: parent < 0 ? p : p.map((v, k) => v - all[parent].p[k]), children: all.flatMap((x, k) => (x.parent === i ? [k] : [])),
  }));
  const attributes = { POSITION: floats("VEC3", points), NORMAL: floats("VEC3", points.map(() => [0, 0, 1])), TEXCOORD_0: floats("VEC2", points.map((_, i) => [i < 3 ? 0.1 : 0.9, 0.5])), JOINTS_0: bytes("VEC4", owners.map((o) => [o, 0, 0, 0])), WEIGHTS_0: floats("VEC4", owners.map(() => [1, 0, 0, 0])) };
  const inverse = floats("MAT4", all.map(({ p }) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -p[0], -p[1], -p[2], 1]));
  const indices = bytes("SCALAR", [[0], [1], [2], [3], [4], [5]]), move = floats("VEC3", points.map((_, i) => [0, i < 3 ? 0 : 0.01, 0]));
  nodes.push({ mesh: 0, skin: 0 });
  const image = view(halfClear()), first = body.length, joint = (node: number) => ({ node, stiffness: 1, dragForce: 0.4, hitRadius: 0.02 });
  const json = {
    asset: { version: "2.0" }, nodes, bufferViews, accessors, buffers: [{ byteLength: size }], skins: [{ joints: all.map((_, i) => i), inverseBindMatrices: inverse }],
    meshes: [{ primitives: [{ attributes, indices, material: 0, targets: [{ POSITION: move }] }] }], images: [{ name: "skin", mimeType: "image/png", bufferView: image }], textures: [{ source: 0 }],
    materials: [{ name: "Skin", alphaMode: "MASK", pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
    extensions: {
      VRMC_vrm: { meta: { name: "試験" }, humanoid: { humanBones: Object.fromEntries(body.map(([name], node) => [name, { node }])) }, expressions: { preset: { aa: { morphTargetBinds: [{ node: nodes.length - 1, index: 0, weight: 1 }] } } } },
      VRMC_springBone: { springs: [{ name: "Hair", joints: [joint(first), joint(first + 1), joint(first + 2)] }] },
    },
  };
  const chunk = (type: number, data: Buffer) => { const head = Buffer.alloc(8); head.writeUInt32LE(data.length, 0); head.writeUInt32LE(type, 4); return Buffer.concat([head, data]); };
  const text = Buffer.from(JSON.stringify(json)), content = Buffer.concat([chunk(0x4e4f534a, Buffer.concat([text, Buffer.alloc((4 - text.length % 4) % 4, 0x20)])), chunk(0x004e4942, Buffer.concat(parts))]);
  const { model, files } = await convertModel("a.vrm", Buffer.concat([Buffer.from("glTF"), Buffer.from(Uint32Array.of(2, content.length + 12).buffer), content]));
  sound(model);
  assert.equal(model.info.name, "試験");
  assert.ok(at(model, "左腕").position[0] > 0);
  near(model.vertices.positions.subarray(9, 12), [0, 18.75, -1.25]);
  assert.deepEqual([...model.indices].sort(), [0, 1, 2], "透明な所だけに当たる頭の面は残らない");
  assert.deepEqual(files.map((f) => f.path), ["tex\\skin.png"]);
  const [mouth] = model.morphs;
  assert.equal(mouth.name, "あ");
  assert.ok(mouth.type === 1);
  near(mouth.offsets.values.subarray(0, 3), [0, 0.125, 0]);
  assert.ok(model.rigidBodies.length >= 2 && model.joints.length >= 1);
});

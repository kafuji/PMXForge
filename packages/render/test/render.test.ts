import assert from "node:assert/strict";
import { test } from "node:test";
import { boneAxes, surfaceChoices } from "@pmxforge/core";
import type { PmxModel } from "@pmxforge/core";
import { Box3, Matrix4, Ray, Vector2, Vector3 } from "three";
import { clipRange, OrbitCamera } from "../src/camera.ts";
import { decodeDds, decodeTga } from "../src/decode.ts";
import { Extent } from "../src/extent.ts";
import { Gizmo } from "../src/gizmo.ts";
import { edgeLength } from "../src/model-view.ts";
import { applyWorldDelta, mirrorMatrix, poseMatrix, scaleSize } from "../src/gizmo-math.ts";
import { sceneTheme, themes } from "../src/theme.ts";
import { nearSegment } from "../src/marks.ts";
import { hitShape } from "../src/overlays.ts";
import { dotnetRandom } from "../src/surface-pattern.ts";
import { falloff, lightAngles, lightPresets, lightValues, lightVector, newLight, readLighting, onSphere, shadowCasters, standardLighting, turned } from "../src/lights.ts";
import { shadowView } from "../src/shadows.ts";
import { SurfaceSlot, discContrast, emissionOf, fillSurface, irisFrames, metresPerUv, surfaceFlow, surfaceLook, surfaceRoughness } from "../src/surface.ts";
import { Transform } from "../src/transform.ts";
import type { Constraint, Projector } from "../src/transform.ts";
import type { GizmoChange, RuntimeView, TransformKind } from "../src/types.ts";
import { ModelRuntime } from "@pmxforge/runtime";
import { makeModel } from "../../core/test/fixture.ts";

const near = (actual: readonly number[], expected: readonly number[], tolerance = 1e-5) =>
  actual.forEach((v, i) => assert.ok(Math.abs(v - expected[i]) < tolerance, `${actual} != ${expected}`));

function tga(type: number, bits: number, descriptor: number, body: number[], width = 2, height = 2): Uint8Array {
  const head = new Uint8Array(18);
  head[2] = type; head[12] = width; head[14] = height; head[16] = bits; head[17] = descriptor;
  return new Uint8Array([...head, ...body]);
}

test("TGA: 下から並ぶ24bitを上からのRGBAに直す", () => {
  const image = decodeTga(tga(2, 24, 0, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]))!;
  assert.deepEqual([...image.data], [9, 8, 7, 255, 12, 11, 10, 255, 3, 2, 1, 255, 6, 5, 4, 255]);
});

test("TGA: RLEの32bitと、すべて0のアルファ", () => {
  const image = decodeTga(tga(10, 32, 0x28, [0x82, 1, 2, 3, 128, 0x00, 9, 8, 7, 64]))!;
  assert.deepEqual([...image.data], [3, 2, 1, 128, 3, 2, 1, 128, 3, 2, 1, 128, 7, 8, 9, 64]);
  const blank = decodeTga(tga(2, 32, 0x28, [1, 2, 3, 0], 1, 1))!;
  assert.deepEqual([...blank.data], [3, 2, 1, 255]);
  assert.equal(decodeTga(new Uint8Array(40).fill(77)), null);
  // 中身のない巨大な画像のために確保しない。途中で切れた画像は、ある所まで映す
  for (const type of [2, 10]) { const bomb = tga(type, 32, 0, [1, 2, 3, 4, 5]); bomb[13] = bomb[15] = 0x20; assert.equal(decodeTga(bomb), null); }
  assert.deepEqual([...decodeTga(tga(3, 8, 0x20, [7, 8, 9]))!.data.filter((_, i) => i % 4 === 0)], [7, 8, 9, 0]);
});

function dds(width: number, height: number, fourCC: string, body: number[], bits = 0, masks: number[] = []): Uint8Array {
  const bytes = new Uint8Array(128 + body.length);
  const view = new DataView(bytes.buffer);
  bytes.set([0x44, 0x44, 0x53, 0x20]);
  view.setUint32(12, height, true);
  view.setUint32(16, width, true);
  view.setUint32(80, fourCC ? 4 : 0x41, true);
  if (fourCC) bytes.set([...fourCC].map((c) => c.charCodeAt(0)), 84);
  view.setUint32(88, bits, true);
  masks.forEach((mask, i) => view.setUint32(92 + i * 4, mask, true));
  bytes.set(body, 128);
  return bytes;
}

test("辺の長さ: 平均を測り、壊れた番号は飛ばす", () => {
  const vertices = { count: 3, positions: new Float32Array([0, 0, 0, 3, 0, 0, 0, 4, 0]) } as PmxModel["vertices"], indices = new Uint32Array([0, 1, 2, 0, 1, 99]);
  assert.equal(edgeLength({ vertices, indices }, 0, 3), 4);
  assert.equal(edgeLength({ vertices, indices }, 3, 6), 3);
  assert.equal(edgeLength({ vertices, indices }, 0, 0), 0);
});

test("DDS: DXT1・DXT5・無圧縮", () => {
  // 赤 > 青 の4色。1行目が 0,1,2,3
  const color = [0x00, 0xf8, 0x1f, 0x00, 0b11100100, 0, 0, 0];
  const dxt1 = decodeDds(dds(4, 4, "DXT1", color))!;
  assert.deepEqual([...dxt1.data.slice(0, 16)], [255, 0, 0, 255, 0, 0, 255, 255, 170, 0, 85, 255, 85, 0, 170, 255]);
  // 小さい順なら3色＋透明
  const clear = decodeDds(dds(4, 4, "DXT1", [0x1f, 0x00, 0x00, 0xf8, 0b11, 0, 0, 0]))!;
  assert.deepEqual([...clear.data.slice(0, 8)], [0, 0, 0, 0, 0, 0, 255, 255]);
  // 最後の画素の番号は 48bit の末尾にある
  const dxt5 = decodeDds(dds(4, 4, "DXT5", [200, 100, 0b001000, 0, 0, 0, 0, 0b00100000, ...color]))!;
  assert.deepEqual([3, 7, 63].map((i) => dxt5.data[i]), [200, 100, 100]);
  const raw = decodeDds(dds(1, 1, "", [1, 2, 3, 4], 32, [0xff0000, 0xff00, 0xff, 0xff000000]))!;
  assert.deepEqual([...raw.data], [3, 2, 1, 4]);
  assert.equal(decodeDds(dds(8192, 8192, "DXT1", color)), null);
  assert.equal(decodeDds(dds(8192, 8192, "", [1, 2, 3, 4], 32)), null);
});

test("ギズモ: 姿勢がついたまま動かしても、初期姿勢の値に戻せる", () => {
  const carry = poseMatrix([3, -2, 5], [0.4, 1.1, -0.7]);
  const item = { position: [1, 2, 3] as const, rotation: [0.2, 2.9, 0.1] as const, carry };
  const same = applyWorldDelta(item, new Matrix4());
  near(same.position, item.position);
  near(same.rotation, item.rotation);

  const moved = applyWorldDelta(item, new Matrix4().makeTranslation(0, 1, 0));
  const shown = new Vector3(...moved.position).applyMatrix4(carry).sub(new Vector3(...item.position).applyMatrix4(carry));
  near(shown.toArray(), [0, 1, 0]);
  near(moved.rotation, item.rotation);
});

test("ギズモ: three.js の空間での回転がPMXの角度になる", () => {
  // three.js で +Y まわりに回すと、Zを反転したPMXでは逆向き
  const delta = mirrorMatrix(new Matrix4().makeRotationY(0.5));
  const item = { position: [0, 0, 0] as const, rotation: [0, 0, 0] as const, carry: new Matrix4() };
  near(applyWorldDelta(item, delta).rotation, [0, -0.5, 0]);
  near(applyWorldDelta(item, mirrorMatrix(new Matrix4().makeRotationZ(0.5))).rotation, [0, 0, 0.5]);
});

test("剛体の拡大と、光線との交差", () => {
  near(scaleSize(2, [1, 2, 7], [1, 1.5, 2]), [2, 3, 7]);
  const down = new Ray(new Vector3(0, 10, 0), new Vector3(0, -1, 0));
  near([hitShape(2, [1, 4, 0], down)!.near, hitShape(2, [1, 4, 0], down)!.far], [7, 13]);
  near([hitShape(1, [1, 2, 3], down)!.near], [8]);
  assert.equal(hitShape(0, [1, 0, 0], new Ray(new Vector3(2, 10, 0), new Vector3(0, -1, 0))), null);
});

// 正面から平行投影で見る。原点が画面の (100, 100)、1単位が10ピクセル
const frontView: Projector = {
  right: new Vector3(1, 0, 0), up: new Vector3(0, 1, 0), back: new Vector3(0, 0, -1),
  ray: (x, y) => ({ origin: new Vector3((x - 100) / 10, (100 - y) / 10, -50), direction: new Vector3(0, 0, 1) }),
  project: (p) => new Vector2(100 + p.x * 10, 100 - p.y * 10),
};
function drag(kind: TransformKind, constraint: Constraint | null, to: [number, number], typed: number | null = null, snap = false): (p: [number, number, number]) => number[] {
  const t = new Transform({
    kind, constraint, pivot: new Vector3(), axes: [new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0, 1)], start: new Vector2(110, 100), handle: false,
  }, frontView);
  const { delta } = t.at(new Vector2(...to), snap, false, typed);
  return (p) => new Vector3(...p).applyMatrix4(delta).toArray();
}
test("変形: カーソルの動きと同じ向きに動く", () => {
  near(drag("translate", null, [125, 90])([0, 0, 0]), [1.5, 1, 0]);
  near(drag("translate", { axis: 0, plane: false }, [125, 90])([0, 0, 0]), [1.5, 0, 0]);
  near(drag("translate", { axis: 0, plane: true }, [125, 90])([0, 0, 0]), [0, 1, 0]);
  near(drag("translate", null, [125.4, 90], null, true)([0, 0, 0]), [1.5, 1, 0]);
  near(drag("rotate", null, [100, 90])([1, 0, 0]), [0, 1, 0]);
  near(drag("scale", null, [120, 100])([1, 1, 1]), [2, 2, 2]);
});
test("変形: 入力した数値をそのまま使う", () => {
  near(drag("translate", { axis: 2, plane: false }, [110, 100], -3)([0, 0, 0]), [0, 0, -3]);
  near(drag("rotate", { axis: 2, plane: false }, [110, 100], 90)([1, 0, 0]), [0, 1, 0]);
  near(drag("scale", { axis: 1, plane: true }, [110, 100], 3)([1, 1, 1]), [3, 1, 3]);
});
test("視点: そろえた向きだけ平行投影になり、選んだ投影は回しても残る", () => {
  const camera = new OrbitCamera();
  camera.setView("top", false);
  const state = () => `${camera.state.view} ${camera.state.orthographic}`;
  assert.equal(state(), "top true");
  camera.orbit(10, 0, 500);
  assert.equal(state(), "null false");
  camera.setOrthographic(true);
  camera.orbit(10, 0, 500);
  assert.equal(state(), "null true");
});

test("描く範囲: 戦艦から妖精まで、モデルを切らずに詰める", () => {
  for (const scale of [0.05, 1, 150]) {
    // 2本のボーンに付いた、奥行きの違う2点ずつの頂点
    const positions = Float32Array.from([0, 0, -4, 0, 20, -4, 0, 0, 4, 0, 20, 4], (v) => v * scale);
    const vertices = { positions, count: 4, boneIndices: Int32Array.from([0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]), boneWeights: Float32Array.from([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]) };
    const extent = new Extent(), skin = new Float32Array(32);
    extent.update({ vertices, bones: [{}, {}], morphs: [{ type: 1, offsets: { indices: Int32Array.of(3), values: Float32Array.of(0, 0, scale) } }] } as unknown as PmxModel);
    new Matrix4().toArray(skin, 0);
    new Matrix4().makeTranslation(0, 0, 2 * scale).toArray(skin, 16);
    const [min, max] = extent.range(skin, 0, 0, 1, 0)!;
    assert.ok(min <= -4 * scale && max >= 7 * scale && max - min < 40 * scale, `${min}〜${max}`);

    const orbit = new OrbitCamera();
    orbit.size = extent.size;
    orbit.frame(new Box3(new Vector3(-5, 0, -4).multiplyScalar(scale), new Vector3(5, 20, 4).multiplyScalar(scale)), false);
    const front = orbit.distance - 4 * scale, back = orbit.distance + 4 * scale;
    const whole = clipRange(orbit.camera, [front, back], extent.size, null);
    assert.ok(whole.near > front * 0.9 && whole.near < front && whole.far > back, `全体 ${whole.near}〜${whole.far}`);
    for (let i = 0; i < 200; i++) orbit.zoom(0.8, 0, 0, 1000);
    while (orbit.update(0.1));
    const inside = clipRange(orbit.camera, [-4 * scale, 4 * scale], extent.size, null);
    assert.ok(orbit.distance <= 0.4 && inside.near > 0 && inside.near < orbit.distance * 0.05 && inside.far > 4 * scale, `中 ${orbit.distance} ${inside.near}〜${inside.far}`);
    assert.deepEqual(clipRange(orbit.camera, [front, back], extent.size, { near: 2, far: 1 }), { near: 2, far: 2.001 });
  }
});

test("ブラシ: 速く動かしても、通った所をすべて塗る", () => {
  const a = { x: 0, y: 0 }, b = { x: 100, y: 0 };
  assert.ok(nearSegment({ x: 50, y: 9 }, a, b, 10));
  assert.ok(!nearSegment({ x: 50, y: 11 }, a, b, 10));
  assert.ok(!nearSegment({ x: 111, y: 0 }, a, b, 10));
  assert.ok(nearSegment({ x: 6, y: 8 }, a, a, 10));
});

test("背景の色: 格子は背景の明るさに合わせ、ボーンの色は一覧と同じまま", () => {
  const white = sceneTheme("dark", [1, 1, 1]);
  assert.deepEqual([white.top, white.bottom, white.grid, white.bone], [[1, 1, 1], [1, 1, 1], themes.light.grid, themes.dark.bone]);
  assert.deepEqual(sceneTheme("light", [0, 0, 0]).grid, themes.dark.grid);
  assert.equal(sceneTheme("light", null), themes.light);
});

const typed = (surface: string, surfaceStrength = 1, blend = "") => ({ surface, surfaceStrength, blend });

test("材質タイプの質感: 選べるタイプすべてに値があり、模様の細かさは面の実寸から、滑らかさはスフィアの明暗差から決める", () => {
  assert.deepEqual(surfaceChoices.filter((c) => !surfaceLook(typed(c.value))), []);
  assert.equal(surfaceLook(typed("toString")), null);
  // 1辺が1単位（8cm）の三角形が、UVの半分を使う
  const vertices = { count: 3, positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), uvs: new Float32Array([0, 0, 0.5, 0, 0, 0.5]) } as PmxModel["vertices"];
  near([metresPerUv({ vertices, indices: new Uint32Array([0, 1, 2, 0, 1, 99]) }, 0, 6)], [0.16]);
  near(irisFrames({ vertices, indices: new Uint32Array([0, 1, 2]) }, 0, 3)!, [0.25, 0.75, 4, 4, 0.25, 0.75, 4, 4]);
  // UVが潰れていれば、模様と、向きのある反射を省く
  const out = new Float32Array(SurfaceSlot.Length);
  fillSurface(out, surfaceLook(typed("hair")), 1, { vertices: { ...vertices, uvs: new Float32Array(6) }, indices: new Uint32Array([0, 1, 2]) }, 0, 3);
  near([out[SurfaceSlot.Kind], out[SurfaceSlot.Tiling], out[SurfaceSlot.Anisotropy], out[SurfaceSlot.Hair]], [2, 0, 0, 0]);
  // 強さは模様と金属に掛かり、金属と縁は1で止まる。0はタイプなしと同じ
  assert.equal(surfaceLook(typed("skin", 0)), null);
  assert.equal(surfaceLook(typed("skin", 1, "additive")), null, "加算の材質には質感を付けない");
  const strong = [0.5, 1, 2].map((s) => {
    const look = new Float32Array(SurfaceSlot.Length);
    fillSurface(look, surfaceLook(typed("metal/brushed", s)), s, { vertices, indices: new Uint32Array([0, 1, 2]) }, 0, 3);
    return look;
  });
  near([0, 2].map((k) => strong[k][SurfaceSlot.Bump] / strong[1][SurfaceSlot.Bump]), [0.5, 2]);
  near(strong.map((look) => look[SurfaceSlot.Metal] / strong[1][SurfaceSlot.Metal]), [0.5, 1, 1]);
  near([null, 0, 1].map((contrast) => surfaceRoughness(surfaceLook(typed("skin"))!, contrast)), [0.498, 0.57, 0.39]);
  assert.ok(discContrast(new Uint8Array(8 * 8 * 4).fill(200), 8, 8) < 1e-6);
  const random = dotnetRandom(0); // .NET の new Random(0) の最初の値
  near([random(), random()], [0.7262432699679598, 0.8173253595909687]);
});

test("材質タイプの質感: 横長の毛束は向きを変え、UVの継ぎ目ではつやの向きを揃える", () => {
  // 縦長の毛束と、同じ辺で接する、UVでは横倒しの毛束
  const vertices = {
    count: 6, positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 4, 0, 0, 0, 0, -1, 0, 0, 0, 4, 0]), normals: new Float32Array([0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1]),
    uvs: new Float32Array([0, 0.4, 0.1, 0.4, 0, 0, 0.5, 0.5, 0.5, 0.6, 0.9, 0.5]),
  } as PmxModel["vertices"];
  const model = { vertices, indices: new Uint32Array([0, 1, 2, 3, 5, 4]), materials: [{ ...typed("hair"), indexCount: 6 }] } as unknown as PmxModel;
  const { tangents, flow } = surfaceFlow(model)!;
  assert.deepEqual([...flow].map((v) => Math.sign(v)), [1, 1, 1, -1, -1, -1]);
  near([0, 2, 3, 5].map((v) => Math.abs(flow[v])), [0.025, 0.025, 0.025, 0.025]);
  near([0, 1, 2].map((k) => Math.abs(tangents[k])), [1, 0, 0]);
  near([0, 1, 2].map((k) => Math.abs(tangents[12 + k])), [0, 1, 0]);
  assert.equal(surfaceFlow({ ...model, materials: [{ ...typed("hair", 0), indexCount: 6 }] } as unknown as PmxModel), null);
});

test("発光: メタ情報の指定を先に見て、なければ反射強度が100を超える材質を光らせる", () => {
  const m = { emission: false, emissionColor: [1, 0.5, 0] as const, emissionIntensity: 2, specular: [0.5, 0, 0] as const, specularPower: 110 };
  assert.deepEqual(emissionOf({ ...m, emission: true }), [2, 1, 0]);
  assert.deepEqual(emissionOf(m), [1.25, 0, 0]);
  assert.deepEqual(emissionOf({ ...m, specular: [0, 0, 0] }), [2.5, 2.5, 2.5]);
  assert.deepEqual(emissionOf({ ...m, specularPower: 100 }), [0, 0, 0]);
  assert.deepEqual(emissionOf({ ...m, specular: [NaN, 0.5, NaN] }), [0, 1.25, 0]);
});

test("標準の光は、MMD の初めの光と同じ", () => {
  const v = lightValues(standardLighting, [0, 10, 0], 12), k = 1 / Math.sqrt(1.5);
  near(v.mmdDirection, [-0.5 * k, -k, 0.5 * k]);
  near(v.mmdColor, [154 / 255, 154 / 255, 154 / 255]);
  assert.equal(v.count, 1);
  near([...v.tint.slice(0, 4), ...v.sky], [1, 1, 1, 0, 1, 1, 1]);
  assert.ok(lightPresets.every((p) => readLighting(JSON.parse(JSON.stringify(p.lighting)))));
});

test("影の範囲: 大きさや灯りの位置によらず、モデルが収まる", () => {
  for (const size of [0.01, 12, 5000]) {
    const corners = [-1, 1].flatMap((x) => [0, 2].flatMap((y) => [-0.3, 0.3].map((z) => [x * size, y * size, z * size] as const)));
    const reach = (a: number, b: number, c: number): [number, number] => { const d = corners.map(([x, y, z]) => a * x + b * y + c * z); return [Math.min(...d), Math.max(...d)]; };
    for (const [kind, at] of [["sun", [0, 1, 0]], ["sun", [0.5, 0.7, -0.5]], ["point", [0, 5 * size, 0]], ["point", [2 * size, 3 * size, -4 * size]]] as const) {
      const { elements: e } = shadowView({ kind, at }, reach)!.matrix;
      for (const [x, y, z] of corners) {
        const [u, v, depth, w] = [0, 1, 2, 3].map((r) => e[r] * x + e[r + 4] * y + e[r + 8] * z + e[r + 12]);
        assert.ok(w > 0 && [u, v, depth].every((a) => Math.abs(a / w) <= 1), `${kind} ${at} ${size}`);
      }
    }
    assert.ok(shadowView({ kind: "point", at: [0, size, 0] }, reach)!.matrix.elements.every(Number.isFinite), "モデルの真ん中の灯り");
  }
  assert.equal(shadowView({ kind: "sun", at: [0, 1, 0] }, () => null), null);
});

test("影を落とす灯り: MMD は1つめだけを平行光として、RevivR は点いている灯りすべて", () => {
  const lighting = { ...standardLighting, lights: [newLight({ kind: "point" }), newLight({ on: false }), newLight()] };
  assert.deepEqual(shadowCasters(lighting, "mmd", [0, 0, 0], 1).map((c) => c.kind), ["sun"]);
  assert.deepEqual(shadowCasters(lighting, "revivr", [0, 0, 0], 1).map((c) => c.kind), ["point", "sun"]);
});

test("点光源は、モデルの大きさによらず、中心で決めた明るさになる", () => {
  for (const size of [0.01, 12, 5000]) {
    const v = lightValues({ ...standardLighting, lights: [newLight({ on: false }), newLight({ kind: "point", yaw: 90, pitch: 0, brightness: 0.5 })] }, [0, size, 0], size);
    assert.equal(v.count, 1, "消した灯りは数えない");
    near([...v.place.slice(0, 4)].map((x, i) => (i < 3 ? x / size : x)), [1.5, 1, 0, 1], 1e-4);
    assert.ok(Math.abs(v.tint[0] * falloff(1.5 * size, 6 * size) - 0.5) < 1e-4);
    near(v.mmdColor, [0, 0, 0]);
  }
});

test("灯りの向きは、角度と行き来でき、画面でつかんだ玉はカーソルに付いて動く", () => {
  const { yaw, pitch } = lightAngles(lightVector({ yaw: -130, pitch: 25 }));
  near([yaw, pitch], [-130, 25]);
  assert.equal(turned(standardLighting, 200).lights[0].yaw, -115);
  near(onSphere(0.6, 0, true), [0.6, 0, 0.8]);
  near(onSphere(0.6, 0, false), [0.6, 0, -0.8]);
  near(onSphere(0, 1.4, true), [0, 0.6, -0.8]);
});

test("壊れた光の設定は読まない", () => {
  const light = newLight();
  for (const lights of [[], [{ ...light, yaw: null }], [{ ...light, color: [1, 2, 0] }], Array(5).fill(light), [null]]) assert.equal(readLighting({ ...standardLighting, lights }), null);
  assert.equal(readLighting(null), null);
});

test("ポーズのローカル軸: 書かれた軸、なければ腕は先の向き、ほかはモデル全体と同じ", () => {
  const bone = { name: "", parent: -1, position: [0, 0, 0], flags: 0, tailBone: -1, tailOffset: null, fixedAxis: null, localAxis: null };
  const model = { bones: [
    { ...bone, name: "右腕", tailOffset: [-2, -2, 0] }, { ...bone, name: "頭", tailOffset: [0, 1, 0] },
    { ...bone, name: "左腕", flags: 0x800, localAxis: { x: [0, 1, 0], z: [0, 0, -1] } }, { ...bone, name: "左腕捩", flags: 0x400, fixedAxis: [0, 0, 1] },
  ] } as unknown as PmxModel;
  const axis = (i: number, k: number) => { const m = new Matrix4().makeBasis(...boneAxes(model, i).map((v) => new Vector3(...v)) as [Vector3, Vector3, Vector3]); assert.ok(Math.abs(m.determinant() - 1) < 1e-6); return new Vector3().setFromMatrixColumn(m, k).toArray(); };
  near(axis(0, 0), [-Math.SQRT1_2, -Math.SQRT1_2, 0]); near(axis(0, 2), [0, 0, 1]);
  near(axis(1, 0), [1, 0, 0]);
  near(axis(2, 0), [0, 1, 0]); near(axis(2, 2), [0, 0, -1]);
  near(axis(3, 0), [0, 0, 1]);
});

test("ギズモ: ボーン・剛体・ジョイントを混ぜて、まとめて動かし、回し、拡大する", () => {
  const front: Projector = {
    ray: (x, y) => ({ origin: new Vector3(x / 100, -y / 100, -50), direction: new Vector3(0, 0, 1) }), project: (p) => new Vector2(p.x * 100, -p.y * 100),
    right: new Vector3(1, 0, 0), up: new Vector3(0, 1, 0), back: new Vector3(0, 0, -1),
  };
  const base = makeModel(), model: PmxModel = {
    ...base, bones: base.bones.map((b, i) => (i === 0 ? { ...b, position: [0, 0, 0] } : b)),
    rigidBodies: base.rigidBodies.map((b, i) => (i === 0 ? { ...b, bone: 0, shape: 0, position: [2, 0, 0], rotation: [0, 0, 0], size: [1, 1, 1] } : b)),
    joints: base.joints.map((j, i) => (i === 0 ? { ...j, bodyA: 0, bodyB: 0, position: [4, 0, 0], rotation: [0, 0, 0] } : j)),
  };
  const runtime = new ModelRuntime(model);
  runtime.evaluate(0);
  const run = (kind: TransformKind, typed: string): GizmoChange => {
    const gizmo = new Gizmo(front, () => {}), changes: GizmoChange[] = [];
    gizmo.setMode("all", "world");
    gizmo.setSelection([{ target: "rigidBodies", indices: [0] }, { target: "bones", indices: [0] }, { target: "joints", indices: [0] }]);
    gizmo.sync(runtime as unknown as RuntimeView);
    gizmo.onChange = (change) => changes.push(change);
    assert.equal(gizmo.begin(kind), null);
    for (const key of [...typed, "Enter"]) gizmo.key({ key, shiftKey: false, ctrlKey: false });
    return changes.at(-1)!;
  };
  const read = ({ items }: GizmoChange) => Object.fromEntries(items.map(({ target, position }) => [target, position!.map((v) => Math.round(v * 1e4) / 1e4 + 0)]));
  const moved = run("translate", "y3");
  assert.deepEqual(moved.chosen, { rigidBodies: [0], bones: [0], joints: [0] });
  assert.deepEqual(read(moved), { rigidBodies: [2, 3, 0], bones: [0, 3, 0], joints: [4, 3, 0] });
  const turned = run("rotate", "z180");
  assert.deepEqual(read(turned), { rigidBodies: [2, 0, 0], bones: [4, 0, 0], joints: [0, 0, 0] });
  assert.ok(turned.items.every((x) => (x.rotation === undefined) === (x.target === "bones")));
  const grown = run("scale", "2");
  assert.deepEqual(read(grown), { rigidBodies: [2, 0, 0], bones: [-2, 0, 0], joints: [6, 0, 0] });
  near(grown.items.find((x) => x.target === "rigidBodies")!.size!, [2, 1, 1]);
});

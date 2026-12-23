import assert from "node:assert/strict";
import { test } from "node:test";
import { itemDefaults } from "@pmxforge/core";
import { makeModel } from "../../core/test/fixture.ts";
import { ModelRuntime, MotionPlayer, readVmd } from "../src/index.ts";

type Key = { frame: number; x: number; curve?: number[] };
/** name は Shift_JIS のバイト列 */
function makeVmd(bones: { name: number[]; keys: Key[] }[], ik: { frame: number; name: number[]; enabled: boolean }[] = []): Uint8Array {
  const out: number[] = [];
  const bytes = (values: number[], size: number) => { for (let i = 0; i < size; i++) out.push(values[i] ?? 0); };
  const u32 = (v: number) => out.push(...new Uint8Array(Uint32Array.of(v).buffer));
  const f32 = (...v: number[]) => out.push(...new Uint8Array(Float32Array.from(v).buffer));
  bytes([..."Vocaloid Motion Data 0002"].map((c) => c.charCodeAt(0)), 30);
  bytes([], 20);
  u32(bones.reduce((n, b) => n + b.keys.length, 0));
  for (const { name, keys } of bones) for (const { frame, x, curve = [20, 20, 107, 107] } of keys) {
    bytes(name, 15); u32(frame); f32(x, 0, 0, 0, 0, 0, 1);
    const row = curve.flatMap((v) => [v, 20, 20, 20]);
    bytes(row, 16);
    for (let k = 1; k < 4; k++) bytes(row.slice(k), 16);
  }
  for (let section = 0; section < 4; section++) u32(0);
  u32(ik.length);
  for (const { frame, name, enabled } of ik) { u32(frame); out.push(1); u32(1); bytes(name, 20); out.push(enabled ? 1 : 0); }
  return Uint8Array.from(out);
}

const center = [0x83, 0x5a, 0x83, 0x93, 0x83, 0x5e, 0x81, 0x5b]; // センター
const legIk = [0x91, 0xab, 0x49, 0x4b]; // 足IK
/** 「あいうえおかきく」は16バイトなので、最後の文字が半分で切れる */
const long = [0xa0, 0xa2, 0xa4, 0xa6, 0xa8, 0xa9, 0xab, 0xad].flatMap((b) => [0x82, b]).slice(0, 15);

test("VMD: 補間、15バイトで切れた名前、IKの切替", () => {
  const base = makeModel(), model = { ...base, bones: [...base.bones, { ...itemDefaults.bones, name: "あいうえおかきくけこ" }] };
  const motion = readVmd(makeVmd([
    { name: center, keys: [{ frame: 30, x: 10 }, { frame: 0, x: 0 }, { frame: 60, x: 0, curve: [127, 0, 127, 0] }] },
    { name: long, keys: [{ frame: 0, x: 5 }] },
    { name: [0x41], keys: [{ frame: 0, x: 5 }] },
  ], [{ frame: 0, name: legIk, enabled: false }, { frame: 30, name: legIk, enabled: true }]));
  assert.deepEqual(motion.bones.map((b) => b.name), ["センター", "あいうえおかき", "A"]);
  const r = new ModelRuntime(model), player = new MotionPlayer(motion, model);
  assert.equal(player.durationSeconds, 2);
  assert.deepEqual(player.matched, { bones: 2, morphs: 0 });
  const x = (seconds: number) => { player.apply(r, seconds); return r.poseTranslations[0]; };
  assert.equal(x(0.5), 5);
  assert.equal(r.ikEnabled[3], 0);
  assert.equal(r.poseTranslations[12], 5);
  assert.equal(x(1), 10);
  assert.equal(r.ikEnabled[3], 1);
  assert.ok(x(1.5) > 8.7, "ゆっくり始まる曲線");
  assert.equal(x(99), 0);
  assert.equal(x(0.25), 2.5);
  assert.equal(x(-1), 0);
});

test("VMD: 途中で切れたファイルは読める所まで読み、別の形式は断る", () => {
  const bytes = makeVmd([{ name: center, keys: [{ frame: 0, x: 1 }, { frame: 5, x: 2 }] }]);
  for (let size = 54; size < bytes.length; size++) readVmd(bytes.subarray(0, size));
  assert.equal(readVmd(bytes.subarray(0, 54 + 111)).bones[0].frames.length, 1);
  assert.throws(() => readVmd(new Uint8Array(100)), /VMD/);
});

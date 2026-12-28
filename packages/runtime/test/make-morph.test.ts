import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { applyCommands, boneMap, readPmx, validateModel } from "@pmxforge/core";
import type { PmxModel } from "@pmxforge/core";
import { applyPose, makeMorph, makeMorphCommands, ModelRuntime, restPose, setIk, standardPose, withBones } from "../src/index.ts";
import type { MorphSource, Pose } from "../src/index.ts";

const base = readPmx(await readFile(new URL("../../../samples/stickman/stickman.pmx", import.meta.url))), bones = boneMap(base), n = base.morphs.length;
const turned = Math.sin(0.4), offset = { diffuse: [1, 0.5, 0.5, 1], specular: [1, 1, 1], specularPower: 1, ambient: [1, 1, 1], edgeColor: [1, 1, 1, 1], edgeSize: 2, textureTint: [1, 1, 1, 1], sphereTint: [1, 1, 1, 1], toonTint: [1, 1, 1, 1] };
/** 重なる頂点モーフ2つ、ボーンモーフ、材質モーフ2つ、グループを足したモデル */
const model = applyCommands(base, [{ op: "insert", target: "morphs", items: [
  { name: "縦", type: 1, offsets: { indices: [5, 6], values: [0, 1, 0, 0, 2, 0] } }, { name: "横", type: 1, offsets: { indices: [6, 7], values: [1, 0, 0, 3, 0, 0] } },
  { name: "うで", type: 2, offsets: [{ bone: bones.get("左腕")!, translation: [0, 0, 0], rotation: [0, 0, turned, Math.cos(0.4)] }] },
  { name: "赤", type: 8, offsets: [{ material: 0, operation: 0, ...offset }] }, { name: "全部赤", type: 8, offsets: [{ material: -1, operation: 0, ...offset }, { material: 0, operation: 1, ...offset }] },
  { name: "まとめ", type: 0, offsets: [{ morph: n, weight: 0.5 }, { morph: n + 1, weight: 1 }] },
] }]);
function look(m: PmxModel, pose: Pose, morphs: MorphSource["morphs"]) {
  const runtime = new ModelRuntime(m);
  applyPose(runtime, pose);
  for (const [i, w] of morphs) runtime.morphWeights[i] = w;
  runtime.evaluate(0);
  return [runtime.morphedPositions, runtime.skinMatrices, runtime.materials.flatMap((x) => Object.values(x).flat() as number[])];
}
/** 作ったモーフを1にした見た目が、元の見た目と同じか */
function check(source: MorphSource, types: readonly number[]) {
  const made = makeMorph(model, source, { name: "新", panel: 4 }), next = applyCommands(model, makeMorphCommands(model, made));
  assert.deepEqual(next.morphs.slice(model.morphs.length).map((m) => m.type), types);
  assert.equal(next.displayFrames[1].items.at(-1)!.index, next.morphs.length - 1);
  assert.deepEqual(validateModel(next).filter((x) => x.message.includes("新")), []);
  const a = look(model, source.pose, source.morphs), b = look(next, restPose, [[next.morphs.length - 1, 1]]);
  a.forEach((list, k) => list.forEach((v, i) => { if (Math.abs(v - b[k][i]) > 2e-3) assert.fail(`${k} ${i}: ${v} ${b[k][i]}`); }));
  return made;
}

test("モーフを作る: 混ぜた表情は、同じ種類なら1つに、違う種類ならグループにまとまる", () => {
  check({ pose: restPose, morphs: [[n, 0.5], [n + 1, 0.25]] }, [1]);
  check({ pose: restPose, morphs: [[n + 5, 0.5], [n, 0.3]] }, [1]);
  check({ pose: restPose, morphs: [[n + 3, 0.5], [n + 4, 0.7]] }, [8]);
  check({ pose: restPose, morphs: [[n + 5, 0.5], [n + 2, 0.5], [n + 3, 1]] }, [0]);
  assert.throws(() => makeMorph(model, { pose: restPose, morphs: [] }, { name: "新", panel: 4 }), /付けてから/);
  assert.throws(() => makeMorph(model, { pose: restPose, morphs: [[n, 1]] }, { name: "縦", panel: 4 }), /もうあります/);
});

test("モーフを作る: ポーズはボーンモーフになり、切ったIKと、重ねた表情も同じ形になる", () => {
  const squat = standardPose(model, "crouch")!;
  check({ pose: squat, morphs: [[n + 2, 0.5]] }, [2]);
  const iks = model.bones.flatMap((b, i) => (b.ik ? [i] : []));
  check({ pose: setIk(new ModelRuntime(model), squat, iks, false), morphs: [] }, [2]);
  const made = check({ pose: squat, morphs: [[n, 1], [n + 2, 1]] }, [2, 0]);
  assert.equal(made.morphs[0].panel, 0);
});

test("モーフを作る: 大きさは頂点モーフにだけ入る", () => {
  const pose = withBones(restPose, [[bones.get("頭")!, { scale: [1.2, 1.2, 1.2] }]]);
  assert.throws(() => makeMorph(model, { pose, morphs: [] }, { name: "新", panel: 4 }), /頂点モーフ/);
  const { morphs: [morph], lost } = makeMorph(model, { pose, morphs: [[n + 3, 1]], asVertex: true }, { name: "新", panel: 4 });
  assert.ok(morph.type === 1 && morph.offsets.indices.length > 100 && lost.length === 1);
});

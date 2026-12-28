import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { boneMap, builtinPlugin, cloneModel, readPmx, runTool, validateModel } from "../src/index.ts";
import { knownBones } from "../src/builtin/skeleton.ts";

test("棒人間ちゃんは、標準と準標準のボーンを、正しいつながりですべて持つ", async () => {
  const model = readPmx(new Uint8Array(readFileSync(new URL("../../../samples/stickman/stickman.pmx", import.meta.url))));
  const bones = boneMap(model);
  assert.deepEqual([...knownBones.keys()].filter((name) => !bones.has(name)), []);
  assert.deepEqual(validateModel(model), []);
  const { notes } = await runTool(builtinPlugin.tools.find((t) => t.id === "check-bones")!, cloneModel(model), [], {});
  assert.deepEqual(notes.map((n) => n.text), ["標準ボーンに、直すところはありません"]);
});

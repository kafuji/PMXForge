/** 標準で入っている道具。利用者のプラグインと同じ形で書き、同じ所を通して動かす。 */
import { pluginApi } from "../plugin.ts";
import type { Plugin } from "../plugin.ts";
import { addBones } from "./add-bones.ts";
import { checkBones } from "./check-bones.ts";
import { copyTools } from "./copy.ts";
import { tidyFrames } from "./frames.ts";
import { mendWeights } from "./mend-weights.ts";
import { splitMorphs } from "./morphs.ts";
import { addSway } from "./sway.ts";

export { jointsBetween, physicsForBones, tailOf } from "./sway.ts";
export const builtinPlugin: Plugin = { api: pluginApi, id: "standard", name: "標準の道具", tools: [checkBones, addBones, addSway, splitMorphs, mendWeights, tidyFrames, ...copyTools] };

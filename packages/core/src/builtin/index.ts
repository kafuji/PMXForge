/** 標準で入っている道具。利用者のプラグインと同じ形で書き、同じ所を通して動かす。 */
import { pluginApi } from "../plugin.ts";
import type { Plugin } from "../plugin.ts";
import { addBones } from "./add-bones.ts";
import { checkBones } from "./check-bones.ts";
import { copyTools } from "./copy.ts";
import { copySway } from "./copy-sway.ts";
import { tidyFrames } from "./frames.ts";
import { mendWeights } from "./mend-weights.ts";
import { splitMorphs } from "./morphs.ts";
import { partTools } from "./parts.ts";
import { addSway } from "./sway.ts";
import { swapHead } from "./swap-head.ts";
import { takeParts } from "./take-parts.ts";

export { jointsBetween, physicsForBones, tailOf } from "./sway.ts";
export const builtinPlugin: Plugin = { api: pluginApi, id: "standard", name: "標準の道具", tools: [checkBones, addBones, addSway, splitMorphs, mendWeights, tidyFrames, ...partTools, swapHead, takeParts, ...copyTools, copySway] };

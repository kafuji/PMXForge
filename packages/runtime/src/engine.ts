import type AmmoNamespace from "ammojs-typed/wasm";
import type { PmxModel } from "@pmxforge/core";
import { PhysicsWorld } from "./physics.ts";
import type { PhysicsSettings } from "./physics-settings.ts";

export type Ammo = typeof AmmoNamespace;

const WASM_NAME = "ammo.wasm.wasm";

export class PhysicsEngine {
  /** Bullet を直接触りたいときのためのもの */
  readonly ammo: Ammo;
  constructor(ammo: Ammo) { this.ammo = ammo; }
  createWorld(model: PmxModel, settings?: Partial<PhysicsSettings>): PhysicsWorld {
    return new PhysicsWorld(this.ammo, model, settings);
  }
}

export interface PhysicsEngineOptions {
  /** ammojs-typed/ammo.wasm.wasm の中身 */
  wasmBinary?: ArrayBuffer | Uint8Array;
  /** wasm の URL（Node ではファイルパスも可）を返す */
  locateFile?: (name: string) => string;
}

/** 何も渡さなければ Node では node_modules から読む。ブラウザではどちらかを必ず渡す。 */
export async function loadPhysicsEngine(options: PhysicsEngineOptions = {}): Promise<PhysicsEngine> {
  // 大きいので、物理を使うときに読む
  const [{ default: init }, wasmBinary] = await Promise.all([import("../vendor/ammo.js"), options.wasmBinary ?? readWasm(options.locateFile)]);
  return new PhysicsEngine(await init({ wasmBinary }));
}

async function readWasm(locateFile?: (name: string) => string): Promise<ArrayBuffer | Uint8Array> {
  const node = typeof process === "object" && typeof process.getBuiltinModule === "function";
  if (!locateFile && !node) throw new Error("物理エンジンの場所が指定されていません（wasmBinary か locateFile が必要です）");
  const location = locateFile ? locateFile(WASM_NAME) : import.meta.resolve(`ammojs-typed/${WASM_NAME}`);
  if (node && !/^(https?|data|blob):/.test(location)) {
    const { readFile } = process.getBuiltinModule("node:fs/promises");
    return readFile(location.startsWith("file:") ? new URL(location) : location);
  }
  const response = await fetch(location);
  if (!response.ok) throw new Error(`物理エンジンを読み込めません (${response.status}): ${location}`);
  return response.arrayBuffer();
}

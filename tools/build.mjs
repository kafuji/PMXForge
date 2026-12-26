/**
 * dist を作る。
 *   dist/app, dist/skills, dist/pmxforge.mjs … ブラウザで使う版とコマンド（Node.js が必要）
 *   dist/desktop            … デスクトップアプリの中身
 */
import { cpSync, copyFileSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { build as buildApp } from "vite";
import { zip } from "./zip.mjs";

const at = (p) => fileURLToPath(new URL(`../${p}`, import.meta.url));
const { name, productName, version, description, author } = JSON.parse(readFileSync(at("package.json"), "utf8"));
const node = {
  bundle: true, platform: "node", format: "esm", target: "node20", external: ["electron"], logLevel: "warning",
  banner: { js: "import{createRequire}from'node:module';const require=createRequire(import.meta.url);" },
};
for (const old of ["dist/desktop", "dist/skills"]) rmSync(at(old), { recursive: true, force: true });
await Promise.all([
  buildApp({ root: at("packages/app"), logLevel: "warn" }),
  build({ ...node, entryPoints: [at("packages/server/src/main.ts")], outfile: at(`dist/${name}.mjs`) }),
  build({ ...node, entryPoints: [at("packages/desktop/src/main.ts")], outfile: at("dist/desktop/main.mjs") }),
  build({ ...node, format: "cjs", banner: {}, entryPoints: [at("packages/desktop/src/preload.ts")], outfile: at("dist/desktop/preload.cjs") }),
]);
copyFileSync(at("node_modules/ammojs-typed/ammo/ammo.wasm.wasm"), at("dist/ammo.wasm.wasm"));
const addon = at("blender/pmxforge_bridge");
writeFileSync(at("dist/app/pmxforge_bridge.zip"), zip(readdirSync(addon).filter((x) => !x.startsWith("__pycache__")).sort().map((x) => [x, readFileSync(`${addon}/${x}`)])));
cpSync(at("skills"), at("dist/skills"), { recursive: true });
for (const file of ["app", "skills", `${name}.mjs`, "ammo.wasm.wasm"]) cpSync(at(`dist/${file}`), at(`dist/desktop/${file}`), { recursive: true });
writeFileSync(at("dist/desktop/package.json"), JSON.stringify({ name, productName, version, description, author, type: "module", main: "main.mjs" }));
await import("./licenses.mjs");

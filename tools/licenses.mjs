/**
 * 配布物に入る第三者のソフトウェアの一覧とライセンス文（THIRD_PARTY_NOTICES.txt）を、dist に書く。tools/build.mjs が最後に呼ぶ。
 * 一覧は、実際に束ねられるファイルと、dist/desktop に置かれた node_modules から作る。文がないか、認めていないライセンスなら、ビルドを止める。
 */
import { copyFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const at = (p) => fileURLToPath(new URL(`../${p}`, import.meta.url));
const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));
const allowed = new Set(["MIT", "ISC", "BSD-2-Clause", "BSD-3-Clause", "0BSD", "Apache-2.0", "Zlib", "BlueOak-1.0.0", "Python-2.0"]);
/** npm の一覧には出ない、ammojs-typed の wasm の中身。文は tools/licenses にある */
const insideAmmo = [
  { name: "ammo.js", license: "Zlib", url: "https://github.com/kripken/ammo.js" },
  { name: "Bullet Physics", license: "Zlib", url: "https://github.com/bulletphysics/bullet3" },
  { name: "Emscripten", license: "MIT", url: "https://github.com/emscripten-core/emscripten" },
  { name: "musl libc", license: "MIT", url: "https://musl.libc.org" },
];

// ---- 入っているパッケージを調べる ----

const vite = { name: "vite", setup: (b) => b.onResolve({ filter: /\?url$/ }, ({ path, ...from }) => b.resolve(path.slice(0, -4), { kind: from.kind, resolveDir: from.resolveDir })) };
async function bundled(platform, entryPoints) {
  const { metafile } = await build({
    absWorkingDir: at(""), entryPoints, outdir: at("dist"), write: false, metafile: true, bundle: true, platform, format: "esm", external: ["electron"], loader: { ".wasm": "file" }, plugins: [vite],
  });
  return Object.keys(metafile.inputs);
}
const files = [
  ...await bundled("browser", ["packages/app/src/main.tsx"]),
  ...await bundled("node", ["packages/server/src/main.ts", "packages/desktop/src/main.ts", "packages/desktop/src/preload.ts"]),
  ...readdirSync(at("dist/desktop"), { recursive: true }).map((p) => `dist/desktop/${p.replaceAll("\\", "/")}`),
];
const folders = new Set(files.flatMap((p) => /^.*node_modules\/(?:@[^/]+\/)?[^/.][^/]*(?=\/)/.exec(p) ?? []));

// ---- ライセンス文を集める ----

const problems = [];
const saved = (name) => { const path = at(`tools/licenses/${name.replace("/", "__")}.txt`); return existsSync(path) ? readFileSync(path, "utf8") : ""; };
const isAllowed = (license) => license.replace(/[()]/g, "").split(" OR ").some((one) => one.split(" AND ").every((id) => allowed.has(id)));
function describe(folder) {
  const { name, version, license = "" } = readJson(at(`${folder}/package.json`));
  const texts = readdirSync(at(folder)).filter((f) => /^(licen[cs]e|copying|notice)/i.test(f)).map((f) => readFileSync(join(at(folder), f), "utf8"));
  return { name, version, license, url: `https://www.npmjs.com/package/${name}`, text: texts.join("\n\n") || saved(name) };
}
const found = new Map([...folders].map(describe).map((p) => [`${p.name} ${p.version}`, p]));
const list = [...found.values()].flatMap((p) => (p.name === "ammojs-typed" ? [p, ...insideAmmo.map((x) => ({ ...x, text: saved(x.name) }))] : [p]));
for (const { name, license, text } of list) {
  if (!isAllowed(license)) problems.push(`${name}: 認めていないライセンスです（${license || "記載なし"}）`);
  if (!text.trim()) problems.push(`${name}: ライセンス文がありません。tools/licenses に置いてください`);
}
if (problems.length > 0) throw new Error(`第三者のライセンスを確かめてください\n${problems.join("\n")}`);

// ---- 書く ----

list.sort((a, b) => a.name.localeCompare(b.name, "en"));
const { productName, license } = readJson(at("package.json")), electron = describe("node_modules/electron");
const title = ({ name, version }) => (version ? `${name} ${version}` : name);
const byText = Map.groupBy([...list, electron], (p) => p.text.replaceAll("\r\n", "\n").trim());
const line = "=".repeat(78);
const notices = `${productName} に含まれる第三者のソフトウェア

${productName} 本体は ${license} ライセンスです。次のソフトウェアを含みます。それぞれのライセンス文は、この下にあります。

${list.map((p, i) => `${i + 1}. ${title(p)} (${p.license}) ${p.url}`).join("\n")}

Windows 用のアプリには、次のものも入っています。

${list.length + 1}. ${title(electron)} (MIT) ${electron.url}
   Electron に含まれる Chromium、Node.js、FFmpeg などのライセンス文は、アプリのフォルダーの LICENSES.chromium.html にあります。

ammo.js は、ES モジュールに直し、読み込みの処理を外したものを使っています。

${[...byText].map(([text, users]) => `${line}\n${users.map(title).join("\n")}\n${line}\n\n${text}\n`).join("\n")}`;
for (const dir of ["dist/app", "dist/desktop", "dist/desktop/app"]) {
  writeFileSync(at(`${dir}/THIRD_PARTY_NOTICES.txt`), notices);
  copyFileSync(at("LICENSE"), at(`${dir}/LICENSE.txt`));
}

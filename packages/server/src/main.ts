import { constants, readFileSync } from "node:fs";
import { access, copyFile, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  CommandError, EffectsError, MetaError, applyCommands, borrowImages, builtinPlugin, cloneModel, collectionLabels, convertModel, collections, cliName as name, countOf, describeSchema, diffModels, inspectMesh, blankEffects, blankMeta, effectsPath, effectsToRaw, markMaterials, metaPath, fillParams, pluginInfo, pairTables, queryItems, rawToEffects, readEffects, readMeta, readPmx, replaceWith, runTool, select, severities, severityLabels, summarizeDiff, validateModel, writeEffects, writeMeta, writePmx,
} from "@pmxforge/core";
import type { Collection, Command, Issue, MeshSelector, Param, PmxModel, QueryTarget, Selector, ToolNote } from "@pmxforge/core";
import { UserError, toUserError } from "./errors.ts";
import { checkReadable, resolveTexture, saveFile, writeTexture } from "./files.ts";
import { openEditor, serve } from "./launch.ts";
import { runMcp } from "./mcp.ts";
import { formatReport, shakeNames, testPhysics } from "./physics.ts";
import { editorUrl } from "./server.ts";
import { callSession, findRunning, requestJson } from "./session.ts";

const help = `${name} - PMXモデルエディタ

画面を使う:
  ${name} open [model.pmx] [--port N] [--no-browser]   編集画面を開く（起動済みならその画面で開く）
  ${name} status                                       エディタの状態
  ${name} stop [--force]                               裏で動いているサーバーを止める
  ${name} mcp                                          AIエージェント用のMCPサーバー（標準入出力）

ファイルを直接扱う（画面は不要）:
  ${name} inspect <file>                               概要
  ${name} list <file> <target> [--match 正規表現] [--where JSON] [--fields a,b] [--offset n] [--limit n]
  ${name} schema [target]                              編集できる項目とコマンドの書き方
  ${name} validate <file>                              問題点を調べる
  ${name} diff <a> <b>                                 2つのモデルの違い
  ${name} apply <file> --commands <commands.json または -> (-o <out> | --dry-run) [--force]
                                                   編集コマンドを適用する。-o に同じファイルを指定すると .bak を残して上書き
  ${name} tools                                        標準の道具（準標準ボーンの追加など）と、設定の項目
  ${name} tool <道具> <file> [--match 正規表現 | --where JSON] [--params JSON] [--reference お手本.pmx] (-o <out> | --dry-run) [--force]
                                                   道具を使う。対象は --match か --where で選ぶ
  ${name} convert <file.vrm|.xps|.mesh|.mesh.ascii> -o <out.pmx> [--force]
                                                   VRMやXPSをPMXにする。テクスチャは出力先の隣に置く
  ${name} mesh <file> [--where JSON]                    頂点・面・法線・UVの問題を調べる（直すのは apply の editMesh。書き方は schema mesh）
  ${name} physics <file> [--seconds n] [--motion a.vmd] [--shake ${shakeNames.join("|")}] [--preset mmd|revivr]
                                                   物理の揺れを数値で確かめる。既定は MMD に近い動き

target: ${collections.join(", ")}, info, summary
共通: --json で結果をJSONで出力

終了コード: 0 成功 / 1 失敗（validate はエラーあり） / 2 使い方の誤り`;

class UsageError extends Error {}
const usage = (message: string): never => { throw new UsageError(message); };
const print = (text: string) => { process.stdout.write(`${text}\n`); };

/** モデルの隣に置く、PMXに入らない情報のファイル */
const besides = [
  { name: "メタ情報", path: metaPath, load: readMeta, write: writeMeta, blank: blankMeta, text: (bytes: Buffer) => bytes.toString("utf8"), bytes: (text: string) => Buffer.from(text), holds: "材質タイプと発光など" },
  { name: "MMDエフェクトの割り当て", path: effectsPath, load: readEffects, write: writeEffects, blank: blankEffects, text: effectsToRaw, bytes: rawToEffects, holds: "エフェクトの割り当て" },
] as const;
/** モデルの隣のファイルの中身。なければ null */
const besideText = (kind: (typeof besides)[number], path: string): Promise<string | null> =>
  readFile(kind.path(path)).then(kind.text, (e) => { if (e.code === "ENOENT") return null; throw toUserError(e, kind.path(path)); });
const isBesideError = (e: unknown): e is Error => e instanceof MetaError || e instanceof EffectsError;

/** strict でなければ、隣の読めないファイルは知らせるだけにして、PMXだけを読む */
async function loadModel(path: string, strict = false): Promise<PmxModel> {
  const bytes = await readFile(path).catch((e) => { throw toUserError(e, path); });
  let model = markMaterials(readPmx(bytes));
  for (const kind of besides) {
    const text = await besideText(kind, path);
    if (text === null) continue;
    try { model = kind.load(model, text); } catch (e) {
      if (!isBesideError(e)) throw e;
      const message = `${kind.path(path)}: ${e.message}`;
      if (strict) throw new UserError(1, "beside", message);
      process.stderr.write(`注意: ${kind.name}を読めないため、${kind.holds}は出ません。${message}\n`);
    }
  }
  return model;
}

function int(value: string | undefined, name: string): number | undefined {
  if (value === undefined) return undefined;
  if (!/^\d+$/.test(value)) usage(`--${name} には0以上の整数を指定してください`);
  return Number(value);
}

function parseJson(text: string, what: string): unknown {
  try { return JSON.parse(text.replace(/^\uFEFF/, "")); } catch (e) { throw new UserError(1, "json", `${what}のJSONが不正です: ${(e as Error).message}`); }
}

const cell = (v: unknown) => (typeof v === "string" ? v.replace(/\s+/g, " ") : JSON.stringify(v));
const place = (x: Issue) => (x.target === "geometry" ? "形状" : `${collectionLabels[x.target]} ${x.index}`);
const issueLine = (x: Issue) => `${severityLabels[x.severity]}\t${place(x)}\t${x.message}`;

const exists = (path: string) => (e: unknown): never => {
  throw e instanceof UserError && e.code === "conflict" ? new UserError(1, "exists", `${path} はすでにあります。上書きするなら --force を付けてください`) : e;
};

/** 設定の項目に書ける値と、初めの値 */
function describeParam(p: Param): string {
  switch (p.kind) {
    case "choice": case "choices": return `${p.options.map((o) => `"${o.value}"（${o.label}）`).join(" ")}${p.kind === "choices" ? " の配列" : ""}。初めは ${JSON.stringify(p.default)}`;
    case "item": return `${p.from ? "お手本の" : ""}${collectionLabels[p.target]}の番号。-1 はなし`;
    case "items": return `${p.from ? "お手本の" : ""}${collectionLabels[p.target]}の番号の配列。初めは []`;
    case "pairs": return `[{"index": ${collectionLabels[p.target]}の番号, "from": お手本の番号（写さないなら -1）}]。${p.by === "sway" ? "まとまりの中の、どの剛体の番号でもよい。" : ""}書かなかったものは、名前などから決める`;
    default: return `初めは ${JSON.stringify(p.default)}`;
  }
}

async function run(argv: string[]): Promise<number> {
  const { values: opt, positionals } = parseArgs({
    args: argv, allowPositionals: true, allowNegative: true,
    options: {
      help: { type: "boolean", short: "h" }, json: { type: "boolean" }, port: { type: "string" }, browser: { type: "boolean" },
      match: { type: "string" }, where: { type: "string" }, fields: { type: "string" }, limit: { type: "string" }, offset: { type: "string" },
      commands: { type: "string" }, out: { type: "string", short: "o" }, "dry-run": { type: "boolean" }, force: { type: "boolean" }, panel: { type: "boolean" },
      seconds: { type: "string" }, motion: { type: "string" }, shake: { type: "string" }, preset: { type: "string" }, params: { type: "string" }, reference: { type: "string" },
    },
  });
  const [command, ...args] = positionals;
  if (opt.help || command === undefined || command === "help") { print(help); return command === undefined && !opt.help ? 2 : 0; }
  const need = (n: number, names: string) => {
    if (args.length < n) usage(`${names} を指定してください`);
    return args;
  };
  const show = (value: unknown, text: () => string) => print(opt.json ? JSON.stringify(value) : text());
  const port = int(opt.port, "port");
  if (port !== undefined && port > 65535) usage("--port は 0〜65535 です");

  /** モデルを読み、make で変え、違いを見せてから -o へ書く */
  const change = async (file: string, make: (before: PmxModel) => Promise<{ after: PmxModel; notes: readonly ToolNote[]; images?: ReadonlyMap<string, Uint8Array> }>): Promise<number> => {
    if (opt.out === undefined && !opt["dry-run"]) usage("-o で出力先を指定するか、--dry-run を付けてください");
    const source = resolve(file), out = opt.out === undefined ? null : resolve(opt.out);
    const before = await loadModel(source, true), { after, notes, images = new Map<string, Uint8Array>() } = await make(before);
    const diff = summarizeDiff(diffModels(before, after), 200);
    const known = new Set(validateModel(before).map((x) => `${x.target}${x.message}`));
    const newIssues = validateModel(after).filter((x) => !known.has(`${x.target}${x.message}`));
    let saved = null;
    const savedBesides: { name: string; path: string }[] = [];
    if (out && !opt["dry-run"]) {
      const overwrite = out === source || opt.force === true;
      const options = overwrite ? {} : { expectedMtime: 0 };
      // 書くものと書けることを先に確かめ、PMXだけが書き換わるのを防ぐ。前から隣にあるファイルは、残すとこのモデルに当たってしまう
      const plans = [];
      for (const kind of besides) {
        const there = await besideText(kind, out), path = kind.path(out);
        if (!overwrite && there !== null) throw new UserError(1, "exists", `${path} はすでにあります。上書きするなら --force を付けてください`);
        let text: string | null;
        try { text = kind.write(await besideText(kind, source), before, after) ?? (there === null ? null : kind.blank); } catch (e) { throw isBesideError(e) ? new UserError(1, "beside", `${path}: ${e.message}`) : e; }
        if (text !== null && text !== there) plans.push({ name: kind.name, path, bytes: kind.bytes(text) });
      }
      saved = await saveFile(out, writePmx(after), options).catch(exists(out));
      for (const { name, path, bytes } of plans) savedBesides.push({ name, path: (await saveFile(path, bytes, options).catch(exists(path))).path });
      for (const [path, bytes] of images) await writeTexture(out, path, bytes);
    }
    show({ ...(notes.length > 0 ? { notes } : {}), diff, newIssues, saved, ...(savedBesides.length > 0 ? { savedBesides } : {}) }, () => [
      ...notes.map((n) => `${n.level === "warning" ? "注意: " : ""}${n.text}`),
      ...(diff.length === 0 ? ["変更はありません"] : diff),
      ...newIssues.map((x) => `新しい問題: ${issueLine(x)}`),
      ...(saved ? [`保存しました: ${saved.path}${saved.backup ? `（元のファイル: ${saved.backup}）` : ""}`] : ["保存していません（--dry-run）"]),
      ...(saved && images.size > 0 ? [`お手本のテクスチャ${images.size}個をコピーしました`] : []),
      ...savedBesides.map((x) => `${x.name}を保存しました: ${x.path}`),
      ...(saved && dirname(saved.path) !== dirname(source) ? ["注意: 別のフォルダーに保存したため、テクスチャも同じ配置でコピーしてください"] : []),
    ].join("\n"));
    return 0;
  };

  switch (command) {
    case "open": {
      const file = args[0] === undefined ? undefined : await checkReadable(resolve(args[0]));
      if (file) await access(file).catch((e) => { throw toUserError(e, file); });
      const r = await openEditor(file, { port, browser: opt.browser });
      show({ url: r.url, how: r.how }, () => (r.how === "reused" ? `開いている画面${file ? "で開きました" : "があります"}: ${file ?? r.url}`
        : r.how === "launched" ? `編集画面を開きました。開かない場合は、次のURLをブラウザで開いてください: ${r.url}` : `次のURLをブラウザで開いてください: ${r.url}`));
      return 0;
    }
    case "serve": {
      let stop = () => {};
      const stopped = new Promise<void>((ok) => { stop = ok; });
      const server = await serve(port, () => stop());
      if (!server) { print("すでに起動しています"); return 0; }
      process.once("SIGINT", () => stop());
      process.once("SIGTERM", () => stop());
      print(`起動しました: ${editorUrl(server.port, server.token)}`);
      await stopped;
      await server.close();
      return 0;
    }
    case "status": {
      const running = await findRunning();
      if (!running) { show({ running: false }, () => "起動していません"); return 1; }
      const state = running.status.editorConnected ? await callSession(running.session, "getState", {}) : null;
      show({ running: true, port: running.session.port, pid: running.session.pid, state }, () =>
        `起動中（ポート ${running.session.port}）\n${state ? `${state.path ?? "モデルなし"}${state.dirty ? "（未保存の変更あり）" : ""}` : "画面は開かれていません"}`);
      return 0;
    }
    case "stop": {
      const running = await findRunning();
      if (!running) { print("起動していません"); return 0; }
      if (running.status.editorConnected && !opt.force) {
        const state = await callSession(running.session, "getState", {}).catch(() => null);
        if (!state || state.dirty) throw new UserError(1, "dirty", "未保存の変更があるか、確認できません。画面で保存するか、--force を付けてください");
      }
      await requestJson(running.session, "POST", "/api/stop", {}, { timeoutMs: 5000 });
      print("停止しました");
      return 0;
    }
    case "mcp": await runMcp({ panel: opt.panel }); return 0;
    case "inspect": {
      const [file] = need(1, "ファイル");
      const model = await loadModel(file);
      const issues = validateModel(model);
      const [infos, warnings, errors] = severities.map((s) => countOf(issues, s));
      const { index: _, ...summary } = queryItems(model, { target: "summary" }).items[0];
      show({ ...summary, errors, warnings, infos }, () => [
        `${model.info.name}（PMX ${model.header.version}）`,
        `頂点 ${model.vertices.count}、面 ${Math.floor(model.indices.length / 3)}`,
        ...collections.map((c) => `${collectionLabels[c]} ${model[c].length}`),
        `問題: エラー ${errors}、警告 ${warnings}、お知らせ ${infos}`,
      ].join("\n"));
      return 0;
    }
    case "list": {
      const [file, target] = need(2, "ファイルと対象");
      const given = opt.where === undefined ? undefined : parseJson(opt.where, "--where") as Selector;
      const where = opt.match === undefined ? given : { ...given, match: opt.match };
      const r = queryItems(await loadModel(file), {
        target: target as QueryTarget, where, limit: int(opt.limit, "limit"), offset: int(opt.offset, "offset"),
        fields: opt.fields?.split(",").map((x) => x.trim()).filter((x) => x !== ""),
      });
      show(r, () => [
        ...r.items.map(({ index, ...rest }) => `${index}\t${Object.entries(rest).map(([k, v]) => `${k}=${cell(v)}`).join("\t")}`),
        ...(r.offset + r.items.length < r.matched ? [`（${r.matched}件中 ${r.items.length}件。続きは --offset ${r.offset + r.items.length}）`] : []),
      ].join("\n"));
      return 0;
    }
    case "schema": print(describeSchema(args[0] as Collection | undefined)); return 0;
    case "validate": {
      const [file] = need(1, "ファイル");
      const issues = validateModel(await loadModel(file));
      show(issues, () => (issues.length === 0 ? "問題はありません" : issues.map(issueLine).join("\n")));
      return issues.some((x) => x.severity === "error") ? 1 : 0;
    }
    case "mesh": {
      const [file] = need(1, "ファイル");
      const r = inspectMesh(await loadModel(file), opt.where === undefined ? {} : { where: parseJson(opt.where, "--where ") as MeshSelector });
      show(r, () => [
        `頂点 ${r.vertices}、面 ${r.faces}、つながりのかたまり ${r.islands}`,
        ...r.problems.flatMap((p) => [`${severityLabels[p.level]}\t${p.label}: ${p.count}${p.unit === "faces" ? "面" : "頂点"}（${p.kind}）`, ...p.places.map((x) => `  ${x.materials.join("、")} (${x.center.join(", ")}) ${x.numbers}`), ...(p.morePlaces ? [`  ほか${p.morePlaces}か所`] : [])]),
      ].join("\n"));
      return 0;
    }
    case "diff": {
      const [a, b] = need(2, "2つのファイル");
      const lines = summarizeDiff(diffModels(await loadModel(a), await loadModel(b)), int(opt.limit, "limit") ?? 200);
      show(lines, () => (lines.length === 0 ? "違いはありません" : lines.join("\n")));
      return 0;
    }
    case "apply": {
      const [file] = need(1, "ファイル");
      if (opt.commands === undefined) usage("--commands を指定してください");
      const text = opt.commands === "-" ? readFileSync(0, "utf8")
        : await readFile(opt.commands!, "utf8").catch((e) => { throw toUserError(e, opt.commands); });
      return change(file, async (before) => {
        const json = parseJson(text, "コマンド") as { commands?: unknown };
        return { after: applyCommands(before, (Array.isArray(json) ? json : json?.commands) as Command[]), notes: [] };
      });
    }
    case "tools": {
      const { tools } = pluginInfo(builtinPlugin);
      show(tools, () => tools.map((t) => [
        `${t.id}\t${t.label}${t.target ? `（対象: ${collectionLabels[t.target]}${t.min === 0 ? "。なくてもよい" : ""}）` : ""}`, ...(t.help ? [`  ${t.help}`] : []),
        ...Object.entries(t.params ?? {}).map(([key, p]) => `  ${key}\t${p.label}: ${describeParam(p)}`),
      ].join("\n")).join("\n\n"));
      return 0;
    }
    case "tool": {
      const [id, file] = need(2, "道具とファイル"), tool = builtinPlugin.tools.find((t) => t.id === id.replace(/^standard\//, ""));
      // プラグインを閉じ込める囲いは、編集画面にしかない
      if (!tool) return usage(id.includes("/") ? "加えたプラグインは、編集画面かAIから使ってください。コマンドで使えるのは標準の道具だけです" : `道具「${id}」はありません（${builtinPlugin.tools.map((t) => t.id).join(", ")}）`);
      const params = opt.params === undefined ? {} : parseJson(opt.params, "--params ") as Record<string, unknown>;
      const where = opt.where === undefined ? null : parseJson(opt.where, "--where ") as Selector;
      const reference = opt.reference === undefined ? null : await loadModel(opt.reference);
      return change(file, async (before) => {
        const selection = tool.target && (where || opt.match !== undefined) ? select(before, tool.target, { ...where, ...(opt.match === undefined ? {} : { match: opt.match }) }) : [];
        // 推定した対応を直せるように、番号付きの表も出す
        const table = pairTables(tool, before, reference, selection, fillParams(tool, params)).flatMap(({ key, rows }) => rows.filter((r) => r.how !== "same").map((r): ToolNote => ({ level: "info", text: `${key}: ${r.index}「${r.name}」← ${r.from < 0 ? "なし" : `${r.from}「${r.fromName}」`}${r.how === "guess" ? "（推定）" : ""}` })));
        const read = (from: string) => (path: string) => resolveTexture(from, path).then((found) => readFile(found)).catch(() => null);
        const near = [file, ...(opt.out === undefined ? [] : [opt.out])].map((x) => read(resolve(x)));
        const borrowed = borrowImages(opt.reference === undefined ? async () => null : read(resolve(opt.reference)), async (path) => await near.at(-1)!(path) ?? await near[0](path));
        const { draft, materials, notes } = await runTool(tool, cloneModel(before), selection, params, reference, { place: borrowed.place, colors: async () => null, match: (await import("@pmxforge/runtime")).matchBody }), command = replaceWith(before, draft, materials);
        return { after: command ? applyCommands(before, [command]) : before, notes: [...notes, ...table], images: borrowed.files };
      });
    }
    case "convert": {
      const [file] = need(1, "ファイル");
      if (opt.out === undefined) return usage("-o で出力先を指定してください");
      const source = resolve(file), out = resolve(opt.out), from = dirname(source), to = dirname(out), refuse = opt.force !== true;
      const bytes = await readFile(source).catch((e) => { throw toUserError(e, source); });
      const { model, files, notes } = await convertModel(basename(source), bytes, await readdir(from), basename(from)), made = new Set(files.map((f) => f.path));
      const writes = files.map((f) => ({ path: join(to, ...f.path.split("\\")), write: (path: string, flag: string) => writeFile(path, f.bytes, { flag }) }));
      // XPSの画像は、元のファイルの隣にあるものを写す
      const near = from === to ? [] : model.textures.filter((t) => !made.has(t));
      const there = new Set(await readdir(from));
      for (const name of near) if (there.has(name)) writes.push({ path: join(to, name), write: (path, flag) => copyFile(join(from, name), path, flag === "wx" ? constants.COPYFILE_EXCL : 0) });
      if (refuse) for (const { path } of [{ path: out }, ...writes]) if (await access(path).then(() => true, () => false)) exists(path)(new UserError(1, "conflict", ""));
      await mkdir(to, { recursive: true });
      const saved = await saveFile(out, writePmx(model), refuse ? { expectedMtime: 0 } : {}).catch(exists(out));
      for (const { path, write } of writes) { await mkdir(dirname(path), { recursive: true }); await write(path, refuse ? "wx" : "w").catch((e) => { throw toUserError(e, path); }); }
      show({ saved, textures: writes.map((w) => w.path), notes }, () => [...notes.map((n) => `${n.level === "warning" ? "注意: " : ""}${n.text}`), `保存しました: ${saved.path}（テクスチャ ${writes.length}個）`].join("\n"));
      return 0;
    }
    case "physics": {
      const [file] = need(1, "ファイル");
      const seconds = opt.seconds === undefined ? undefined : Number(opt.seconds);
      if (seconds !== undefined && !(seconds >= 0.1 && seconds <= 600)) usage("--seconds は 0.1〜600 です");
      const { preset } = opt;
      if (preset !== undefined && preset !== "revivr" && preset !== "mmd") return usage("--preset は mmd か revivr です");
      const shake = shakeNames.find((name) => name === opt.shake);
      if (opt.shake !== undefined && !shake) return usage(`--shake は ${shakeNames.join("、")} のどれかです`);
      const report = await testPhysics(await loadModel(file), { seconds, motion: opt.motion, shake, preset });
      show(report, () => formatReport(report));
      return 0;
    }
    default: return usage(`不明なコマンドです: ${command}`);
  }
}

try {
  process.exitCode = await run(process.argv.slice(2));
} catch (e) {
  const wrongUsage = e instanceof UsageError || String((e as { code?: unknown }).code).startsWith("ERR_PARSE_ARGS");
  const known = wrongUsage || e instanceof UserError || e instanceof CommandError || (e as Error).name === "PmxFormatError";
  process.stderr.write(`${known ? (e as Error).message : (e as Error).stack ?? String(e)}\n${wrongUsage ? `使い方は ${name} --help\n` : ""}`);
  process.exitCode = wrongUsage ? 2 : 1;
}

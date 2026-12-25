/** 利用者が加えたプラグインのファイル。読み書きするだけで、動かすのは画面の囲い（app/src/sandbox.ts）の中だけ。 */
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { UserError, toUserError } from "./errors.ts";
import { inOrder, renameWithRetry } from "./files.ts";
import { home } from "./session.ts";

export const pluginFolder = (): string => join(home(), "plugins");
export const maxPlugin = 2 << 20;

export interface PluginFile { readonly file: string; readonly code: string; readonly error?: string }

/** フォルダーの外や、NTFSの代替ストリームを指す名前を除く */
function checkName(name: unknown): string {
  if (typeof name !== "string" || !/^[^\\/:*?"<>|\0-\x1f.][^\\/:*?"<>|\0-\x1f]{0,120}\.js$/i.test(name)) throw new UserError(400, "bad-path", "プラグインは、名前が .js で終わるファイルです");
  return join(pluginFolder(), name);
}

export async function listPlugins(): Promise<{ folder: string; plugins: PluginFile[] }> {
  const folder = pluginFolder(), names = await readdir(folder).catch((e) => { if (e.code === "ENOENT") return [] as string[]; throw toUserError(e, folder); });
  const plugins = await Promise.all(names.filter((name) => /^[^.].*\.js$/i.test(name)).sort().map(async (file): Promise<PluginFile> => {
    const path = join(folder, file);
    try {
      const { size } = await stat(path);
      if (size > maxPlugin) return { file, code: "", error: `ファイルが大きすぎます（${maxPlugin >> 20}MBまで）` };
      return { file, code: (await readFile(path, "utf8")).replace(/^\uFEFF/, "") };
    } catch (e) { return { file, code: "", error: toUserError(e, path).message }; }
  }));
  return { folder, plugins };
}

export async function addPlugin(name: unknown, code: unknown, overwrite: boolean): Promise<void> {
  const path = checkName(name);
  if (typeof code !== "string" || Buffer.byteLength(code) > maxPlugin) throw new UserError(400, "bad-request", `プラグインは${maxPlugin >> 20}MBまでです`);
  await mkdir(pluginFolder(), { recursive: true, mode: 0o700 });
  await inOrder(path, async () => {
    if (!overwrite && await stat(path).then(() => true, () => false)) throw new UserError(409, "conflict", `同じ名前のプラグインがすでにあります: ${String(name)}`);
    // 書いている途中で落ちても、前のものが残るようにする
    await writeFile(`${path}.tmp`, code, { mode: 0o600 });
    await renameWithRetry(`${path}.tmp`, path);
  }).catch((e) => { throw toUserError(e, path); });
}
export async function removePlugin(name: unknown): Promise<void> {
  const path = checkName(name);
  await rm(path).catch((e) => { throw toUserError(e, path); });
}

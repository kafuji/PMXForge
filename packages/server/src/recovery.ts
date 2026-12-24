/** 保存していない編集の控え。落ちた後に続きから始められるよう、最後の1つだけを取っておく。 */
import { mkdir, readFile, rm, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import type { Readable } from "node:stream";
import { metaPath } from "@pmxforge/core";
import { toUserError } from "./errors.ts";
import { checkWritable, inOrder, save } from "./files.ts";
import { home, writeHome } from "./session.ts";

export interface Recovery {
  /** 編集していた元のファイル */
  readonly path: string;
  readonly name: string;
  /** 控えた時刻（ms） */
  readonly savedAt: number;
}
const note = "recovery.json";
export const recoveryFile = (): string => join(home(), "recovery.pmx");
/** PMXに入らない編集（メタ情報）の控え。writeRecovery より先に書く */
export const recoveryMetaFile = (): string => metaPath(recoveryFile());

export async function readRecovery(): Promise<Recovery | null> {
  try {
    const { path, savedAt, size } = JSON.parse(await readFile(join(home(), note), "utf8")) as { path: string; savedAt: number; size: number };
    const s = await stat(recoveryFile());
    // 中身と説明は別のファイルなので、合わなければ、書いている途中で落ちたもの
    return s.mtimeMs === savedAt && s.size === size ? { path, name: basename(path), savedAt } : null;
  } catch { return null; }
}

export function writeRecovery(path: string | null, body: Readable): Promise<Recovery> {
  const original = checkWritable(path);
  return inOrder(note, async () => {
    await mkdir(home(), { recursive: true, mode: 0o700 });
    const { mtime: savedAt, size } = await save(recoveryFile(), body, { backup: false }).catch((e) => { throw toUserError(e, recoveryFile()); });
    await writeHome(note, { path: original, savedAt, size });
    return { path: original, name: basename(original), savedAt };
  });
}

/** 空なら、前の控えを消す */
export const writeRecoveryMeta = (text: string): Promise<void> => inOrder(note, async () => {
  if (text === "") { await rm(recoveryMetaFile(), { force: true }); return; }
  await mkdir(home(), { recursive: true, mode: 0o700 });
  await save(recoveryMetaFile(), Buffer.from(text), { backup: false }).catch((e) => { throw toUserError(e, recoveryMetaFile()); });
});

export const clearRecovery = (): Promise<void> => inOrder(note, async () => {
  for (const file of [join(home(), note), recoveryFile(), recoveryMetaFile()]) await rm(file, { force: true });
});

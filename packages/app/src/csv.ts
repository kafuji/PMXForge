/** PMX Editor と同じ CSV での、コピー・貼り付け・読み込み・書き出し。形式そのものは core/src/csv.ts だけが知っている。 */
import { collectionLabels, decodeCsv, getCollection, parseCsv, pickCsv, planCsv, writeCsv } from "@pmxforge/core";
import type { CsvContent, CsvFields, CsvTarget } from "@pmxforge/core";
import { keysOf } from "./commands.ts";
import { partsOf } from "./selection.ts";
import type { Selection } from "./selection.ts";
import { describeSelection, edit, getState, recentFiles, setSelection, toast, toastDone } from "./editor.ts";
import { showKey } from "./keys.ts";
import { desktop, readFile, writeFile } from "./server.ts";

const targets: readonly CsvTarget[] = ["materials", "bones", "rigidBodies", "joints", "morphs", "displayFrames"];

export async function copyItems(target: CsvTarget, indices: readonly number[], fields: CsvFields | null = null): Promise<void> {
  await navigator.clipboard.writeText(writeCsv(getState().model!, target, indices, fields));
  toast(`${collectionLabels[target]}${indices.length}個${fields ? "の、選んだ項目" : ""}をコピーしました`);
}

/** 選んだものを、種類を混ぜていれば、そのすべてをコピーする */
export async function copyParts(selection: Selection): Promise<void> {
  if (!selection.also) return copyItems(selection.target, selection.indices);
  await navigator.clipboard.writeText(partsOf(selection).map(([target, indices]) => writeCsv(getState().model!, target, indices)).join(""));
  toast(`${describeSelection(selection)}をコピーしました`);
}

function parse(text: string, what: string): CsvContent {
  const content = parseCsv(text);
  if (!content) throw new Error(text.trim() === "" ? "クリップボードに文字がありません" : `${what}は、PMX Editor 形式の CSV ではありません`);
  return content;
}
const clipboardContent = async (): Promise<CsvContent> =>
  parse(await navigator.clipboard.readText().catch(() => { throw new Error("クリップボードを読めませんでした"); }), "クリップボードの中身");

/** mode が merge なら、同じ名前のものへ上書きし、なければ加える。add なら、すべて新しく加える。 */
export async function paste(mode: "merge" | "add"): Promise<void> { take(await clipboardContent(), mode, "貼り付け", "貼り付けました"); }

/** コピーしたものの、決まった項目だけを、選んでいる要素すべてに入れる。 */
export async function pasteFields(target: CsvTarget, fields: readonly string[], label: string): Promise<void> {
  const picked = pickCsv(await clipboardContent(), target, fields);
  if (!picked) throw new Error(`先に、別の${collectionLabels[target]}で「${label}」の値をコピーしてください`);
  take(picked, "merge", `${label}の貼り付け`, `「${label}」を貼り付けました`);
}

function take(content: CsvContent, mode: "merge" | "add", label: string, done: string): void {
  const { model, tab, selection, mirror } = getState();
  if (!model) throw new Error("モデルを開いてください");
  const { commands, added, updated, matched, notes } = planCsv(model, content, mode, selection);
  const counts = targets.flatMap((t) => {
    const parts = [updated[t] && `${updated[t].length}個を更新`, added[t] && `${added[t].length}個を追加`].filter(Boolean);
    return parts.length > 0 ? [`${collectionLabels[t]} ${parts.join("、")}`] : [];
  });
  // 名前のある行は相手がはっきり書かれているので、反対側までは変えない
  if (commands.length > 0) edit(commands, counts.length === 1 ? `${label}: ${counts[0]}` : label, undefined, mirror && targets.every((t) => content.items[t].every((x) => x.name === null)));
  const pasted = (t: CsvTarget) => [...matched[t] ?? [], ...added[t] ?? []], to = targets.toSorted((a, b) => Number(b === tab) - Number(a === tab)).find((t) => pasted(t).length > 0);
  if (to) setSelection(to, pasted(to), { bones: pasted("bones"), rigidBodies: pasted("rigidBodies"), joints: pasted("joints") });
  if (counts.length > 0) { toastDone([...(counts.length === 1 ? [`${done}（${counts[0]}）`] : [done, ...counts]), ...notes].join("\n")); return; }
  const same = to && notes.length === 0 ? [`同じ名前の${collectionLabels[to]}に入れましたが、値は変わりませんでした`, `新しく加えるには「すべて新しく追加」${keysOf("edit.pasteNew").slice(0, 1).map((k) => `（${showKey(k)}）`).join("")}を使います`] : [];
  toast([...same, ...notes].join("\n") || "貼り付けられる行がありませんでした", notes.length > 0 ? "error" : "info");
}

// ---- ファイル ----

export const readCsv = (bytes: Uint8Array): void => take(parse(decodeCsv(bytes), "このファイル"), "merge", "CSVの読み込み", "CSVを読み込みました");

export async function importCsv(): Promise<void> {
  if (desktop) {
    const path = await desktop.chooseFile("csv", getState().source?.path ?? recentFiles()[0] ?? null);
    if (path) readCsv((await readFile(path)).bytes);
    return;
  }
  const input = Object.assign(document.createElement("input"), { type: "file", accept: ".csv" });
  const file = await new Promise<File | undefined>((done) => { input.onchange = () => done(input.files![0]); input.oncancel = () => done(undefined); input.click(); });
  if (file) readCsv(new Uint8Array(await file.arrayBuffer()));
}

export async function exportCsv(target: CsvTarget, indices: readonly number[], fields: CsvFields | null = null): Promise<void> {
  const { model, source } = getState(), bytes = new TextEncoder().encode(writeCsv(model!, target, indices, fields));
  const name = `${(source!.path ?? source!.name).replace(/\.pmx$/i, "")}_${collectionLabels[target]}.csv`;
  if (desktop) {
    const path = await desktop.chooseSavePath("csv", name);
    if (!path) return;
    await writeFile(path, bytes, null, false);
  } else {
    const url = URL.createObjectURL(new Blob([bytes]));
    Object.assign(document.createElement("a"), { href: url, download: name.split(/[\\/]/).at(-1)! }).click();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  toast(`${collectionLabels[target]}${indices.length}個をCSVに書き出しました`);
}

export const allOf = (target: CsvTarget): number[] => [...getCollection(getState().model!, target).keys()];

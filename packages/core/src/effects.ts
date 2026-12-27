/**
 * MMEffect（MMDエフェクト）の割り当てファイル（<モデル>.emd）。モデルと同じ名前なら、MMEffect がモデルと一緒に読む。
 *
 * MMEffect が保存したもの59個では、Shift_JIS で、節は [Info] と [Effect] だけ、パスはこのファイルからの相対だった。
 *
 * 割り当ては材質の番号で書かれているので、材質の並べ替えや削除に合わせて番号を付け替える。
 * 編集するのは、[Effect] の節の割り当てと表示だけ。ほかの節（[Effect@…]）は、番号だけを合わせる。知らない行は、そのまま残す。
 *
 * 文字コードが混ざっていても壊さないように、ファイルの中身は1バイトを1文字にした文字列（raw）で持ち、書き換える値だけを変換する。
 */
import { followMaterials } from "./meta.ts";
import type { PmxModel } from "./model.ts";
import { encodeSjis } from "./sjis.ts";

export const effectsPath = (modelPath: string): string => modelPath.replace(/(\.pmx)?$/i, ".emd");

export class EffectsError extends Error {
  override name = "EffectsError";
}

export function effectsToRaw(bytes: Uint8Array): string {
  let raw = "";
  for (let i = 0; i < bytes.length; i += 0x8000) raw += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return raw;
}
export const rawToEffects = (raw: string): Uint8Array<ArrayBuffer> => Uint8Array.from(raw, (c) => c.charCodeAt(0));

/** 1つの割り当て。空なら指定なし */
interface Assignment { readonly effect: string; readonly effectShow: string }
type AssignmentKey = keyof Assignment;
const assignmentKeys = ["effect", "effectShow"] as const;
const none: Assignment = { effect: "", effectShow: "" };

/** 番号のない Obj はモデル全体、Obj[番号] は材質。.show は表示 */
interface Line { readonly head: string; readonly index: number | null; readonly key: AssignmentKey; readonly value: string; readonly end: string }
function parseLine(line: string): Line | null {
  const m = /^(\s*Obj(?:\[(\d+)\])?(\.show)?[ \t]*=[ \t]*)(.*?)([ \t]*\r?\n?)$/i.exec(line);
  return m && { head: m[1], index: m[2] === undefined ? null : Number(m[2]), key: m[3] ? "effectShow" : "effect", value: m[4], end: m[5] };
}

interface Section { readonly name: string; lines: string[] }
/** 節に分ける。最初の節より前の行は、名前のない節になる。 */
function split(raw: string): Section[] {
  if (raw.includes("\0")) throw new EffectsError("MMEffect の割り当てファイルとして読めない文字コードです");
  const sections: Section[] = [{ name: "", lines: [] }];
  for (const line of raw.split(/(?<=\n)/)) {
    const name = /^(?:\xef\xbb\xbf)?\s*\[([^\]\r\n]+)\]/.exec(line)?.[1];
    if (name !== undefined) sections.push({ name: name.trim().toLowerCase(), lines: [line] }); else sections.at(-1)!.lines.push(line);
  }
  return sections;
}

/** 日本語の Shift_JIS が、たまたま UTF-8 として正しいことはまずない */
function isUtf8(raw: string): boolean {
  if (!/[\x80-\xff]/.test(raw)) return false;
  try { new TextDecoder("utf-8", { fatal: true }).decode(rawToEffects(raw)); return true; } catch { return false; }
}
const decode = (value: string, utf8: boolean) => new TextDecoder(utf8 ? "utf-8" : "shift_jis").decode(rawToEffects(value));
function encode(value: string, utf8: boolean): string {
  if (/[\x00-\x1f]/.test(value)) throw new EffectsError(`エフェクトのパスに、改行などの文字は使えません: ${JSON.stringify(value)}`);
  const bytes = utf8 ? new TextEncoder().encode(value) : encodeSjis(value);
  if (!bytes) throw new EffectsError(`MMEffect が読めない文字（Shift_JIS にない文字）を含むため、書けません: ${value}`);
  return effectsToRaw(Uint8Array.from(bytes));
}

const isMain = (section: Section) => section.name === "effect";
/** [Effect] に書かれた、モデル全体（先頭）と材質ごとの割り当て。同じキーがいくつもあれば、最初のもの（Windows の INI の読み方） */
function assignmentsIn(sections: readonly Section[], count: number, utf8: boolean): Assignment[] {
  const out = Array.from({ length: count + 1 }, (): { -readonly [K in AssignmentKey]: Assignment[K] } => ({ ...none })), seen = new Set<string>();
  for (const line of sections.find(isMain)?.lines ?? []) {
    const x = parseLine(line), at = x?.index === null ? 0 : (x?.index ?? NaN) + 1, id = `${at} ${x?.key}`;
    if (!x || !(at in out) || seen.has(id)) continue;
    seen.add(id);
    out[at][x.key] = x.key === "effect" ? decode(x.value, utf8) : x.value.toLowerCase();
  }
  return out;
}
const assigned = ({ info, materials }: PmxModel): Assignment[] => [info, ...materials].map(({ effect, effectShow }) => ({ effect, effectShow }));
const same = (a: Assignment, b: Assignment) => assignmentKeys.every((key) => a[key] === b[key]);

/** 隣の割り当てファイルに書くものがあるか */
export const needsEffects = (model: PmxModel): boolean => assigned(model).some((x) => !same(x, none));

/** 割り当てを、モデルに載せる。読めなければ EffectsError。 */
export function readEffects(model: PmxModel, raw: string): PmxModel {
  const [whole, ...each] = assignmentsIn(split(raw), model.materials.length, isUtf8(raw));
  const materials = model.materials.map((x, i) => (same(x, each[i]) ? x : { ...x, ...each[i] }));
  if (same(model.info, whole) && materials.every((x, i) => x === model.materials[i])) return model;
  return { ...model, info: same(model.info, whole) ? model.info : { ...model.info, ...whole }, materials };
}

/** 何も割り当てていないファイル。モデルと合わなくなったファイルを置き換える */
export const blankEffects = "[Info]\r\nVersion = 3\r\n\r\n[Effect]\r\n";

/**
 * モデルに合わせて書き直した割り当て。変えることがなければ、渡された raw をそのまま返す。
 * 引数と、ほかのアプリの変更を残す考え方は、writeMeta と同じ。消した材質の行は除く。
 */
export function writeEffects(raw: string | null, base: PmxModel, model: PmxModel): string | null {
  if (raw === null && !needsEffects(model)) return null;
  const text = raw ?? blankEffects, sections = split(text), utf8 = isUtf8(text), eol = /\r?\n/.exec(text)?.[0] ?? "\r\n";
  const to = followMaterials(base, model), count = model.materials.length;

  // 番号のない材質（ファイルの方が多く書いているもの）は、今の材質に当たらない限り残す
  const follow = (index: number) => (index < to.length ? to[index] : index < count ? -1 : index);
  if (raw !== null && (to.length !== count || to.some((now, i) => now !== i))) for (const section of sections) {
    if (!/^effect(@|$)/.test(section.name)) continue;
    section.lines = section.lines.filter((line) => { const x = parseLine(line); return x?.index == null || follow(x.index) >= 0; });
    const slots = section.lines.flatMap((line, at) => (parseLine(line)?.index == null ? [] : [at]));
    const moved = slots.map((at) => { const x = parseLine(section.lines[at])!, index = follow(x.index!); return { index, line: `${x.head.replace(/\[\d+\]/, `[${index}]`)}${x.value}${x.end}` }; });
    // 番号の順に並んでいた行は、付け替えた後も番号の順に並べる
    const next = moved.sort((a, b) => a.index - b.index).map(({ line }) => (line.endsWith("\n") ? line : line + eol));
    slots.forEach((at, k) => { section.lines[at] = next[k]; });
    // 改行のない行で終わるファイルは、そのまま改行なしで終える
    if (section === sections.at(-1) && !text.endsWith("\n") && section.lines.length > 0) section.lines.push(section.lines.pop()!.replace(/\r?\n$/, ""));
  }

  const written = assignmentsIn(sections, count, utf8), wanted = assigned(model), was = assigned(base);
  /** 今の番号から、base の番号へ。先頭はモデル全体 */
  const from = new Map([[0, 0], ...to.flatMap((now, i): [number, number][] => (now < 0 ? [] : [[now + 1, i + 1]]))]);
  wanted.forEach((now, at) => {
    const before = raw === null ? none : was[from.get(at) ?? -1];
    for (const key of assignmentKeys) if ((!before || now[key] !== before[key]) && now[key] !== written[at][key]) put(sections, at, key, now, utf8, eol);
  });
  return sections.flatMap((x) => x.lines).join("");
}

/** [Effect] の1行を、書き換えるか、加えるか、除く。 */
function put(sections: Section[], at: number, key: AssignmentKey, now: Assignment, utf8: boolean, eol: string): void {
  let section = sections.find(isMain);
  const finish = (x: Section) => { const last = x.lines.at(-1); if (last !== undefined && last !== "" && !last.endsWith("\n")) x.lines[x.lines.length - 1] = last + eol; };
  if (!section) { finish(sections.at(-1)!); sections.push(section = { name: "effect", lines: [`[Effect]${eol}`] }); }
  const index = at === 0 ? null : at - 1, lines = section.lines, value = encode(now[key], utf8);
  const mine = (line: string) => { const x = parseLine(line); return x !== null && x.index === index && x.key === key; };
  const found = lines.findIndex(mine);
  if (value === "") { section.lines = lines.filter((line) => !mine(line)); return; }
  if (found >= 0) { const x = parseLine(lines[found])!; lines[found] = `${x.head}${value}${x.end}`; return; }
  finish(section);
  // 番号の順になる所へ加える
  let place = 1;
  lines.forEach((line, i) => { const x = parseLine(line); if (x && ((x.index ?? -1) < (index ?? -1) || (x.index === index && x.key < key))) place = i + 1; });
  lines.splice(place, 0, `Obj${index === null ? "" : `[${index}]`}${key === "effect" ? "" : ".show"} = ${value}${eol}`);
}

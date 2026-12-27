/** 画像のファイルを、モデルのテクスチャにする。 */
import { followItems } from "@pmxforge/core";
import type { Command, PmxModel } from "@pmxforge/core";
import { edit, getState, refreshTextures, selectTextures, toast } from "./editor.ts";
import { chooseImageFile, desktop, imageAt, normal, sameBytes } from "./server.ts";
import type { ModelSource } from "./server.ts";
import { fileName, folderOf, imageFolder, numbered, relativeTo } from "./text.ts";

/** 材質の、画像を割り当てる所 */
export type TextureSlot = "texture" | "sphereTexture" | "toon";
export const slotLabels: Readonly<Record<TextureSlot, string>> = { texture: "ベース", sphereTexture: "スフィア", toon: "トゥーン" };

const extensions = ["png", "jpg", "jpeg", "bmp", "tga", "dds", "gif", "webp", "sph", "spa"];
export const isImage = (name: string): boolean => extensions.includes(/\.([^.]+)$/.exec(name)?.[1].toLowerCase() ?? "");

/** 選ばれたか、落とされた画像。path は、場所が分からなければ null */
export interface ImageFile { readonly name: string; readonly path: string | null; readonly bytes: () => Promise<Uint8Array<ArrayBuffer>> }
export const imageFrom = (file: File): ImageFile =>
  ({ name: file.name, path: desktop?.pathOf(file) || null, bytes: async () => new Uint8Array(await file.arrayBuffer()) });

/** モデルの場所。まだ保存していない変換したモデルでは、元のファイルの場所 */
const homeOf = (source: ModelSource): string | null => source.base?.path ?? source.converted?.from ?? null;

async function browse(): Promise<ImageFile | null> {
  if (!desktop) { const file = await chooseImageFile(extensions.map((e) => `.${e}`).join()); return file && imageFrom(file); }
  const home = homeOf(getState().source!), path = await desktop.chooseFile("image", home && folderOf(home));
  if (!path) return null;
  const name = fileName(path);
  return { name, path, bytes: async () => {
    // 画像を、同じフォルダーにあるモデルのテクスチャとして読む
    const bytes = await imageAt(path, name);
    if (!bytes) throw new Error(`画像が見つかりません: ${path}`);
    return new Uint8Array(bytes);
  } };
}

/** 置いた画像。path は PMX に書くパス、note は利用者に知らせること */
interface Placed { readonly path: string; readonly note: string | null }
/** 画像を、モデルから使える所に置く。モデルのフォルダーの中の画像はそのまま使い、外の画像は中にコピーする。folder は imageFolder の形 */
async function place(source: ModelSource, image: ImageFile, folder: string): Promise<Placed> {
  if (!isImage(image.name)) throw new Error(`使える画像ではありません: ${image.name}`);
  const home = homeOf(source), inside = home && image.path && relativeTo(folderOf(home), image.path);
  if (inside) return { path: inside, note: null };
  const bytes = await image.bytes();
  for (let n = 1; ; n++) {
    const name = numbered(image.name, n), path = folder + name, there = await source.read(path);
    if (there && !sameBytes(there, bytes)) continue;
    if (there) return { path, note: null };
    await source.add(path, bytes);
    const renamed = n > 1 ? `同じ名前の別の画像があるため、${name} という名前にしました。` : "";
    const where = source.base ? `モデルの${folder === "" ? "" : ` ${folder.slice(0, -1)} `}フォルダーに ${name} をコピーしました` : source.converted ? `${name} は、モデルを保存するときに一緒に書きます` : `${name} はまだファイルになっていません。モデルと一緒に使うには、${path} に置いてください`;
    return { path, note: renamed + where };
  }
}

/** 画像を置いてから、build の編集を加える。待つ間に編集されていても、今のモデルに合わせる */
async function use(images: readonly ImageFile[], folder: string, build: (paths: readonly string[], before: PmxModel, now: PmxModel) => readonly Command[], label: string): Promise<void> {
  const { source, model: before } = getState(), placed: Placed[] = [];
  if (!source || !before) return;
  for (const image of images) placed.push(await place(source, image, folder));
  const { source: after, model: now } = getState();
  // 保存すると source は作り直されるが、テクスチャを読む所は同じ
  if (!now || (after !== source && after?.read !== source.read)) throw new Error("別のモデルが開かれたため、画像を使いませんでした");
  const paths = placed.map((p) => p.path), known = new Set(now.textures.map(normal)), commands = build(paths, before, now);
  if (commands.length > 0) edit(commands, label);
  // 前は見つからなかった名前なら、読めなかったままになっている
  const again = getState().model!.textures.filter((t) => known.has(normal(t)) && paths.some((p) => normal(p) === normal(t)));
  if (again.length > 0) await refreshTextures(again);
  const notes = placed.flatMap((p) => p.note ?? []);
  if (notes.length > 0) toast(notes.length === 1 ? notes[0] : `${notes[0]}。ほかに${notes.length - 1}個`);
}

const indexOf = (model: PmxModel, path: string) => model.textures.findIndex((t) => normal(t) === normal(path));

/** 材質に画像を割り当てる。テクスチャの一覧になければ加える。元に戻すのは1回で済む */
export async function assignImage(materials: readonly number[], slot: TextureSlot, image: ImageFile): Promise<void> {
  const model = getState().model!, used = (list: PmxModel["materials"]) => list.flatMap((m) => (slot === "toon" && m.sharedToon ? [] : model.textures[m[slot]] ?? []));
  const folder = imageFolder([used(materials.map((i) => model.materials[i])), used(model.materials), model.textures]);
  await use([image], folder, ([path], before, now) => {
    const indices = followItems(before, now, "materials", materials), found = indexOf(now, path), index = found < 0 ? now.textures.length : found;
    if (indices.length === 0) throw new Error("材質がなくなったため、画像を使いませんでした");
    // スフィアが「なし」のままでは、画像を選んでも見えない。拡張子の習慣に合わせ、.spa は加算、ほかは乗算にする
    const off = slot === "sphereTexture" ? indices.filter((i) => now.materials[i].sphereMode === 0) : [];
    return [
      ...(found < 0 ? [{ op: "insert", target: "textures", items: [path] } as const] : []),
      { op: "update", target: "materials", where: { indices }, changes: [...(slot === "toon" ? [{ path: "sharedToon", value: false }] : []), { path: slot, value: index }] },
      ...(off.length > 0 ? [{ op: "update", target: "materials", where: { indices: off }, changes: [{ path: "sphereMode", value: /\.spa$/i.test(path) ? 2 : 1 }] } as const] : []),
    ];
  }, `${materials.length === 1 ? `材質「${model.materials[materials[0]].name}」` : `材質${materials.length}個`}: ${slotLabels[slot]}を ${image.name} に`);
}
export async function browseImage(materials: readonly number[], slot: TextureSlot): Promise<void> {
  const image = await browse();
  if (image) await assignImage(materials, slot, image);
}

/** 一覧のテクスチャを、別の画像に替える。使っている材質は、すべて新しい画像になる。image を省くと、ファイルを選ぶ */
export async function replaceTexture(index: number, image?: ImageFile): Promise<void> {
  const chosen = image ?? await browse(), { textures } = getState().model!;
  if (!chosen) return;
  await use([chosen], imageFolder([[textures[index]], textures]), ([path], before, now) => {
    const [at] = followItems(before, now, "textures", [index]);
    if (at === undefined) throw new Error("テクスチャがなくなったため、画像を使いませんでした");
    return now.textures[at] === path ? [] : [{ op: "renameTexture", index: at, path }];
  }, "テクスチャのパス");
}

/** テクスチャの一覧に画像を加える。すでにあるものは加えず、選ぶだけにする。images を省くと、ファイルを選ぶ */
export async function addTextures(images?: readonly ImageFile[]): Promise<void> {
  const chosen = images ?? [await browse()].filter((x) => x !== null);
  if (chosen.length === 0) return;
  let added: readonly string[] = [];
  await use(chosen, imageFolder([getState().model!.textures]), (paths, _, now) => {
    added = paths;
    const items = [...new Map(paths.map((p) => [normal(p), p])).values()].filter((p) => indexOf(now, p) < 0);
    return items.length > 0 ? [{ op: "insert", target: "textures", items }] : [];
  }, "テクスチャを追加");
  selectTextures(new Set(added.map((p) => indexOf(getState().model!, p))));
}

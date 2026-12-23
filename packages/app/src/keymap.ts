/** キー割り当ての計算。利用者が変えた操作の分だけを表に持ち、残りは初めの割り当て（commands.ts の keys）を使う。 */
export type Keymap = Readonly<Record<string, readonly string[]>>;
interface Keyed { readonly id: string; readonly keys?: readonly string[] }

const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((k, i) => k === b[i]);

/** 今の割り当て。変えた操作を優先し、同じキーを初めから持つ操作からは外す。変更をやめれば、外れたキーは戻る */
export function assignments(commands: readonly Keyed[], keymap: Keymap): Map<string, readonly string[]> {
  const taken = new Set(commands.flatMap((c) => keymap[c.id] ?? []));
  return new Map(commands.map((c) => [c.id, keymap[c.id] ?? (c.keys ?? []).filter((k) => !taken.has(k))]));
}

/** 1つの操作のキーを決める。ほかの操作が使っているキーは、そこから外す */
export function assign(commands: readonly Keyed[], keymap: Keymap, id: string, keys: readonly string[]): Keymap {
  const own = [...new Set(keys)], next: Record<string, readonly string[]> = {};
  for (const [other, list] of Object.entries({ ...keymap, [id]: own })) next[other] = other === id ? own : list.filter((k) => !own.includes(k));
  // 初めの割り当てと同じになったものは、変えていないことにする
  for (const c of commands) if (next[c.id] && same(next[c.id], c.keys ?? [])) delete next[c.id];
  return next;
}

/** 保存してある表を読む。壊れていれば、その分は捨てる */
export function readKeymap(value: unknown): Keymap {
  if (typeof value !== "object" || value === null) return {};
  return Object.fromEntries(Object.entries(value).filter(([, keys]) => Array.isArray(keys) && keys.every((k) => typeof k === "string")));
}

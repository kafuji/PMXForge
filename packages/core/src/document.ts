import { applyCommands } from "./commands.ts";
import type { Command } from "./commands.ts";
import type { PmxModel } from "./model.ts";
import { joinCommands } from "./script.ts";

export type Author = "user" | "ai";

/** 画面の状態（隠しているもの、選んでいるものなど）の変化。中身は画面が決める。番号は、それぞれの時点のモデルのもの */
export interface ViewChange<V> { readonly before: V; readonly after: V }

export interface HistoryEntry<V = unknown> {
  readonly label: string;
  readonly author: Author;
  readonly commands: readonly Command[];
  readonly before: PmxModel;
  readonly after: PmxModel;
  /** 一緒に戻す画面の状態 */
  readonly view?: ViewChange<V>;
}
/** モデルを変えた履歴か。隠す・選ぶなど、画面だけの操作なら false */
export const isEdit = (entry: HistoryEntry): boolean => entry.commands.length > 0;

/** 開いているモデル1つと、その編集履歴。人間とAIの編集は同じ履歴に並ぶ。 */
export class PmxDocument<V extends object = object> {
  private current: PmxModel;
  private saved: PmxModel | null;
  private undoStack: HistoryEntry<V>[] = [];
  private redoStack: HistoryEntry<V>[] = [];
  private mergeKey: string | null = null;
  /** まとめ始める前のやり直し履歴。取り消したときに戻す */
  private keptRedo: HistoryEntry<V>[] = [];
  private readonly listeners = new Set<() => void>();

  /** saved は、ファイルに入っているモデル。控えから復元したときなど、まだ保存していなければ null */
  constructor(model: PmxModel, saved: PmxModel | null = model) {
    this.current = model;
    this.saved = saved;
  }

  get model(): PmxModel { return this.current; }
  get dirty(): boolean { return this.current !== this.saved; }
  get history(): readonly HistoryEntry<V>[] { return this.undoStack; }
  get future(): readonly HistoryEntry<V>[] { return this.redoStack; }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }
  private notify(): void { for (const l of this.listeners) l(); }

  /** mergeKey が直前の編集と同じなら1つの履歴にまとめる（スライダーのドラッグなど）。 */
  apply(commands: readonly Command[], options: { label: string; author?: Author; mergeKey?: string }): void {
    const before = this.current;
    const after = applyCommands(before, commands);
    const author = options.author ?? "user";
    const last = this.undoStack.at(-1);
    if (options.mergeKey !== undefined && options.mergeKey === this.mergeKey && last) {
      this.undoStack[this.undoStack.length - 1] = { ...last, commands: joinCommands(last.commands, commands, last.before, after), after };
    } else {
      this.undoStack.push({ label: options.label, author, commands, before, after });
      this.keptRedo = this.redoStack;
    }
    this.mergeKey = options.mergeKey ?? null;
    this.redoStack = [];
    this.current = after;
    this.notify();
  }

  /** モデルを変えない操作を履歴に入れる。join なら、直前の履歴と一緒に戻るようにし、名前も label に変える。 */
  note(label: string, view: ViewChange<V>, join = false): void {
    const last = this.undoStack.at(-1);
    if (join && last) {
      this.undoStack[this.undoStack.length - 1] = { ...last, label, view: { before: { ...view.before, ...last.view?.before }, after: { ...last.view?.after, ...view.after } } };
    } else {
      this.undoStack.push({ label, author: "user", commands: [], before: this.current, after: this.current, view });
      this.mergeKey = null;
      this.redoStack = [];
    }
    this.notify();
  }

  /** 画面の状態の履歴を捨て、モデルの編集だけを残す。 */
  forgetViews(): void {
    const edits = (stack: HistoryEntry<V>[]) => stack.filter(isEdit).map(({ view: _, ...entry }): HistoryEntry<V> => entry);
    this.undoStack = edits(this.undoStack);
    this.redoStack = edits(this.redoStack);
    this.keptRedo = edits(this.keptRedo);
    this.notify();
  }

  /** ドラッグの終わりなど、次の編集を別の履歴にしたいときに呼ぶ。 */
  endMerge(): void { this.mergeKey = null; }

  /** まとめている途中の編集を、履歴に残さず取り消す。 */
  cancelMerge(): void {
    const entry = this.mergeKey === null ? undefined : this.undoStack.pop();
    this.mergeKey = null;
    if (!entry) return;
    this.current = entry.before;
    this.redoStack = this.keptRedo;
    this.notify();
  }

  undo(): HistoryEntry<V> | null { return this.step(this.undoStack, this.redoStack, "before"); }
  redo(): HistoryEntry<V> | null { return this.step(this.redoStack, this.undoStack, "after"); }

  private step(from: HistoryEntry<V>[], to: HistoryEntry<V>[], side: "before" | "after"): HistoryEntry<V> | null {
    const entry = from.pop();
    if (!entry) return null;
    to.push(entry);
    this.current = entry[side];
    this.mergeKey = null;
    this.notify();
    return entry;
  }

  /** 保存したモデルを渡す。保存中に編集が進んでいれば、未保存のままになる。null は、途中で失敗して、どのモデルとも言えないとき。 */
  markSaved(model: PmxModel | null = this.current): void {
    this.saved = model;
    this.mergeKey = null;
    this.notify();
  }
}

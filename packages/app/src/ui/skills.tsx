/** スキル（AIへの手順書）の追加、オンとオフ、中身の確認。一覧は環境設定の中に出す。 */
import { repository } from "@pmxforge/core";
import { useEffect, useRef } from "react";
import { attempt, setSkillDraft, showSkill, toast, useEditor } from "../editor.ts";
import type { SkillEntry } from "../editor.ts";
import { desktop, serverAvailable } from "../server.ts";
import { enableSkill, installSkill, loadSkills, saveSkillDraft, setSkillOn, skillFolder, uninstallSkill } from "../skills.ts";
import { IconButton, Toggle, useFocusReturn } from "./controls.tsx";

export function SkillPane() {
  const skills = useEditor((s) => s.skills), file = useRef<HTMLInputElement>(null);
  return (
    <div className="pane">
      <p className="note">スキルは、よくある仕事の順番、判断の基準、確かめ方を書いた手順書です。「AI」の欄の「スキル」から頼むと、中身が依頼と一緒にAIへ送られます。</p>
      <ul className="plugin-list">{skills.map((x) => (
        <li key={`${x.standard}/${x.name}`}>
          <div className="head">
            <strong>{x.title}</strong><span className="note">{x.standard ? "標準" : x.name}</span><span className="spacer" />
            {!x.error && <button type="button" onClick={() => showSkill(x.name)}>中身を見る</button>}
            {!x.standard && <>
              {/* 有効にするのは、中身を見せる画面から */}
              {!x.error && <Toggle label={x.on ? "オン" : "オフ"} value={x.on} onChange={(on) => (on ? showSkill(x.name) : attempt(() => setSkillOn(x.name, false)))} />}
              <IconButton icon="trash" label="削除" onClick={() => attempt(() => uninstallSkill(x))} />
            </>}
          </div>
          {x.description && <p>{x.description}</p>}
          {x.error && <p className="bad">{x.error}</p>}
        </li>
      ))}</ul>
      {serverAvailable ? <>
        <input ref={file} type="file" accept=".md" hidden onChange={(e) => {
          const [chosen] = e.target.files ?? [];
          e.target.value = "";
          if (chosen) attempt(async () => installSkill(await chosen.text()));
        }} />
        <div className="actions start">
          <button type="button" onClick={() => file.current!.click()}>SKILL.md から加える…</button>
          {desktop && <button type="button" onClick={() => attempt(() => desktop!.openSkillFolder())}>フォルダーを開く</button>}
          <button type="button" onClick={() => attempt(async () => { await loadSkills(); toast("スキルを読み直しました"); })}>読み直す</button>
          <button type="button" onClick={() => { window.open(`${repository}/blob/main/docs/skills.md`, "_blank", "noopener"); }}>作り方</button>
        </div>
        {skillFolder && <p className="note">置き場所: {skillFolder}</p>}
      </> : <p className="note">スキルを使うには、アプリかコマンドから開いてください。</p>}
    </div>
  );
}

/** スキルの中身。利用者のものは、ここで見てから有効にする。 */
export function SkillDialog() {
  const skill = useEditor((s) => s.skills.find((x) => x.name === s.shownSkill && !x.error));
  return skill && <Body key={skill.name} skill={skill} />;
}
function Body({ skill }: { skill: SkillEntry }) {
  const box = useRef<HTMLDialogElement>(null), close = () => showSkill(null);
  useFocusReturn(box);
  useEffect(() => { box.current!.showModal(); }, []);
  return (
    <dialog ref={box} className="csv-dialog skill-dialog" aria-labelledby="skill-title" onClose={close} onKeyDown={(e) => e.stopPropagation()}>
      <header><h2 id="skill-title">スキル「{skill.title}」</h2><IconButton icon="close" label="閉じる" onClick={close} /></header>
      <div className="body">
        <p>{skill.description}</p>
        <pre tabIndex={0} aria-label="スキルの中身">{skill.body}</pre>
        {!skill.on && <p className="note">有効にすると、この文がAIへの指示になります。覚えのない指示がないか、確かめてください。AIが変えられるのは開いているモデルだけですが、頼む相手によっては、ほかの操作の許可を求めてくることがあります。</p>}
      </div>
      <footer>{skill.on ? <button type="button" className="primary" onClick={close}>閉じる</button> : <>
        <button type="button" onClick={close}>有効にしない</button><button type="button" className="primary" onClick={() => attempt(() => enableSkill(skill))}>有効にする</button>
      </>}</footer>
    </dialog>
  );
}

/** AIが書いた下書き。中身を見て、直してから保存する。閉じても、直した文は「AI」の欄に残る。 */
export function SkillDraftDialog() {
  return useEditor((s) => s.skillDraft?.open) ? <DraftBody /> : null;
}
function DraftBody() {
  const box = useRef<HTMLDialogElement>(null), draft = useEditor((s) => s.skillDraft)!, close = () => setSkillDraft({ open: false });
  const same = useEditor((s) => s.skills.find((x) => !x.standard && x.name === draft.name));
  useFocusReturn(box);
  useEffect(() => { box.current!.showModal(); }, []);
  const empty = [draft.name, draft.title, draft.description, draft.body].some((x) => x.trim() === "");
  return (
    <dialog ref={box} className="csv-dialog skill-dialog draft" aria-labelledby="draft-title" onClose={close} onKeyDown={(e) => e.stopPropagation()}>
      <header><h2 id="draft-title">スキルとして保存</h2><IconButton icon="close" label="閉じる（下書きは残ります）" onClick={close} /></header>
      <div className="body">
        <label><span>名前</span><input className="text" maxLength={60} value={draft.title} onChange={(e) => setSkillDraft({ title: e.target.value })} /></label>
        <label><span>説明</span><textarea className="text" rows={2} maxLength={1024} value={draft.description} onChange={(e) => setSkillDraft({ description: e.target.value })} /></label>
        <label><span>フォルダー名</span><input className="text" maxLength={64} spellCheck={false} title="半角の英小文字、数字、- だけを使えます" value={draft.name} onChange={(e) => setSkillDraft({ name: e.target.value })} /></label>
        {same && <p className="warning">前からあるスキル「{same.title}」を置き換えます。両方を残すには、フォルダー名を変えてください。</p>}
        <textarea className="text" aria-label="手順" spellCheck={false} value={draft.body} onChange={(e) => setSkillDraft({ body: e.target.value })} />
        <p className="note">この文が、次からのAIへの指示になります。覚えのない指示や、ほかのモデルに合わない決めつけがないか、確かめてください。</p>
      </div>
      <footer><button type="button" onClick={close}>あとで</button><button type="button" className="primary" disabled={empty} onClick={() => attempt(saveSkillDraft)}>{same ? "置き換える" : "保存"}</button></footer>
    </dialog>
  );
}

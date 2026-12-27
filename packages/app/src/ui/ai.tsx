import { cliName } from "@pmxforge/core";
import { useEffect, useMemo, useRef, useState } from "react";
import { command, runCommand, withKey } from "../commands.ts";
import { agentOf, answerPermission, askAi, attempt, describeSelection, findAi, leaveOut, removeMark, removeShot, setAgent, setAutoApply, setDraft, setPreviewing, setSkillDraft, settleProposal, stopAi, toast, useEditor } from "../editor.ts";
import { describeMark, markSign } from "../focus.ts";
import type { AgentInfo } from "../server.ts";
import { askSkillDraft, sendSkill } from "../skills.ts";
import { AreaHeader } from "./areas.tsx";
import { IconButton, Popover } from "./controls.tsx";

const examples = ["選んだ剛体の揺れを、もう少し柔らかくして", "髪の材質だけ輪郭を細くして、色を髪色に寄せて", "物理テストをして、暴れるところを直して"];

export function AiPanel() {
  const chat = useEditor((s) => s.chat), proposal = useEditor((s) => s.proposal), busy = useEditor((s) => s.aiBusy);
  const auto = useEditor((s) => s.autoApply), info = useEditor((s) => s.serverInfo), connection = useEditor((s) => s.connection);
  const model = useEditor((s) => s.model), pointing = useEditor((s) => s.pointing);
  const text = useEditor((s) => s.draft), outside = useEditor((s) => s.outsideAi);
  const skills = useSkills(), agent = useEditor(agentOf), permission = useEditor((s) => s.permission);
  const finished = useEditor((s) => s.finished), drafted = useEditor((s) => s.skillDraft !== null);
  const missing = connection !== "none" && agent && !agent.found && !outside;
  const log = useRef<HTMLDivElement>(null);
  useEffect(() => { log.current?.scrollTo({ top: log.current.scrollHeight }); }, [chat, proposal, busy, permission, drafted]);
  const send = () => {
    if (text.trim() === "" || busy || !model) return;
    attempt(() => askAi(text.trim()));
    setDraft("");
  };
  return (
    <>
      <AreaHeader><span className="area-title">AI</span>
        {info && agent && <select aria-label="頼む相手" title="頼む相手。変えると、新しい会話になります" value={agent.id} disabled={busy !== null} onChange={(e) => setAgent(e.target.value)}>
          {info.agents.map((x) => <option key={x.id} value={x.id}>{x.label}{x.found ? "" : "（未導入）"}</option>)}
        </select>}
        <span className="spacer" />
        <button type="button" className={`chip ${auto ? "active" : ""}`} aria-pressed={auto} title="オンにすると、AIの変更を確認なしで適用します。元に戻すことはいつでもできます" onClick={() => setAutoApply(!auto)}>すぐ適用</button></AreaHeader>
      <div className="log" ref={log}>
        {missing && <Connect agent={agent} command={info!.mcpCommand} />}
        {chat.length === 0 && !missing && <div className="intro">
          <p>やってほしいことを書くと、AIが変更案を作ります。画面で確かめてから承認できます。</p>
          {skills.length > 0 && <><h3>よくある仕事<small>押すと、手順書（スキル）を付けてすぐに頼みます</small></h3><SkillButtons brief /><h3>書き方の例</h3></>}
          {examples.map((e) => <button key={e} type="button" onClick={() => setDraft(e)}>{e}</button>)}
          {connection === "none" && <p className="note">AIを使うには、アプリか <code>{cliName} open</code> から開いてください。</p>}
        </div>}
        {chat.map((m) => <div key={m.id} className={`message ${m.from}`}>{m.from === "user" && m.context && <span className="context">{m.context}</span>}{m.text}
          {m.from === "user" && m.images && m.images.length > 0 && <span className="shots">{m.images.map((url) => <img key={url} src={url} alt="添えた画面" />)}</span>}</div>)}
        {permission && <section className="permission" aria-label="AIからの確認">
          <h3>AIが、モデルの編集以外の操作をしようとしています</h3><p>{permission.title}</p>
          {permission.detail && <pre>{permission.detail}</pre>}
          <div className="buttons"><button type="button" onClick={() => answerPermission(true)}>今回だけ許可</button><button type="button" className="primary" onClick={() => answerPermission(false)}>断る</button></div>
        </section>}
        {busy && !proposal && <div className="busy"><span className="pulse" />{busy}<button type="button" className="link" onClick={stopAi}>中止</button></div>}
        {!busy && finished?.edited && !drafted && <button type="button" className="link keep" title="うまくいった手順を、AIが手順書（スキル）にまとめます。中身を見て、直してから保存できます" disabled={!model} onClick={() => attempt(askSkillDraft)}>この仕事をスキルにして、また使えるようにする…</button>}
      </div>
      {proposal && <ProposalCard />}
      <DraftCard />
      <div className="compose">
        {model && <Attached />}
        <textarea rows={3} placeholder={model ? "AIに頼む" : "先にモデルを開いてください"} disabled={!model} value={text} onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }} />
        <span className="tools">
          <IconButton icon="pin" label={withKey("ai.point", "3Dビューで、AIに伝える所を円形ブラシで塗って指す")} text="指す" active={pointing} disabled={!model} onClick={() => runCommand(command("ai.point"))} />
          <IconButton icon="camera" label="今の画面を、指した所の番号ごと画像にして添える" text="画像" disabled={!model} onClick={() => runCommand(command("ai.shot"))} />
          {connection !== "none" && <SkillMenu />}
        </span>
        <IconButton icon="send" label="送る（Enter）" className="send" disabled={text.trim() === "" || busy !== null || !model} onClick={send} />
      </div>
      {agent?.found && <p className="note sent-to">送った文と、AIが調べたモデルの内容や画面の画像は、{agent.sendsTo} に送られます。</p>}
    </>
  );
}

const useSkills = () => { const all = useEditor((s) => s.skills); return useMemo(() => all.filter((x) => x.on && !x.error), [all]); };
/** 押すとすぐ頼む。入力欄に書きかけの文は、補足として一緒に送る */
function SkillButtons({ brief = false, onDone }: { brief?: boolean; onDone?: () => void }) {
  const skills = useSkills(), ready = useEditor((s) => s.model !== null && s.aiBusy === null), noted = useEditor((s) => s.draft.trim() !== "");
  return (
    <div className="skill-buttons">{skills.map((x) => (
      <button key={x.name} type="button" disabled={!ready} title={`${x.description}${noted ? "\n入力欄に書いた文も、一緒に送ります" : ""}`} onClick={() => { onDone?.(); attempt(() => sendSkill(x)); }}><strong>{x.title}</strong>{!brief && <small>{x.description}</small>}</button>
    ))}</div>
  );
}
function SkillMenu() {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null), close = () => setAnchor(null), noted = useEditor((s) => s.draft.trim() !== "");
  const talked = useEditor((s) => s.finished !== null), ready = useEditor((s) => s.model !== null && s.aiBusy === null);
  return (
    <>
      <IconButton icon="spark" label="よくある仕事を、手順書（スキル）を付けて頼む" text="スキル" active={anchor !== null} onClick={(e) => setAnchor(anchor ? null : e.currentTarget as HTMLElement)} />
      {anchor && <Popover anchor={anchor} onClose={close} width={320}><div className="skill-menu">
        <p className="note">押すと、すぐに頼みます。{noted ? "入力欄に書いた文も、補足として送ります。" : "先に入力欄に書いておくと、補足として一緒に送ります。"}</p>
        <SkillButtons onDone={close} />
        {talked && <button type="button" className="link" disabled={!ready} onClick={() => { close(); attempt(askSkillDraft); }}>この会話の仕事をスキルにする…</button>}
        <button type="button" className="link" onClick={() => { close(); runCommand(command("app.skills")); }}>スキルを見る・加える…</button>
      </div></Popover>}
    </>
  );
}

/** 依頼に添えるもの。× で外せる */
function Attached() {
  const model = useEditor((s) => s.model)!, selection = useEditor((s) => s.selection), without = useEditor((s) => s.without);
  const looking = useEditor((s) => s.looking), marks = useEditor((s) => s.marks), shots = useEditor((s) => s.shots);
  const named = useMemo(() => marks.map(({ number, mark }) => ({ number, label: describeMark(model, mark).label })), [marks, model]);
  return (
    <div className="attached" role="group" aria-label="依頼に添えるもの">
      {!without.selection && selection && selection.indices.length > 0 && <Tag label={`対象: ${describeSelection(selection)}`} onRemove={() => leaveOut("selection")} />}
      {!without.view && <Tag label={`視点: ${looking}`} title="カメラの位置と、見えている材質を伝えます。左右はモデル自身の左右です" onRemove={() => leaveOut("view")} />}
      {named.map((m) => <Tag key={`m${m.number}`} mark label={`${markSign(m.number)} ${m.label}`} title="材質、位置、近いボーンや剛体を伝えます" onRemove={() => removeMark(m.number)} />)}
      {shots.map((s) => <span key={s.id} className="shot"><img src={s.url} alt="添える画面" /><IconButton icon="close" label="この画像を外す" onClick={() => removeShot(s.id)} /></span>)}
    </div>
  );
}
function Tag({ label, title = label, mark = false, onRemove }: { label: string; title?: string; mark?: boolean; onRemove: () => void }) {
  return <span className={`tag ${mark ? "mark" : ""}`} title={title}><span>{label}</span><IconButton icon="close" label={`「${label}」を添えない`} onClick={onRemove} /></span>;
}

function ProposalCard() {
  const p = useEditor((s) => s.proposal)!, previewing = useEditor((s) => s.previewing);
  const [comment, setComment] = useState("");
  useEffect(() => setComment(""), [p.id]);
  return (
    <section className="proposal" aria-label="AIの変更案">
      <h3>{p.label}</h3>
      {p.reason && <p>{p.reason}</p>}
      {p.broken ? <p className="warning">その後の編集により、このままでは適用できません: {p.broken}</p> : <>
        <ul>{p.diff.map((d, i) => <li key={i}>{d}</li>)}</ul>
        {p.code !== null && <details><summary>AIが書いたスクリプト</summary><pre>{p.code}</pre></details>}
        <span className="segments"><button type="button" className={previewing ? "active" : ""} onClick={() => setPreviewing(true)}>変更後</button><button type="button" className={previewing ? "" : "active"} onClick={() => setPreviewing(false)}>変更前</button></span>
      </>}
      <input className="text" placeholder="却下するときの理由（任意）" value={comment} onChange={(e) => setComment(e.target.value)} />
      <div className="buttons"><button type="button" onClick={() => settleProposal("rejected", comment)}>却下</button>
        <button type="button" className="primary" disabled={p.broken !== null} onClick={() => attempt(() => settleProposal("applied", comment))}>承認</button></div>
    </section>
  );
}

/** AIが書いた、スキルの下書き */
function DraftCard() {
  const draft = useEditor((s) => s.skillDraft);
  return draft && (
    <section className="proposal" aria-label="スキルの下書き">
      <h3>スキルの下書き「{draft.title}」</h3>
      <p>{draft.description}</p>
      <div className="buttons"><button type="button" onClick={() => setSkillDraft(null)}>捨てる</button>
        <button type="button" className="primary" onClick={() => setSkillDraft({ open: true })}>中身を見て保存…</button></div>
    </section>
  );
}

function Copy({ text }: { text: string }) {
  return <div className="copy"><code>{text}</code><button type="button" onClick={() => { void navigator.clipboard.writeText(text); toast("コピーしました"); }}>コピー</button></div>;
}
/** 選んだエージェントが、このPCにないときの案内 */
function Connect({ agent, command }: { agent: AgentInfo; command: string }) {
  return (
    <div className="connect"><p>{agent.label} が見つかりません。{agent.setup ? "ターミナル（PowerShell）で次を順に動かし、サインインすると、ここから頼めます。" : "インストールすると、ここから頼めます。"}</p>
      {agent.setup?.commands.map((x) => <Copy key={x} text={x} />)}
      {agent.setup && <p>くわしくは公式の案内へ: <code>{agent.setup.url}</code></p>}
      <button type="button" onClick={() => attempt(findAi)}>もう一度探す</button>
      <details><summary>ほかのAIアプリの中から、この画面を操作する</summary><p>次のMCPサーバーを登録すると、そのAIからこの画面のモデルを編集できます。</p><Copy text={command} /></details></div>
  );
}

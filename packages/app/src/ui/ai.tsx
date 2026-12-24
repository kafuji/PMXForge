import { cliName } from "@pmxforge/core";
import { useEffect, useRef, useState } from "react";
import { agentOf, answerPermission, askAi, attempt, describeSelection, findAi, setAgent, setAutoApply, setDraft, setPreviewing, settleProposal, stopAi, toast, useEditor } from "../editor.ts";
import type { AgentInfo } from "../server.ts";
import { AreaHeader } from "./areas.tsx";
import { IconButton } from "./controls.tsx";

const examples = ["選んだ剛体の揺れを、もう少し柔らかくして", "髪の材質だけ輪郭を細くして、色を髪色に寄せて", "物理テストをして、暴れるところを直して"];

export function AiPanel() {
  const chat = useEditor((s) => s.chat), proposal = useEditor((s) => s.proposal), busy = useEditor((s) => s.aiBusy);
  const auto = useEditor((s) => s.autoApply), info = useEditor((s) => s.serverInfo), connection = useEditor((s) => s.connection);
  const selection = useEditor((s) => s.selection), model = useEditor((s) => s.model);
  const text = useEditor((s) => s.draft), outside = useEditor((s) => s.outsideAi);
  const agent = useEditor(agentOf), permission = useEditor((s) => s.permission);
  const missing = connection !== "none" && agent && !agent.found && !outside;
  const log = useRef<HTMLDivElement>(null);
  useEffect(() => { log.current?.scrollTo({ top: log.current.scrollHeight }); }, [chat, proposal, busy, permission]);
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
          {examples.map((e) => <button key={e} type="button" onClick={() => setDraft(e)}>{e}</button>)}
          {connection === "none" && <p className="note">AIを使うには、アプリか <code>{cliName} open</code> から開いてください。</p>}
        </div>}
        {chat.map((m) => <div key={m.id} className={`message ${m.from}`}>{m.from === "user" && m.context && <span className="context">{m.context}</span>}{m.text}</div>)}
        {permission && <section className="permission" aria-label="AIからの確認">
          <h3>AIが、モデルの編集以外の操作をしようとしています</h3><p>{permission.title}</p>
          {permission.detail && <pre>{permission.detail}</pre>}
          <div className="buttons"><button type="button" onClick={() => answerPermission(true)}>今回だけ許可</button><button type="button" className="primary" onClick={() => answerPermission(false)}>断る</button></div>
        </section>}
        {busy && !proposal && <div className="busy"><span className="pulse" />{busy}<button type="button" className="link" onClick={stopAi}>中止</button></div>}
      </div>
      {proposal && <ProposalCard />}
      <div className="compose">
        {model && selection && selection.indices.length > 0 && <span className="context">対象: {describeSelection(selection)}</span>}
        <textarea rows={3} placeholder={model ? "AIに頼む" : "先にモデルを開いてください"} disabled={!model} value={text} onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }} />
        <IconButton icon="send" label="送る（Enter）" className="send" disabled={text.trim() === "" || busy !== null || !model} onClick={send} />
      </div>
      {agent?.found && <p className="note sent-to">送った文と、AIが調べたモデルの内容や画面の画像は、{agent.sendsTo} に送られます。</p>}
    </>
  );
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

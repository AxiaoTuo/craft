import { duplicateActionAvailable, useVaultCapture } from "@/store/useVaultCapture";

export function VaultQuickCapture() {
  const state = useVaultCapture();
  const busy = state.jobId !== null;
  const result = state.result;
  return <section className="vault-capture">
    <form className="vault-capture-form" onSubmit={(event) => { event.preventDefault(); void state.submit(); }}>
      <textarea aria-label="公众号或 X 链接，或一条闪念" value={state.entered} rows={2} placeholder="粘贴公众号或 X 链接，或记一条闪念…"
        onChange={(event) => useVaultCapture.setState({ entered: event.target.value })}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
            event.preventDefault();
            void state.submit();
          }
        }} />
      <input aria-label="附加标签" placeholder="附加标签" value={state.tags}
        onChange={(event) => useVaultCapture.setState({ tags: event.target.value })} />
      <button className="vault-primary" disabled={busy || !state.ready || !state.entered.trim()} type="submit">{busy ? "正在入库…" : "入库"}</button>
    </form>
    {busy && <div className="vault-inline vault-spread">
      <span role="status">{state.lines.at(-1) || "正在启动…"}</span>
      <button disabled={!state.jobId} onClick={() => void state.cancel()}>取消</button>
    </div>}
    {result && <div className="vault-inline" role="status">
      {result.kind === "DUPLICATE" ? <>
        <span>已存在 {result.noteId}</span>
        <button onClick={() => { if (result.noteId) state.openResult(result.noteId); }}>打开</button>
        {duplicateActionAvailable(state) && <button onClick={() => void state.submit(true)}>强制重抓</button>}
      </> : result.kind === "VERIFICATION_REQUIRED"
        ? <div className="vault-error"><p>请在 Ego Browser 完成验证后重试。</p><pre>{result.message}</pre></div>
        : result.kind === "CREATED" ? <span>已入库</span>
        : <span className={result.kind === "FAILED" ? "vault-error" : ""}>{result.message || "采集已结束"}</span>}
    </div>}
    {result?.detail && <details><summary>错误详情</summary><pre>{result.detail}</pre></details>}
  </section>;
}

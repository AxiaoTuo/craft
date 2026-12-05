import { getAgentMcpAddress } from "@/lib/tauri";
import { useEffect, useState } from "react";
import { VaultDialog } from "@/components/vault/VaultControls";
import { copyTextToClipboard } from "@/lib/browserFiles";
import { useShellStore } from "@/store/useShellStore";

export function AgentMcpModal({ close }: { close: () => void }) {
  const [address, setAddress] = useState<string | null | undefined>();
  useEffect(() => {
    let active = true;
    void getAgentMcpAddress().then(
      (url) => { if (active) setAddress(url); },
      () => { if (active) setAddress(null); },
    );
    return () => { active = false; };
  }, []);
  const config = address ? JSON.stringify({ mcpServers: { "xt-craft": { type: "http", url: address } } }, null, 2) : "";
  return (
    <VaultDialog title="知识库 MCP" close={close} wide>
      {address === undefined ? <p role="status">正在检查连接…</p> : address === null ? (
        <p role="alert">本机 MCP 未启动。请重启 XT Craft 后重试。</p>
      ) : (
        <div className="vault-form">
          <p><code>{address}</code></p>
          <pre>{config}</pre>
          <div className="vault-inline">
            <button onClick={() => void copyTextToClipboard(config).then((ok) =>
              useShellStore.getState().showToast(ok ? "已复制 MCP 配置" : "复制失败")
            )}>复制配置</button>
            <button onClick={() => void copyTextToClipboard(address).then((ok) =>
              useShellStore.getState().showToast(ok ? "已复制连接地址" : "复制失败")
            )}>复制地址</button>
          </div>
        </div>
      )}
    </VaultDialog>
  );
}

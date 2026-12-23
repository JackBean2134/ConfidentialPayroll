"use client";

import { EXPLORER_URL } from "@/lib/contract";
import { shortHash } from "@/lib/format";
import { pick, useLang } from "@/lib/i18n";

export interface LogItem {
  id: number;
  time: string;
  kind: "info" | "ok" | "err";
  text: string;
  txHash?: string;
}

export default function ActivityLog({ logs }: { logs: LogItem[] }) {
  const { lang } = useLang();
  return (
    <aside className="card log-card">
      <div className="log-head">
        <h2 className="card-title">
          <span>📜</span>
          {pick(lang, "操作日志", "Activity")}
        </h2>
        <span className="log-count">{logs.length}</span>
      </div>
      {logs.length === 0 ? (
        <div className="log-empty">
          <span className="big">🛰️</span>
          <span>
            {pick(
              lang,
              "还没有操作记录。连接钱包并切换到 BSC 测试网后开始。",
              "No activity yet. Connect your wallet on BSC Testnet to start."
            )}
          </span>
        </div>
      ) : (
        <ul className="log-list">
          {logs.map((l) => (
            <li key={l.id} className={`log-item log-${l.kind}`}>
              <span className="log-dot" />
              <div className="log-main">
                <div className="log-text">{l.text}</div>
                <div className="log-meta">
                  <span>{l.time}</span>
                  {l.txHash && (
                    <a className="tx-link" href={`${EXPLORER_URL}/tx/${l.txHash}`} target="_blank" rel="noreferrer">
                      {shortHash(l.txHash)} ↗
                    </a>
                  )}
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </aside>
  );
}

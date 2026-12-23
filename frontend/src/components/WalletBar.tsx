"use client";

import { useState } from "react";
import type { WalletState } from "@/lib/useWallet";
import { shortAddr } from "@/lib/format";
import { CHAIN_ID } from "@/lib/contract";
import { pick, useLang } from "@/lib/i18n";

type Props = WalletState & { connect: () => void; switchNetwork: () => void };

export default function WalletBar({
  available,
  account,
  chainId,
  connecting,
  stage,
  error,
  connect,
  switchNetwork,
}: Props) {
  const { lang } = useLang();
  const [copied, setCopied] = useState(false);
  const wrongNetwork = account !== null && chainId !== CHAIN_ID;

  async function copyAddress() {
    if (!account) return;
    try {
      await navigator.clipboard.writeText(account);
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    } catch {
      /* ignore */
    }
  }

  return (
    <div className="wallet-bar">
      {error && (
        <span className="wallet-error" title={error}>
          {error}
        </span>
      )}
      {connecting && (
        <span className="wallet-hint">
          {stage === "network"
            ? pick(lang, "请在 MetaMask 中确认切换网络…", "Confirm the network switch in MetaMask…")
            : pick(lang, "请在 MetaMask 弹窗中确认…", "Confirm in the MetaMask popup…")}
        </span>
      )}
      {!account && !connecting ? (
        <button className="btn btn-primary" onClick={connect} disabled={!available}>
          {available ? pick(lang, "连接钱包", "Connect Wallet") : pick(lang, "未检测到钱包", "No wallet detected")}
        </button>
      ) : connecting ? (
        <button className="btn btn-primary" disabled>
          <span className="spin" />
          {pick(lang, "连接中…", "Connecting…")}
        </button>
      ) : wrongNetwork ? (
        <button className="btn btn-warn" onClick={switchNetwork}>
          {pick(lang, "⚠️ 切换到 BSC 测试网 (97)", "⚠️ Switch to BSC Testnet (97)")}
        </button>
      ) : (
        <button className="wallet-pill" onClick={copyAddress} title={account ?? undefined}>
          <span className="dot dot-ok" />
          {shortAddr(account)} · BSC Testnet
          {copied ? (
            <span className="copied">{pick(lang, "已复制", "Copied")}</span>
          ) : (
            <span style={{ opacity: 0.5, fontFamily: "var(--sans)", fontSize: 11 }}>{pick(lang, "复制", "copy")}</span>
          )}
        </button>
      )}
    </div>
  );
}

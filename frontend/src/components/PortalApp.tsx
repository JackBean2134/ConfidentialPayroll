"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import type { Hex } from "viem";
import { createPublicClient, http, toHex } from "viem";
import { bscTestnet } from "viem/chains";
import {
  AGENT_ADDRESS,
  CHAIN_ID,
  CONTRACT_ABI,
  CONTRACT_ADDRESS,
  EXPLORER_URL,
  RPC_URL,
  ZERO_ADDRESS,
  isZeroHandle,
} from "@/lib/contract";
import { createZamaContext, type ZamaContext } from "@/lib/zama";
import { useWallet } from "@/lib/useWallet";
import { errorMessage, shortAddr, shortHash } from "@/lib/format";
import { LangProvider, LangSwitch, pick, useLang } from "@/lib/i18n";
import WalletBar from "@/components/WalletBar";
import EmployerPanel, { type ChainInfo } from "@/components/EmployerPanel";
import EmployeePanel from "@/components/EmployeePanel";
import AuditorPanel from "@/components/AuditorPanel";
import AgentPanel from "@/components/AgentPanel";
import ActivityLog, { type LogItem } from "@/components/ActivityLog";

const readClient = createPublicClient({ chain: bscTestnet, transport: http(RPC_URL) });

export type PortalMode = "landing" | "employer" | "employee" | "auditor";
type Role = "employer" | "employee" | "auditor" | "guest";

const SESSION_KEY = "cp-session";
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;

interface PortalSession {
  address: string;
  portal: string;
  expiresAt: number;
}

function readSession(): PortalSession | null {
  try {
    const raw = window.sessionStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const s = JSON.parse(raw) as PortalSession;
    if (!s?.address || !s?.portal || typeof s.expiresAt !== "number") return null;
    if (s.expiresAt < Date.now()) return null;
    return s;
  } catch {
    return null;
  }
}

const PORTALS: {
  key: Exclude<PortalMode, "landing">;
  icon: string;
  zh: string;
  en: string;
  descZh: string;
  descEn: string;
  pointsZh: string[];
  pointsEn: string[];
}[] = [
  {
    key: "employer",
    icon: "🏢",
    zh: "雇主后台",
    en: "Employer console",
    descZh: "财务 / HR 用：加密充值资金池、加密设置员工每期薪资、在密文上发薪、管理审计员；顶部还有 AI Agent 面板，用一句自然语言触发批量发薪 / 合规扫描 / 审计报告。",
    descEn: "For finance / HR: fund the encrypted pool, set encrypted per-period salaries, run payroll on ciphertext, and manage the auditor — plus an AI Agent panel that turns one natural-language sentence into batch payroll, compliance scans or an audit report.",
    pointsZh: ["🤖 AI Agent：自然语言发薪 / 合规扫描 / 审计报告", "加密充值 fund · 加密设薪 setEmployeeSalary", "密文发薪 paySalary（Agent 经 PayrollAgent 自动结算）", "设置审计员并披露资金池"],
    pointsEn: ["🤖 AI Agent: NL payroll / compliance scan / audit report", "Encrypted fund · setEmployeeSalary", "Pay on ciphertext (Agent settles via PayrollAgent)", "Set auditor & disclose pool"],
  },
  {
    key: "employee",
    icon: "👷",
    zh: "员工门户",
    en: "Employee portal",
    descZh: "员工用：解密查看自己的加密工资、领取待领薪资、把当前薪资快照选择性披露给审计员或放贷方；也可以用自然语言问 AI Agent「我的每期薪资是多少 / 我待领多少钱」。",
    descEn: "For employees: decrypt your encrypted payroll, claim what you're owed, selectively disclose a snapshot to an auditor or lender — and ask the AI Agent in natural language (\"What is my salary per period?\", \"How much can I claim?\").",
    pointsZh: ["🤖 AI Agent：自然语言查询密文薪资", "解密我的每期薪资 / 待领 / 已领", "领取 claim()", "选择性披露 discloseTo()"],
    pointsEn: ["🤖 AI Agent: query encrypted payroll in NL", "Decrypt my salary / claimable / withdrawn", "Claim (claim())", "Selective disclosure (discloseTo())"],
  },
  {
    key: "auditor",
    icon: "🧾",
    zh: "审计员门户",
    en: "Auditor portal",
    descZh: "审计 / 监管 / 放贷方用：只读查看被明确披露的薪资快照和资金池快照，未授权时会被链上 ACL 拒绝。",
    descEn: "For auditors / regulators / lenders: read-only access to payroll and pool snapshots that were explicitly disclosed; anything else is rejected by the on-chain ACL.",
    pointsZh: ["查看员工的披露快照", "查看资金池快照", "未授权 → NotEntitled"],
    pointsEn: ["View an employee's disclosed snapshot", "View the pool snapshot", "Undisclosed → NotEntitled"],
  },
];

const GUIDE: Record<Exclude<PortalMode, "landing">, { zh: string[]; en: string[] }> = {
  employer: {
    zh: [
      "🤖 AI Agent：点「查看公开合规标志」→ 看每位员工的 public decrypt 发薪结果",
      "🤖 AI Agent：点「生成审计报告」→ 得到自然语言报告 → 「把报告哈希锚定上链」",
      "🤖 AI Agent：点「为所有员工发工资」（或输入「pay 0x员工地址」）→ 钱包确认 → 自动结算 tx",
      "加密充值 fund · 加密设薪 setEmployeeSalary · 发薪 paySalary",
      "设置审计员 → 把资金池披露给审计员",
    ],
    en: [
      "🤖 AI Agent: click \"Check compliance flags\" → public-decrypt each employee's last-pay result",
      "🤖 AI Agent: click \"Generate audit report\" → natural-language report → \"Anchor report hash on-chain\"",
      "🤖 AI Agent: click \"Run payroll for all employees\" (or type \"pay 0x…\") → confirm in wallet → settlement tx",
      "Encrypted fund · setEmployeeSalary · paySalary",
      "Set auditor → disclose pool to the auditor",
    ],
  },
  employee: {
    zh: [
      "🤖 AI Agent：点「我的每期薪资是多少」/「我待领多少钱」→ 用你的钱包解密并直接作答",
      "解密查看自己的每期薪资 / 待领 / 已领",
      "「把当前薪资快照披露给对方」",
      "领取 claim → 看本次领取与已领累计",
    ],
    en: [
      "🤖 AI Agent: click \"What is my salary per period?\" / \"How much can I claim?\" → decrypted with your wallet and answered",
      "Decrypt my salary / claimable / withdrawn",
      "Disclose the current payroll snapshot to the auditor",
      "Claim → see this claim and the cumulative total",
    ],
  },
  auditor: {
    zh: ["披露前尝试解密 → 被 ACL 拒绝（NotEntitled）", "披露后可解密每期薪资快照和资金池"],
    en: ["Decrypt before disclosure → rejected by ACL (NotEntitled)", "After disclosure, decrypt the salary snapshot and the pool"],
  },
};

function portalMeta(key: Exclude<PortalMode, "landing">) {
  return PORTALS.find((p) => p.key === key)!;
}

export default function PortalApp({ mode }: { mode: PortalMode }) {
  return (
    <LangProvider>
      <PortalContent mode={mode} />
    </LangProvider>
  );
}

function PortalContent({ mode }: { mode: PortalMode }) {
  const { lang } = useLang();
  const wallet = useWallet();
  const [ctx, setCtx] = useState<ZamaContext | null>(null);
  const [logs, setLogs] = useState<LogItem[]>([]);
  const [info, setInfo] = useState<ChainInfo | null>(null);
  const [infoError, setInfoError] = useState<string | null>(null);
  const [isEmployeeOnChain, setIsEmployeeOnChain] = useState<boolean | null>(null);
  const [session, setSession] = useState<PortalSession | null>(null);
  const [signing, setSigning] = useState(false);
  const [gateError, setGateError] = useState<string | null>(null);

  useEffect(() => {
    setSession(readSession());
    setGateError(null);
  }, [mode]);

  const log = useCallback(
    (text: string, kind: "info" | "ok" | "err" = "info", txHash?: string) => {
      setLogs((prev) =>
        [
          {
            id: Date.now() + Math.random(),
            time: new Date().toLocaleTimeString(lang === "zh" ? "zh-CN" : "en-GB", { hour12: false }),
            kind,
            text,
            txHash,
          },
          ...prev,
        ].slice(0, 80)
      );
    },
    [lang]
  );

  const account = wallet.account;

  const loadInfo = useCallback(async () => {
    try {
      const empPromise = account
        ? readClient.readContract({
            address: CONTRACT_ADDRESS,
            abi: CONTRACT_ABI,
            functionName: "isEmployee",
            args: [account],
          })
        : Promise.resolve(null);
      const [employer, auditor, employeesCount, poolHandle, emp] = await Promise.all([
        readClient.readContract({ address: CONTRACT_ADDRESS, abi: CONTRACT_ABI, functionName: "employer" }),
        readClient.readContract({ address: CONTRACT_ADDRESS, abi: CONTRACT_ABI, functionName: "auditor" }),
        readClient.readContract({ address: CONTRACT_ADDRESS, abi: CONTRACT_ABI, functionName: "employeesCount" }),
        readClient.readContract({ address: CONTRACT_ADDRESS, abi: CONTRACT_ABI, functionName: "pool" }),
        empPromise,
      ]);
      setInfo({ employer, auditor, employeesCount, poolHandle });
      setIsEmployeeOnChain(emp);
      setInfoError(null);
    } catch (e) {
      setInfoError(errorMessage(e));
    }
  }, [account]);

  useEffect(() => {
    loadInfo();
    const timer = setInterval(loadInfo, 15000);
    return () => clearInterval(timer);
  }, [loadInfo]);

  // 钱包 + 网络就绪后创建 Zama SDK 上下文（账户/链变化时重建）
  useEffect(() => {
    if (!wallet.account || wallet.chainId !== CHAIN_ID || !wallet.ethereum) {
      setCtx(null);
      return;
    }
    let created: ZamaContext | null = null;
    try {
      created = createZamaContext(wallet.ethereum, wallet.account);
      setCtx(created);
    } catch (e) {
      console.error(e);
      setCtx(null);
      log(pick(lang, `初始化 Zama SDK 失败：${errorMessage(e)}`, `Failed to initialize Zama SDK: ${errorMessage(e)}`), "err");
    }
    return () => {
      try {
        created?.sdk.terminate();
      } catch {
        /* ignore */
      }
    };
  }, [wallet.account, wallet.chainId, wallet.ethereum, log, lang]);

  const role = useMemo<Role | null>(() => {
    if (!wallet.account || !info) return null;
    const acc = wallet.account.toLowerCase();
    if (info.employer.toLowerCase() === acc) return "employer";
    if (info.auditor.toLowerCase() !== ZERO_ADDRESS && info.auditor.toLowerCase() === acc) return "auditor";
    if (isEmployeeOnChain) return "employee";
    return "guest";
  }, [wallet.account, info, isEmployeeOnChain]);

  const ready = !!ctx && !!wallet.account && wallet.chainId === CHAIN_ID;

  /** 签名会话：地址一致 + 入口一致 + 未过期 */
  const verified =
    !!session &&
    !!wallet.account &&
    session.portal === mode &&
    session.address.toLowerCase() === wallet.account.toLowerCase() &&
    session.expiresAt > Date.now();

  async function onSignIn() {
    const eth = wallet.ethereum;
    if (!eth || !wallet.account) return;
    setSigning(true);
    setGateError(null);
    try {
      const nonceBytes = new Uint8Array(16);
      crypto.getRandomValues(nonceBytes);
      const nonce = toHex(nonceBytes);
      const now = Date.now();
      const issuedAt = new Date(now).toISOString();
      const expiresAt = new Date(now + SESSION_TTL_MS).toISOString();
      const origin = window.location.origin;
      const message = [
        `${origin} wants you to sign in with your Ethereum account:`,
        wallet.account,
        "",
        `Sign in to the ConfidentialPayroll ${mode} portal.`,
        "This signature only proves you control this wallet — it is free and sends no transaction.",
        "",
        `URI: ${origin}`,
        "Version: 1",
        `Chain ID: ${CHAIN_ID}`,
        `Nonce: ${nonce}`,
        `Issued At: ${issuedAt}`,
        `Expiration Time: ${expiresAt}`,
      ].join("\n");
      const signature = (await eth.request({
        method: "personal_sign",
        params: [toHex(message), wallet.account],
      })) as Hex;
      const ok = await readClient.verifyMessage({ address: wallet.account, message, signature });
      if (!ok) throw new Error(pick(lang, "签名校验失败：签名与当前地址不匹配", "Signature verification failed: it does not match this address"));
      const s: PortalSession = { address: wallet.account, portal: mode, expiresAt: now + SESSION_TTL_MS };
      window.sessionStorage.setItem(SESSION_KEY, JSON.stringify(s));
      setSession(s);
      log(pick(lang, `✅ 钱包签名验证通过：${shortAddr(wallet.account)}`, `✅ Wallet signature verified: ${shortAddr(wallet.account)}`), "ok");
    } catch (e) {
      const code = (e as { code?: number })?.code;
      if (code === 4001) setGateError(pick(lang, "已在钱包中取消签名", "Signature request rejected in wallet"));
      else if (code === -32002) setGateError(pick(lang, "MetaMask 里已有待处理的请求，请先打开扩展处理", "A MetaMask request is already pending — open the extension first"));
      else setGateError(errorMessage(e));
    } finally {
      setSigning(false);
    }
  }

  function onLock() {
    try {
      window.sessionStorage.removeItem(SESSION_KEY);
    } catch {
      /* ignore */
    }
    setSession(null);
    setGateError(null);
    log(pick(lang, "已锁定：清除签名会话", "Locked: signing session cleared"), "info");
  }

  const roleLabel = (r: Role) =>
    r === "employer"
      ? pick(lang, "雇主 Employer", "Employer")
      : r === "auditor"
        ? pick(lang, "审计员 Auditor", "Auditor")
        : r === "employee"
          ? pick(lang, "员工 Employee", "Employee")
          : pick(lang, "未登记访客 Visitor", "Unregistered visitor");

  const needLabel = (key: Exclude<PortalMode, "landing">) =>
    key === "employer"
      ? pick(lang, "需要雇主钱包", "requires the employer wallet")
      : key === "employee"
        ? pick(lang, "需要已登记员工钱包", "requires a registered employee wallet")
        : pick(lang, "需要审计员钱包", "requires the auditor wallet");

  const needShort = (key: Exclude<PortalMode, "landing">) =>
    key === "employer"
      ? pick(lang, "雇主", "the employer")
      : key === "employee"
        ? pick(lang, "已登记员工", "registered employees")
        : pick(lang, "审计员", "the auditor");

  const connectingText =
    wallet.stage === "network"
      ? pick(lang, "请在 MetaMask 中确认切换网络…", "Confirm the network switch in MetaMask…")
      : pick(lang, "请在 MetaMask 弹窗中确认连接…", "Confirm the connection in the MetaMask popup…");

  const connectNotice = (
    <section className="card notice">
      <span className="notice-icon">👋</span>
      <div className="notice-body">
        <h2 className="card-title">
          {wallet.connecting ? pick(lang, "等待钱包确认…", "Waiting for wallet confirmation…") : pick(lang, "连接钱包开始", "Connect your wallet to start")}
        </h2>
        <p>
          {wallet.connecting
            ? connectingText
            : pick(
                lang,
                "连接 MetaMask 并切换到 BSC 测试网（chainId 97）。演示需要 3 个角色钱包：雇主（部署者）、员工、审计员。",
                "Connect MetaMask and switch to BSC Testnet (chainId 97). The demo uses three wallets: employer (deployer), employee and auditor."
              )}
        </p>
        {wallet.error && <p className="err-text">{wallet.error}</p>}
      </div>
      <button className="btn btn-primary" onClick={wallet.connect} disabled={wallet.connecting || !wallet.available}>
        {wallet.connecting && <span className="spin" />}
        {wallet.connecting
          ? pick(lang, "连接中…", "Connecting…")
          : wallet.available
            ? pick(lang, "连接钱包", "Connect Wallet")
            : pick(lang, "未检测到钱包", "No wallet detected")}
      </button>
    </section>
  );

  const wrongNetworkNotice = wallet.account && wallet.chainId !== CHAIN_ID && (
    <section className="card notice">
      <span className="notice-icon">⚠️</span>
      <div className="notice-body">
        <h2 className="card-title">
          {pick(lang, `网络不对（当前 chainId ${wallet.chainId}）`, `Wrong network (chainId ${wallet.chainId})`)}
        </h2>
        <p>{pick(lang, "请切换到 BSC 测试网（97）后再操作。", "Please switch to BSC Testnet (97) before continuing.")}</p>
        {wallet.error && <p className="err-text">{wallet.error}</p>}
      </div>
      <button className="btn btn-warn" onClick={wallet.switchNetwork}>
        {pick(lang, "切换到 BSC 测试网 (97)", "Switch to BSC Testnet (97)")}
      </button>
    </section>
  );

  const sdkLoadingNotice = wallet.account && wallet.chainId === CHAIN_ID && !ctx && (
    <section className="card notice">
      <span className="notice-icon">⏳</span>
      <div className="notice-body">
        <h2 className="card-title">{pick(lang, "正在初始化 Zama SDK…", "Initializing Zama SDK…")}</h2>
        <p>{pick(lang, "首次连接会在浏览器里准备加密环境，请稍候。", "Preparing the encryption environment in your browser — one moment.")}</p>
      </div>
    </section>
  );

  const header = (
    <header className="topbar">
      <div className="topbar-inner">
        <div className="brand">
          <Link href="/" className="brand" style={{ textDecoration: "none", color: "inherit" }}>
            <div className="brand-mark">CP</div>
            <div>
              <div className="brand-name">ConfidentialPayroll</div>
              <div className="brand-sub">Zama FHEVM · BNB Chain Testnet (97)</div>
            </div>
          </Link>
        </div>
        {mode !== "landing" && (
          <div className="portal-nav">
            <Link href="/" className="back-link">
              ← {pick(lang, "全部入口", "All portals")}
            </Link>
            <span className="portal-tag">
              {portalMeta(mode).icon} {pick(lang, portalMeta(mode).zh, portalMeta(mode).en)}
            </span>
          </div>
        )}
        <div className="top-right">
          <LangSwitch />
          <WalletBar {...wallet} />
        </div>
      </div>
    </header>
  );

  const footer = (
    <footer className="footer">
      ConfidentialPayroll · Zama FHEVM BSC Testnet ·{" "}
      <a href={`${EXPLORER_URL}/address/${CONTRACT_ADDRESS}`} target="_blank" rel="noreferrer">
        <code>{CONTRACT_ADDRESS}</code>
      </a>{" "}
      · AI Agent{" "}
      <a href={`${EXPLORER_URL}/address/${AGENT_ADDRESS}`} target="_blank" rel="noreferrer">
        <code>{AGENT_ADDRESS}</code>
      </a>
    </footer>
  );

  /* ------------------------------ landing ------------------------------ */
  if (mode === "landing") {
    return (
      <div>
        {header}
        <main className="app">
          <section className="hero">
            <h1>
              {lang === "zh" ? (
                <>
                  机密薪资单：<span className="accent">链上只有密文</span>，只有授权方能解密
                </>
              ) : (
                <>
                  Confidential payroll: <span className="accent">ciphertext on-chain</span>, decryptable only by authorized parties
                </>
              )}
            </h1>
            <p className="lede">
              {pick(
                lang,
                "工资、资金池、待领余额、已领累计全部以 euint64 加密存储；发薪时的「池子够不够」用 FHE.ge + FHE.select 在密文上完成；员工可用 discloseTo 把当前句柄快照选择性披露给审计员或放贷方。其上叠加 AI Agent 层（PayrollAgent）：自然语言 → 自动读取公开合规标志、触发批量发薪、生成自然语言审计报告并把报告哈希锚定上链。",
                "Salaries, the funding pool, claimable balances and cumulative withdrawals are all stored as encrypted euint64 values. Whether the pool covers a salary is evaluated on ciphertext with FHE.ge + FHE.select; employees can selectively disclose a snapshot of the handles to an auditor or lender via discloseTo. On top sits an AI Agent layer (PayrollAgent): natural language → read public compliance flags, trigger batch payroll, generate a natural-language audit report and anchor its hash on-chain."
              )}
            </p>

            <div className="stats">
              <div className="stat">
                <div className="k">{pick(lang, "合约 Contract", "Contract")}</div>
                <div className="v">
                  <a href={`${EXPLORER_URL}/address/${CONTRACT_ADDRESS}`} target="_blank" rel="noreferrer" title={CONTRACT_ADDRESS}>
                    {shortAddr(CONTRACT_ADDRESS, 8, 6)} ↗
                  </a>
                </div>
              </div>
              <div className="stat">
                <div className="k">{pick(lang, "已登记员工 Employees", "Employees")}</div>
                <div className="v">{info ? String(info.employeesCount) : "…"}</div>
              </div>
              <div className="stat">
                <div className="k">{pick(lang, "审计员 Auditor", "Auditor")}</div>
                <div className="v" title={info?.auditor}>
                  {info
                    ? info.auditor.toLowerCase() === ZERO_ADDRESS
                      ? pick(lang, "未设置", "not set")
                      : shortAddr(info.auditor)
                    : "…"}
                </div>
              </div>
              <div className="stat">
                <div className="k">{pick(lang, "AI Agent · PayrollAgent", "AI Agent · PayrollAgent")}</div>
                <div className="v">
                  <a href={`${EXPLORER_URL}/address/${AGENT_ADDRESS}`} target="_blank" rel="noreferrer" title={AGENT_ADDRESS}>
                    {shortAddr(AGENT_ADDRESS, 8, 6)} ↗
                  </a>
                </div>
              </div>
              <div className="stat">
                <div className="k">{pick(lang, "资金池句柄 Pool handle", "Pool handle")}</div>
                <div className="v" title={info?.poolHandle}>
                  {info ? (isZeroHandle(info.poolHandle) ? pick(lang, "未充值", "not funded") : shortHash(info.poolHandle)) : "…"}
                </div>
              </div>
            </div>
            {infoError && (
              <p className="err-text">
                {pick(lang, "读取链上信息失败：", "Failed to read on-chain data: ")}
                {infoError}
              </p>
            )}
          </section>

          {!wallet.account && connectNotice}
          {wrongNetworkNotice}

          <section>
            <div className="section-head">
              <h2>{pick(lang, "选择你的入口", "Choose your portal")}</h2>
              <p>
                {role
                  ? pick(lang, `已连接钱包：${roleLabel(role)}`, `Connected wallet: ${roleLabel(role)}`)
                  : pick(lang, "三个入口对应三类角色，连接钱包后会自动标出你的入口", "Three portals for three roles — connect a wallet and yours gets highlighted")}
              </p>
            </div>
            <div className="portals">
              {PORTALS.map((p) => {
                const isCurrent = role === p.key;
                return (
                  <div key={p.key} className={`portal-card ${isCurrent ? "current" : ""}`}>
                    {isCurrent ? (
                      <span className="badge badge-ok portal-match">
                        ● {pick(lang, "当前钱包匹配", "matches your wallet")}
                      </span>
                    ) : wallet.account && role ? (
                      <span className="badge badge-muted portal-match">🔒 {needLabel(p.key)}</span>
                    ) : null}
                    <div className="portal-icon">{p.icon}</div>
                    <h3 className="portal-name">{pick(lang, p.zh, p.en)}</h3>
                    <p className="portal-desc">{pick(lang, p.descZh, p.descEn)}</p>
                    <ul className="portal-list">
                      {(lang === "zh" ? p.pointsZh : p.pointsEn).map((pt) => (
                        <li key={pt}>{pt}</li>
                      ))}
                    </ul>
                    <Link href={`/${p.key}`} className={`btn ${isCurrent ? "btn-primary" : ""} portal-cta`}>
                      {pick(lang, `进入${p.zh} →`, `Open ${p.en} →`)}
                    </Link>
                  </div>
                );
              })}
            </div>
          </section>

          <section className="card">
            <h2 className="card-title">🧩 {pick(lang, "为什么分成三个入口？", "Why three separate portals?")}</h2>
            <p className="hint" style={{ fontSize: 13.5, marginTop: 10 }}>
              {pick(
                lang,
                "真实薪资产品里，雇主（财务 / HR 后台）、员工（自助门户）和审计员（只读审计访问）本来就是三套不同的界面和权限边界，不会挤在同一个页面里互相看到对方的操作按钮。这里三个入口共用同一份链上 ConfidentialPayroll 合约：谁能解密、谁能发薪、谁能领取，全部由合约里的 FHE ACL 和角色校验决定，而不是靠前端藏按钮——前端分入口只是把这套真实分工呈现出来。",
                "In a real payroll product, the employer (finance / HR console), employees (self-service portal) and auditors (read-only audit access) are separate surfaces with separate permission boundaries — they do not share one screen full of each other's buttons. Here all three portals talk to the same on-chain ConfidentialPayroll contract: who can decrypt, who can pay and who can claim is enforced by the contract's FHE ACL and role checks, not by hiding buttons in the UI. Splitting the front end simply mirrors that real-world separation."
              )}
            </p>
          </section>

          <details className="card guide">
            <summary>
              <span>🧪 {pick(lang, "演示顺序（建议用 3 个钱包轮流切换）", "Demo walkthrough (switch between 3 wallets)")}</span>
              <span className="chev">▾</span>
            </summary>
            <div className="guide-grid">
              {PORTALS.map((p) => (
                <div className="guide-item" key={p.key}>
                  <div className="who">
                    {p.icon} {pick(lang, p.zh, p.en)}
                  </div>
                  <ol>
                    {(lang === "zh" ? GUIDE[p.key].zh : GUIDE[p.key].en).map((s) => (
                      <li key={s}>{s}</li>
                    ))}
                  </ol>
                </div>
              ))}
            </div>
            <p className="guide-foot">
              {pick(
                lang,
                "测试身份（私钥在仓库 .env，仅供演示）：employee 0xeddab3Af…4CD5d44；auditor 0x227a462F…93AB67b。",
                "Demo identities (private keys in .env, testnet only): employee 0xeddab3Af…4CD5d44; auditor 0x227a462F…93AB67b."
              )}
            </p>
          </details>
        </main>
        {footer}
      </div>
    );
  }

  /* ------------------------------ portal (gated) ------------------------------ */
  const meta = portalMeta(mode);

  // 进入条件：连接钱包 → 切到 BSC 测试网 → 链上角色与入口匹配 → 钱包签名证明地址归属
  let gate: "connect" | "network" | "checking" | "denied" | "signin" | "granted";
  if (!wallet.account) gate = "connect";
  else if (wallet.chainId !== CHAIN_ID) gate = "network";
  else if (!info || role === null) gate = "checking";
  else if (role !== mode) gate = "denied";
  else if (!verified) gate = "signin";
  else gate = "granted";

  const guide = GUIDE[mode];
  const backBtn = (
    <Link href="/" className="btn" style={{ textDecoration: "none" }}>
      ← {pick(lang, "返回首页", "Back to home")}
    </Link>
  );

  const gateCard =
    gate === "connect" ? (
      <div className="gate-wrap">
        <section className="card gate-card">
          <div className="gate-icon">{meta.icon}</div>
          <h2>{pick(lang, `进入「${meta.zh}」需要先验证钱包`, `Sign in to open the ${meta.en}`)}</h2>
          <p>
            {pick(
              lang,
              `这个入口仅限${needShort(mode)}使用：先连接钱包并对一条登录消息签名，证明你是该地址的持有者；链上角色校验通过后才会显示面板。`,
              `This portal is restricted to ${needShort(mode)}: connect your wallet, sign a login message to prove you control the address, and the on-chain role check decides whether the panel is shown.`
            )}
          </p>
          {wallet.error && <p className="err-text">{wallet.error}</p>}
          {wallet.connecting && <p className="hint">{connectingText}</p>}
          <div className="gate-actions">
            <button className="btn btn-primary" onClick={wallet.connect} disabled={wallet.connecting || !wallet.available}>
              {wallet.connecting && <span className="spin" />}
              {wallet.connecting
                ? pick(lang, "连接中…", "Connecting…")
                : wallet.available
                  ? pick(lang, "连接钱包", "Connect Wallet")
                  : pick(lang, "未检测到钱包", "No wallet detected")}
            </button>
            {backBtn}
          </div>
        </section>
      </div>
    ) : gate === "network" ? (
      <div className="gate-wrap">
        <section className="card gate-card">
          <div className="gate-icon">⚠️</div>
          <h2>{pick(lang, `网络不对（当前 chainId ${wallet.chainId}）`, `Wrong network (chainId ${wallet.chainId})`)}</h2>
          <p>{pick(lang, "请切换到 BSC 测试网（97）后再继续。", "Please switch to BSC Testnet (97) before continuing.")}</p>
          {wallet.error && <p className="err-text">{wallet.error}</p>}
          <div className="gate-actions">
            <button className="btn btn-warn" onClick={wallet.switchNetwork}>
              {pick(lang, "切换到 BSC 测试网 (97)", "Switch to BSC Testnet (97)")}
            </button>
            {backBtn}
          </div>
        </section>
      </div>
    ) : gate === "checking" ? (
      <div className="gate-wrap">
        <section className="card gate-card">
          <div className="gate-icon">⏳</div>
          <h2>{pick(lang, "正在校验链上角色…", "Checking your on-chain role…")}</h2>
          <p>
            {pick(
              lang,
              "正在读取合约的 employer() / auditor() / isEmployee()，判断这个钱包能不能进入本入口。",
              "Reading employer() / auditor() / isEmployee() from the contract to decide whether this wallet may enter."
            )}
          </p>
        </section>
      </div>
    ) : gate === "denied" ? (
      <div className="gate-wrap">
        <section className="card gate-card denied">
          <div className="gate-icon denied">🔒</div>
          <h2>
            {pick(lang, `403 · 「${meta.zh}」仅限${needShort(mode)}`, `403 · The ${meta.en} is restricted to ${needShort(mode)}`)}
          </h2>
          <p>
            {pick(lang, "当前钱包在合约里的身份是：", "This wallet's role in the contract is: ")}
            <strong>{role ? roleLabel(role) : "—"}</strong>
            {" · "}
            <code className="addr">{wallet.account}</code>
          </p>
          {mode === "auditor" && info && info.auditor.toLowerCase() === ZERO_ADDRESS && (
            <p>
              {pick(
                lang,
                "链上还没有设置审计员（auditor = 0x0）：需要雇主先在雇主后台调用 setAuditor。",
                "No auditor is set on-chain yet (auditor = 0x0): the employer must call setAuditor from the employer console first."
              )}
            </p>
          )}
          <p>
            {pick(
              lang,
              "权限由合约在链上校验（employer() / auditor() / isEmployee() 与 FHE ACL）：即使绕过前端，未授权地址的写交易和解密请求同样会被链上拒绝。",
              "Access is enforced on-chain by the contract (employer() / auditor() / isEmployee() and the FHE ACL): even if the UI is bypassed, writes and decryption requests from unauthorized addresses are rejected on-chain."
            )}
          </p>
          <div className="gate-actions">
            {role && role !== "guest" && (
              <Link href={`/${role}`} className="btn btn-primary" style={{ textDecoration: "none" }}>
                {pick(lang, "前往我的入口 →", "Go to my portal →")}（{roleLabel(role)}）
              </Link>
            )}
            <button className="btn" onClick={() => loadInfo()}>
              {pick(lang, "重新检查", "Re-check")}
            </button>
            {backBtn}
          </div>
          <p className="hint">{pick(lang, "在 MetaMask 里切换账户后，本页会自动重新校验。", "Switch accounts in MetaMask and this page re-checks automatically.")}</p>
        </section>
      </div>
    ) : gate === "signin" ? (
      <div className="gate-wrap">
        <section className="card gate-card">
          <div className="gate-icon">✍️</div>
          <h2>{pick(lang, `签名验证你是${needShort(mode)}`, `Sign in to prove you are ${needShort(mode)}`)}</h2>
          <p>
            {pick(
              lang,
              "链上角色校验已通过。最后一步：用当前钱包对一条登录消息签名（personal_sign，不消耗 gas、不发交易），证明你持有该地址的私钥。签名会话有效期 8 小时，仅保存在当前标签页。",
              "The on-chain role check passed. Last step: sign a login message with your wallet (personal_sign — free, no transaction) to prove you control this address. The session lasts 8 hours and is kept in this browser tab only."
            )}
          </p>
          <p>
            <code className="addr">{wallet.account}</code>
          </p>
          {gateError && <p className="err-text">{gateError}</p>}
          <div className="gate-actions">
            <button className="btn btn-primary" onClick={onSignIn} disabled={signing}>
              {signing && <span className="spin" />}
              {signing ? pick(lang, "请在 MetaMask 中签名…", "Sign in MetaMask…") : pick(lang, "签名并进入", "Sign & enter")}
            </button>
            {backBtn}
          </div>
        </section>
      </div>
    ) : null;

  return (
    <div>
      {header}
      <main className="app">
        <section className="portal-hero">
          <div className="portal-icon">{meta.icon}</div>
          <div>
            <h1>{pick(lang, meta.zh, meta.en)}</h1>
            <p>{pick(lang, meta.descZh, meta.descEn)}</p>
          </div>
          {gate === "granted" && (
            <div className="portal-verified">
              <span className="badge badge-ok">
                ✓ {pick(lang, "已验证", "Verified")} · {roleLabel(mode)}
              </span>
              <button
                className="btn btn-sm"
                onClick={onLock}
                title={pick(lang, "清除本次签名会话", "Clear this signing session")}
              >
                {pick(lang, "锁定", "Lock")}
              </button>
            </div>
          )}
        </section>

        {gateCard}

        {gate === "granted" && wallet.account && (
          <>
            <div className="workspace">
              <div className="workspace-main">
                {!ctx
                  ? sdkLoadingNotice
                  : (
                    <>
                      {mode === "employer" && (
                        <>
                          <section className="card panel">
                            <AgentPanel ctx={ctx} account={wallet.account} role="employer" log={log} onChainChanged={loadInfo} />
                          </section>
                          <section className="card panel">
                            <EmployerPanel
                              ctx={ctx}
                              account={wallet.account}
                              isOwner={role === "employer"}
                              info={info}
                              log={log}
                              onChainChanged={loadInfo}
                            />
                          </section>
                        </>
                      )}
                      {mode === "employee" && (
                        <>
                          <section className="card panel">
                            <AgentPanel ctx={ctx} account={wallet.account} role="employee" log={log} onChainChanged={loadInfo} />
                          </section>
                          <EmployeePanel ctx={ctx} account={wallet.account} log={log} onChainChanged={loadInfo} />
                        </>
                      )}
                      {mode === "auditor" && (
                        <AuditorPanel ctx={ctx} account={wallet.account} isAuditor={role === "auditor"} log={log} />
                      )}
                    </>
                  )}
              </div>
              <ActivityLog logs={logs} />
            </div>

            <details className="card guide">
              <summary>
                <span>
                  🧪 {pick(lang, `${meta.zh}演示顺序`, `${meta.en} walkthrough`)}
                </span>
                <span className="chev">▾</span>
              </summary>
              <ol className="guide-steps">
                {(lang === "zh" ? guide.zh : guide.en).map((s) => (
                  <li key={s}>{s}</li>
                ))}
              </ol>
              <p className="guide-foot">
                {pick(
                  lang,
                  "测试身份（私钥在仓库 .env，仅供演示）：employee 0xeddab3Af…4CD5d44；auditor 0x227a462F…93AB67b。",
                  "Demo identities (private keys in .env, testnet only): employee 0xeddab3Af…4CD5d44; auditor 0x227a462F…93AB67b."
                )}
              </p>
            </details>
          </>
        )}
      </main>
      {footer}
    </div>
  );
}
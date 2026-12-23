"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import type { Address, Hex } from "viem";
import { AGENT_ADDRESS, EXPLORER_URL } from "@/lib/contract";
import type { ZamaContext } from "@/lib/zama";
import { errorMessage, formatTokenAmount, shortAddr, shortHash } from "@/lib/format";
import { pick, useLang } from "@/lib/i18n";
import {
  SAMPLE_COMMANDS,
  describeComplianceRow,
  planFromMessage,
  type AgentIntent,
  type AgentPlan,
  type AgentRole,
  type AuditReport,
  type ComplianceRow,
} from "@/lib/agent";
import {
  anchorAuditReport,
  generateAuditReport,
  readAgentPolicy,
  readEmployeeSnapshot,
  runPayrollViaAgent,
  scanCompliance,
  type AgentPolicy,
  type EmployeeSnapshot,
  type PayrollBatchResult,
} from "@/lib/agentRuntime";

type LogKind = "info" | "ok" | "err";

type AgentResult =
  | { kind: "payroll"; targets: Address[]; batches: PayrollBatchResult[] }
  | { kind: "compliance"; rows: ComplianceRow[] }
  | { kind: "report"; report: AuditReport }
  | { kind: "employee"; snapshot: EmployeeSnapshot; which: AgentIntent };

interface AgentMsg {
  id: number;
  who: "user" | "agent";
  text: string;
  plan?: AgentPlan;
  result?: AgentResult;
  error?: string;
  pending?: boolean;
}

interface Props {
  ctx: ZamaContext;
  account: Address;
  role: AgentRole;
  log: (text: string, kind?: LogKind, txHash?: string) => void;
  onChainChanged?: () => void;
}

function TxLink({ hash }: { hash: Hex }) {
  return (
    <a className="tx-link" href={`${EXPLORER_URL}/tx/${hash}`} target="_blank" rel="noreferrer">
      {shortHash(hash)} ↗
    </a>
  );
}

export default function AgentPanel({ ctx, account, role, log, onChainChanged }: Props) {
  const { lang } = useLang();
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [messages, setMessages] = useState<AgentMsg[]>([]);
  const [policy, setPolicy] = useState<AgentPolicy | null>(null);
  const [anchors, setAnchors] = useState<Record<number, { txHash: Hex; reportId: number; reportHash: Hex }>>({});
  const nextId = useRef(1);

  const refreshPolicy = useCallback(() => {
    readAgentPolicy(ctx)
      .then(setPolicy)
      .catch(() => undefined);
  }, [ctx]);

  useEffect(() => {
    refreshPolicy();
  }, [refreshPolicy]);

  async function submit(raw: string) {
    const text = raw.trim();
    if (!text || busy) return;
    setInput("");
    const userId = nextId.current++;
    const agentId = nextId.current++;
    const plan = planFromMessage(text, { role });
    setMessages((prev) => [
      ...prev,
      { id: userId, who: "user", text },
      { id: agentId, who: "agent", text: plan.reply, plan, pending: plan.intent !== "unknown" },
    ]);
    if (plan.intent === "unknown") return;

    setBusy(true);
    try {
      let result: AgentResult | undefined;
      if (role === "employer") {
        if (plan.intent === "run_payroll") {
          const res = await runPayrollViaAgent(ctx, account, plan.args.employees ?? null, plan.args.memo ?? text, {
            lang,
            onProgress: (m) => log(m, "info"),
          });
          result = { kind: "payroll", targets: res.targets, batches: res.batches };
          for (const b of res.batches) {
            log(
              pick(
                lang,
                `🤖 Agent 自动结算 #${b.settlementId} 已上链：${b.employeeCount} 人 · block ${b.blockNumber} · gas ${b.gasUsed}`,
                `🤖 Agent settlement #${b.settlementId} confirmed: ${b.employeeCount} employee(s) · block ${b.blockNumber} · gas ${b.gasUsed}`
              ),
              "ok",
              b.txHash
            );
          }
          if (res.batches.length > 1) {
            log(pick(lang, `🤖 批量超过 maxBatch，Agent 已自动分 ${res.batches.length} 批并等待冷却期完成`, `🤖 Batch exceeded maxBatch — the agent auto-chunked it into ${res.batches.length} batches with cooldown waits`), "info");
          }
          onChainChanged?.();
          refreshPolicy();
        } else if (plan.intent === "compliance_scan") {
          const rows = await scanCompliance(ctx);
          result = { kind: "compliance", rows };
          log(
            pick(
              lang,
              `🤖 Agent 公开合规扫描完成：${rows.length} 位员工，已发布 ${rows.filter((r) => r.published).length} 位（public decrypt 无需许可）`,
              `🤖 Agent compliance scan finished: ${rows.length} employees, ${rows.filter((r) => r.published).length} published (permissionless public decrypt)`
            ),
            "ok"
          );
        } else if (plan.intent === "audit_report") {
          const report = await generateAuditReport(ctx, lang, { includeTreasury: true, onProgress: (m) => log(m, "info") });
          result = { kind: "report", report };
          log(pick(lang, `🤖 Agent 已生成自然语言审计报告：${report.summary}`, `🤖 Agent generated a natural-language audit report: ${report.summary}`), "ok");
        }
      } else {
        const snapshot = await readEmployeeSnapshot(ctx, account);
        result = { kind: "employee", snapshot, which: plan.intent };
        log(pick(lang, `🤖 Agent 已用你的钱包解密密文薪资（${plan.intent}）`, `🤖 Agent decrypted your encrypted payroll with your wallet (${plan.intent})`), "ok");
      }
      setMessages((prev) => prev.map((m) => (m.id === agentId ? { ...m, result, pending: false } : m)));
    } catch (e) {
      const msg = errorMessage(e);
      setMessages((prev) => prev.map((m) => (m.id === agentId ? { ...m, error: msg, pending: false } : m)));
      log(pick(lang, `Agent 执行失败：${msg}`, `Agent failed: ${msg}`), "err");
    } finally {
      setBusy(false);
    }
  }

  async function onAnchor(msgId: number, report: AuditReport) {
    if (busy) return;
    setBusy(true);
    try {
      log(pick(lang, "正在把审计报告哈希锚定到 PayrollAgent.recordAuditReport …（请在钱包确认）", "Anchoring the audit report hash via PayrollAgent.recordAuditReport … (confirm in wallet)"), "info");
      const a = await anchorAuditReport(ctx, account, report.markdown, lang);
      setAnchors((prev) => ({ ...prev, [msgId]: { txHash: a.txHash, reportId: a.reportId, reportHash: a.reportHash } }));
      log(pick(lang, `⛓ 审计报告哈希已锚定：report #${a.reportId} · ${a.reportHash}`, `⛓ Audit report hash anchored: report #${a.reportId} · ${a.reportHash}`), "ok", a.txHash);
      onChainChanged?.();
      refreshPolicy();
    } catch (e) {
      log(pick(lang, `报告锚定失败：${errorMessage(e)}`, `Anchoring failed: ${errorMessage(e)}`), "err");
    } finally {
      setBusy(false);
    }
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    void submit(input);
  }

  const samples = SAMPLE_COMMANDS[role][lang];
  const placeholder =
    role === "employer"
      ? pick(lang, "用自然语言指挥 Agent，例如：为所有员工发工资 / 查看公开合规标志 / 生成审计报告", "Command the agent in natural language, e.g. Run payroll for all employees / Check compliance flags / Generate audit report")
      : pick(lang, "问 Agent：我的每期薪资是多少 / 我待领多少钱 / 我工资条", "Ask the agent: What is my salary per period? / How much can I claim? / Show my payslip");

  function renderResult(m: AgentMsg) {
    const r = m.result;
    if (!r) return null;
    if (r.kind === "compliance") {
      return (
        <div className="agent-result">
          <table className="agent-table">
            <thead>
              <tr>
                <th>{pick(lang, "员工", "Employee")}</th>
                <th>{pick(lang, "公开标志", "Flag published")}</th>
                <th>{pick(lang, "最近一次发薪", "Last pay result")}</th>
              </tr>
            </thead>
            <tbody>
              {r.rows.map((row) => (
                <tr key={row.address}>
                  <td className="mono">{shortAddr(row.address)}</td>
                  <td>{row.published ? pick(lang, "是", "Yes") : pick(lang, "否", "No")}</td>
                  <td>{describeComplianceRow(row, lang)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="hint">
            {pick(
              lang,
              "数据来源：PayrollAgent.complianceFlags(employees) + 对已发布 lastPaySuccessOf 句柄的 public decrypt（任何人可验证，密文薪资未被解密）。",
              "Source: PayrollAgent.complianceFlags(employees) + public decrypt of published lastPaySuccessOf handles (anyone can verify; no encrypted salary was decrypted)."
            )}
          </p>
        </div>
      );
    }
    if (r.kind === "payroll") {
      return (
        <div className="agent-result">
          <div className="agent-tx-list">
            {r.batches.map((b) => (
              <div className="agent-tx" key={b.txHash}>
                <span className="badge badge-ok">⛓ settlement #{b.settlementId}</span>
                <TxLink hash={b.txHash} />
                <span>
                  {b.employeeCount} {pick(lang, "人", "employee(s)")} · block {b.blockNumber} · gas {b.gasUsed}
                </span>
                <span className="mono" style={{ color: "var(--muted)" }}>
                  memo: {b.memo}
                </span>
              </div>
            ))}
          </div>
          <p className="hint">
            {pick(
              lang,
              `目标：${r.targets.map((a) => shortAddr(a)).join("、")}。executePayroll 由 PayrollAgent 策略网关校验后调用 paySalaryBatch，薪资/池子全程密文；结果可用「查看公开合规标志」或「生成审计报告」复核。`,
              `Targets: ${r.targets.map((a) => shortAddr(a)).join(", ")}. executePayroll is policy-gated by PayrollAgent then calls paySalaryBatch; salaries/pool stay encrypted. Verify with "Check compliance flags" or "Generate audit report".`
            )}
          </p>
        </div>
      );
    }
    if (r.kind === "report") {
      const a = anchors[m.id];
      return (
        <div className="agent-result">
          <pre className="agent-report">{r.report.markdown}</pre>
          <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
            {a ? (
              <span className="badge badge-ok">
                ⛓ {pick(lang, `已锚定 report #${a.reportId}`, `anchored as report #${a.reportId}`)} · keccak256 {shortHash(a.reportHash)} · <TxLink hash={a.txHash} />
              </span>
            ) : (
              <button className="btn btn-violet btn-sm" onClick={() => onAnchor(m.id, r.report)} disabled={busy}>
                {pick(lang, "⛓ 把报告哈希锚定上链（recordAuditReport）", "⛓ Anchor report hash on-chain (recordAuditReport)")}
              </button>
            )}
          </div>
        </div>
      );
    }
    // employee snapshot
    const s = r.snapshot;
    const rows: { k: string; v: bigint }[] = [];
    if (r.which === "query_payslip") {
      rows.push({ k: pick(lang, "每期薪资 salary", "Salary / period"), v: s.salary }, { k: pick(lang, "待领 claimable", "Claimable"), v: s.claimable }, { k: pick(lang, "已领 withdrawn", "Withdrawn"), v: s.withdrawn }, { k: pick(lang, "钱包 cUSDC", "Wallet cUSDC"), v: s.walletBalance });
    } else if (r.which === "query_salary") rows.push({ k: pick(lang, "每期薪资 salary", "Salary / period"), v: s.salary });
    else if (r.which === "query_claimable") rows.push({ k: pick(lang, "待领 claimable", "Claimable"), v: s.claimable });
    else if (r.which === "query_withdrawn") rows.push({ k: pick(lang, "已领 withdrawn", "Withdrawn"), v: s.withdrawn });
    else rows.push({ k: pick(lang, "钱包 cUSDC", "Wallet cUSDC"), v: s.walletBalance });
    return (
      <div className="agent-result">
        <div className="agent-kv">
          {rows.map((row) => (
            <div className="agent-kv-row" key={row.k}>
              <span className="k">{row.k}</span>
              <span className="v">{formatTokenAmount(row.v)} cUSDC</span>
            </div>
          ))}
        </div>
        <p className="hint">
          {pick(
            lang,
            "数值由你的钱包经 relayer 用户解密得到（ACL 校验）；只有你本人 / 雇主 / 被披露方可解。",
            "Decrypted through the relayer with your wallet (ACL-checked); only you / the employer / disclosed parties can decrypt."
          )}
        </p>
      </div>
    );
  }

  return (
    <>
      <div className="panel-head">
        <div>
          <h2>
            <span>🤖</span> AI Agent · PayrollAgent
          </h2>
          <p className="panel-desc">
            {pick(
              lang,
              "自然语言 → 链上动作：本地确定性意图解析（中英文，无需 API Key）→ 调用 PayrollAgent 工具：自动读取公开合规标志、触发批量发薪（超 maxBatch 自动分批 + 等冷却期）、生成自然语言审计报告并把报告哈希锚定上链；员工侧可用自然语言查询自己的密文薪资。",
              "Natural language → on-chain actions: a deterministic local intent parser (zh/en, no API key) → PayrollAgent tools: read public compliance flags, trigger batch payroll (auto-chunked above maxBatch + cooldown waits), generate a natural-language audit report and anchor its hash on-chain; employees can query their own encrypted salary in natural language."
            )}
          </p>
        </div>
        <span className={`badge ${policy && !policy.paused ? "badge-ok" : "badge-warn"}`}>
          {policy
            ? policy.paused
              ? pick(lang, "● Agent 策略已暂停", "● Agent policy paused")
              : pick(lang, `● Agent 在线 · settlements ${policy.settlementCount} · reports ${policy.reportCount}`, `● Agent online · settlements ${policy.settlementCount} · reports ${policy.reportCount}`)
            : pick(lang, "读取 Agent 策略…", "Reading agent policy…")}
        </span>
      </div>

      {role === "employer" && policy && (
        <div className="checklist">
          <span className="check-item done">
            Agent{" "}
            <a href={`${EXPLORER_URL}/address/${AGENT_ADDRESS}`} target="_blank" rel="noreferrer" className="mono">
              {shortAddr(AGENT_ADDRESS)} ↗
            </a>
          </span>
          <span className="check-item">executor {shortAddr(policy.executor)}</span>
          <span className="check-item">
            maxBatch {policy.maxBatch} · cooldown {policy.cooldown}s
          </span>
          <span className="check-item">allowlist {policy.useAllowlist ? pick(lang, "开启", "on") : pick(lang, "关闭", "off")}</span>
        </div>
      )}

      <div className="agent-samples">
        {samples.map((s) => (
          <button key={s} type="button" className="chip" onClick={() => void submit(s)} disabled={busy}>
            {s}
          </button>
        ))}
      </div>

      <form className="agent-form" onSubmit={onSubmit}>
        <input
          className="input"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder={placeholder}
          aria-label={pick(lang, "给 AI Agent 的指令", "Instruction for the AI agent")}
          disabled={busy}
        />
        <button className="btn btn-primary" type="submit" disabled={busy || !input.trim()}>
          {busy && <span className="spin" />}
          {busy ? pick(lang, "执行中…", "Working…") : pick(lang, "发送", "Send")}
        </button>
      </form>

      {messages.length > 0 && (
        <div className="agent-thread">
          {messages.map((m) =>
            m.who === "user" ? (
              <div key={m.id} className="agent-msg user">
                <div className="agent-bubble">{m.text}</div>
              </div>
            ) : (
              <div key={m.id} className="agent-msg bot">
                <div className="agent-avatar">🤖</div>
                <div className="agent-body">
                  {m.plan && (
                    <div className="agent-meta">
                      <span>
                        intent <code>{m.plan.intent}</code>
                      </span>
                      <span>
                        tool <code>{m.plan.tool ?? "—"}</code>
                      </span>
                      <span>confidence {m.plan.confidence}</span>
                      {m.plan.requiresTx && <span className="badge badge-warn">{pick(lang, "需钱包签名上链", "wallet signature required")}</span>}
                      {m.plan.args.memo && (
                        <span className="mono" style={{ opacity: 0.7 }}>
                          {m.plan.args.memo}
                        </span>
                      )}
                    </div>
                  )}
                  <div className="agent-bubble">{m.text}</div>
                  {m.plan && m.plan.steps.length > 0 && (
                    <details className="agent-steps">
                      <summary>
                        {pick(lang, `计划步骤（${m.plan.steps.length}）`, `Plan (${m.plan.steps.length} steps)`)}
                      </summary>
                      <ol>
                        {m.plan.steps.map((s, i) => (
                          <li key={i}>{s}</li>
                        ))}
                      </ol>
                    </details>
                  )}
                  {m.pending && (
                    <div className="agent-pending">
                      <span className="spin" />
                      {pick(lang, "Agent 正在调用链上工具…", "The agent is calling on-chain tools…")}
                    </div>
                  )}
                  {m.error && (
                    <div className="result err">
                      <span>⚠️</span>
                      <span>{m.error}</span>
                    </div>
                  )}
                  {renderResult(m)}
                </div>
              </div>
            )
          )}
        </div>
      )}
    </>
  );
}
/**
 * 客户端 AI Agent 的「纯逻辑层」（无网络、无 React 依赖）：
 *   1) 本地确定性 NL 意图解析（中英文）
 *   2) 意图 → 工具调用计划 + 确定性自然语言回复
 *   3) 自然语言审计报告生成（Markdown，确定性、可复现）
 *
 * 与仓库 Node 端 `agent/src/{intents,planner,audit}.mjs` 同构（同一套规则与文案），不依赖任何 LLM API Key。
 */
import type { Address, Hex } from "viem";
import { shortAddr, formatTokenAmount, shortHash } from "./format";
import { TOKEN_UNIT } from "./contract";

export type AgentRole = "employer" | "employee";
export type AgentLang = "zh" | "en";

export type AgentIntent =
  | "run_payroll"
  | "compliance_scan"
  | "audit_report"
  | "query_payslip"
  | "query_salary"
  | "query_claimable"
  | "query_withdrawn"
  | "query_wallet"
  | "unknown";

export interface ParsedIntent {
  intent: AgentIntent;
  tool: string | null;
  args: { employees?: string[] };
  confidence: number;
  lang: AgentLang;
  role: AgentRole;
  matched: string | null;
}

export interface AgentPlan extends ParsedIntent {
  args: { employees?: string[]; memo?: string };
  requiresTx: boolean;
  steps: string[];
  reply: string;
}

/* ------------------------------ NL 解析 ------------------------------ */

export function normalizeText(text: string): string {
  return String(text ?? "")
    .replace(/[\u3000]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function extractAddresses(text: string): string[] {
  const m = String(text ?? "").match(/0x[a-fA-F0-9]{40}/g) ?? [];
  return Array.from(new Set(m.map((a) => a.toLowerCase())));
}

export function detectLang(text: string): AgentLang {
  return /[\u4e00-\u9fff]/.test(String(text ?? "")) ? "zh" : "en";
}

interface Rule {
  intent: AgentIntent;
  tool: string | null;
  patterns: RegExp[];
}

const RULES: Record<AgentRole, Rule[]> = {
  employer: [
    {
      intent: "audit_report",
      tool: "agent.auditReport",
      patterns: [/\baudit[\s-]?report\b/i, /\bcompliance report\b/i, /\breport\b/i, /审计报告/, /合规报告/, /报告/],
    },
    {
      intent: "compliance_scan",
      tool: "agent.complianceScan",
      patterns: [/\bcompliance\b/i, /\bflags?\b/i, /\bpublic[-\s]?decrypt\b/i, /合规/, /标志/, /标记/, /公开解密/],
    },
    {
      intent: "run_payroll",
      tool: "agent.executePayroll",
      patterns: [
        /\brun payroll\b/i,
        /\bexecute payroll\b/i,
        /\bpayroll run\b/i,
        /\bpay (all|everyone|employees|salaries|the team|staff)\b/i,
        /\bpayroll\b/i,
        /\bpay\b/i,
        /发工资/,
        /发薪/,
        /结算/,
        /批量发/,
        /发一下/,
      ],
    },
  ],
  employee: [
    {
      intent: "query_payslip",
      tool: "payroll.queryPayslip",
      patterns: [/\bpayslip\b/i, /\bpayroll summary\b/i, /\boverview\b/i, /\bsummary\b/i, /工资条/, /全部(工资|薪资|信息)/, /所有(工资|薪资)/, /概况/],
    },
    {
      intent: "query_claimable",
      tool: "payroll.queryClaimable",
      patterns: [
        /\bclaimable\b/i,
        /how much (can|do) i (claim|get)\b/i,
        /\bcan i (claim|get)\b/i,
        /what can i claim\b/i,
        /待领/,
        /可领/,
        /能领/,
        /可以领/,
        /未领/,
        /还没领/,
      ],
    },
    {
      intent: "query_withdrawn",
      tool: "payroll.queryWithdrawn",
      patterns: [/\bwithdrawn\b/i, /\bclaimed so far\b/i, /\balready claimed\b/i, /已经?领/, /已提取/, /累计领取/, /总共领/, /领了(多少|几)/],
    },
    {
      intent: "query_salary",
      tool: "payroll.querySalary",
      patterns: [/\bsalary\b/i, /\bmonthly pay\b/i, /\bper[- ]period\b/i, /\bhow much (do|am) i (earn|paid|make)\b/i, /\bmy (pay|wage)\b/i, /每期薪资/, /每期/, /月薪/, /薪资/, /薪水/, /工资/],
    },
    {
      intent: "query_wallet",
      tool: "payroll.queryWallet",
      patterns: [/\bwallet\b/i, /\bcusdc\b/i, /钱包/, /余额/],
    },
  ],
};

export function parseIntent(text: string, opts?: { role?: AgentRole }): ParsedIntent {
  const role: AgentRole = opts?.role === "employee" ? "employee" : "employer";
  const clean = normalizeText(text);
  const lang = detectLang(clean);
  const addresses = extractAddresses(clean);

  let best: { rule: Rule; score: number; matched: string } | null = null;
  for (const rule of RULES[role]) {
    for (const p of rule.patterns) {
      const m = clean.match(p);
      if (!m) continue;
      const score = 0.7 + Math.min(0.3, m[0].length / 40);
      if (!best || score > best.score) best = { rule, score, matched: m[0] };
    }
  }

  if (!best) {
    if (role === "employer" && addresses.length > 0) {
      return { intent: "run_payroll", tool: "agent.executePayroll", args: { employees: addresses }, confidence: 0.6, lang, role, matched: addresses[0] };
    }
    return { intent: "unknown", tool: null, args: {}, confidence: 0.2, lang, role, matched: null };
  }

  const args: { employees?: string[] } = {};
  if (best.rule.intent === "run_payroll" && addresses.length > 0) args.employees = addresses;

  return {
    intent: best.rule.intent,
    tool: best.rule.tool,
    args,
    confidence: Math.round(best.score * 100) / 100,
    lang,
    role,
    matched: best.matched,
  };
}

export const MAX_MEMO_LEN = 140;

/** 上链 memo：保留 "NL: " 前缀，过长截断（≤ MAX_MEMO_LEN 字符） */
export function buildMemo(text: string): string {
  const prefix = "NL: ";
  return prefix + normalizeText(text).slice(0, MAX_MEMO_LEN - prefix.length);
}

const pickT = <T,>(lang: AgentLang, zh: T, en: T): T => (lang === "zh" ? zh : en);

/** 意图 → 工具调用计划 + 确定性回复 */
export function planFromMessage(text: string, opts?: { role?: AgentRole }): AgentPlan {
  const role: AgentRole = opts?.role === "employee" ? "employee" : "employer";
  const p = parseIntent(text, { role });
  const lang = p.lang;
  const base = { ...p, requiresTx: false, steps: [] as string[], reply: "" };

  switch (p.intent) {
    case "run_payroll": {
      const targets = p.args.employees ?? null;
      const n = targets ? targets.length : null;
      return {
        ...base,
        requiresTx: true,
        args: { ...p.args, memo: buildMemo(text) },
        steps: [
          pickT(lang, "读取 PayrollAgent 策略（paused / maxBatch / cooldown / allowlist）", "Read PayrollAgent policy (paused / maxBatch / cooldown / allowlist)"),
          targets
            ? pickT(lang, `目标员工：${targets.join(", ")}`, `Targets: ${targets.join(", ")}`)
            : pickT(lang, "读取在册员工列表 employees()，解析「全部员工」为目标集合（超过 maxBatch 时自动分批）", "Resolve all registered employees via employees() (auto-chunked when above maxBatch)"),
          pickT(lang, "调用 PayrollAgent.executePayroll(targets, memo) 触发链上自动结算", "Call PayrollAgent.executePayroll(targets, memo) to settle on-chain"),
          pickT(lang, "等待交易回执，读取 settlementCount / 结算记录并汇报 tx 哈希", "Wait for receipt, read settlementCount / settlement record and report the tx hash"),
        ],
        reply: pickT(
          lang,
          `好的，我将通过 PayrollAgent 触发自动发薪${n ? `（${n} 位指定员工）` : "（全部在册员工）"}。结算由 Agent 策略网关校验：未暂停、批量 ≤ maxBatch、冷却期已过、符合白名单，然后调用薪资合约的 paySalaryBatch；薪资与资金池全程保持密文。`,
          `OK — I'll trigger an automated payroll via PayrollAgent${n ? ` for ${n} specified employee(s)` : " for all registered employees"}. The gateway checks: not paused, batch ≤ maxBatch, cooldown elapsed, allowlist satisfied, then calls paySalaryBatch on the payroll contract. Salaries and pool stay encrypted end-to-end.`
        ),
      };
    }
    case "compliance_scan":
      return {
        ...base,
        steps: [
          pickT(lang, "读取在册员工列表 employees()", "Read registered employees via employees()"),
          pickT(lang, "调用 PayrollAgent.complianceFlags(employees) 得到每位员工是否「已公开且最近一次发薪成功」", "Call PayrollAgent.complianceFlags(employees) — for each: flag published AND last pay succeeded"),
          pickT(lang, "对已发布的 lastPaySuccessOf(e) 句柄做 public decrypt（无需许可、任何人可验证）", "Public-decrypt each published lastPaySuccessOf(e) handle (permissionless, anyone can verify)"),
          pickT(lang, "汇总为合规表并标注未发布 / 发薪失败的员工", "Summarize into a compliance table and flag unpublished / failed employees"),
        ],
        reply: pickT(
          lang,
          "我来读取公开合规标志：先看每位员工的 isLastPayResultPublic，对已公开的 lastPaySuccessOf 句柄做 public decrypt，全程不接触任何密文薪资。",
          "I'll read the public compliance flags: check isLastPayResultPublic per employee, then public-decrypt the published lastPaySuccessOf handles — no encrypted salary data is touched."
        ),
      };
    case "audit_report":
      return {
        ...base,
        steps: [
          pickT(lang, "扫描公开合规标志（complianceFlags + public decrypt）", "Scan public compliance flags (complianceFlags + public decrypt)"),
          pickT(lang, "读取 PayrollAgent 的结算记录 settlement(0..n)", "Read PayrollAgent settlement records (settlement(0..n))"),
          pickT(lang, "（雇主钱包）解密资金池 pool 与合约托管 tokenBalance", "(employer wallet) Decrypt treasury pool and contract custody tokenBalance"),
          pickT(lang, "生成自然语言审计报告（Markdown），可一键把报告哈希锚定上链 recordAuditReport", "Generate the natural-language audit report (Markdown); optionally anchor its hash on-chain via recordAuditReport"),
        ],
        reply: pickT(
          lang,
          "我将生成一份自然语言审计报告：汇总公开合规标志、Agent 自动结算记录与（雇主视角的）资金池余额，给出发现与建议；你可以一键把报告哈希锚定到 PayrollAgent 上。",
          "I'll generate a natural-language audit report: public compliance flags, agent settlement history and (employer-side) treasury balances, with findings & recommendations. You can anchor the report hash on-chain via PayrollAgent."
        ),
      };
    case "query_payslip":
      return {
        ...base,
        steps: [
          pickT(lang, "用你的钱包授权解密 salaryOf / claimableOf / withdrawnOf 三个密文句柄", "Use your wallet to decrypt salaryOf / claimableOf / withdrawnOf handles"),
          pickT(lang, "读取钱包 cUSDC 余额", "Read wallet cUSDC balance"),
          pickT(lang, "整理成自然语言工资条", "Compose a natural-language payslip"),
        ],
        reply: pickT(lang, "好的，我用你的钱包解密属于你的密文薪资：每期薪资、待领、已领，再加上钱包余额，生成你的工资条。", "Sure — I'll decrypt your own encrypted salary (per-period salary, claimable, withdrawn) plus your wallet balance and compose your payslip."),
      };
    case "query_claimable":
      return {
        ...base,
        steps: [pickT(lang, "授权解密 claimableOf(your address)", "Decrypt claimableOf(your address) with your wallet"), pickT(lang, "汇报待领金额并提示可点击 Claim 领取", "Report the claimable amount and point to the Claim button")],
        reply: pickT(lang, "我来解密你的「待领」密文（只有你 / 雇主 / 审计员在授权范围内可解）。", "I'll decrypt your claimable amount (decryptable only by you / employer / auditor within ACL)."),
      };
    case "query_withdrawn":
      return {
        ...base,
        steps: [pickT(lang, "授权解密 withdrawnOf(your address)", "Decrypt withdrawnOf(your address) with your wallet")],
        reply: pickT(lang, "我来解密你的「已领」累计密文。", "I'll decrypt your cumulative withdrawn amount."),
      };
    case "query_salary":
      return {
        ...base,
        steps: [pickT(lang, "授权解密 salaryOf(your address)", "Decrypt salaryOf(your address) with your wallet")],
        reply: pickT(lang, "我来解密你的每期薪资密文（只有你本人与授权方可解）。", "I'll decrypt your per-period salary ciphertext (only you and authorized parties can)."),
      };
    case "query_wallet":
      return {
        ...base,
        steps: [pickT(lang, "授权解密 cUSDCMock.confidentialBalanceOf(your address)", "Decrypt cUSDCMock.confidentialBalanceOf(your address)")],
        reply: pickT(lang, "我来解密你的 cUSDC 密文余额。", "I'll decrypt your confidential cUSDC balance."),
      };
    default:
      return {
        ...base,
        reply: pickT(
          lang,
          role === "employee"
            ? "我没太理解。你可以问：「我的每期薪资是多少」「我待领多少钱」「我工资条」。"
            : "我没太理解。你可以说：「为所有员工发工资」「查看公开合规标志」「生成审计报告」，或在消息里带上员工地址。",
          role === "employee"
            ? 'I did not understand. Try: "What is my salary per period?", "How much can I claim?", "Show my payslip".'
            : 'I did not understand. Try: "Run payroll for all employees", "Check compliance flags", "Generate audit report", or include employee addresses.'
        ),
      };
  }
}

/** UI 快捷示例指令 */
export const SAMPLE_COMMANDS: Record<AgentRole, Record<AgentLang, string[]>> = {
  employer: {
    zh: ["为所有员工发工资", "查看公开合规标志", "生成审计报告"],
    en: ["Run payroll for all employees", "Check compliance flags", "Generate audit report"],
  },
  employee: {
    zh: ["我的每期薪资是多少", "我待领多少钱", "我的工资条"],
    en: ["What is my salary per period?", "How much can I claim?", "Show my payslip"],
  },
};

/* ------------------------------ 审计报告 ------------------------------ */

export interface ComplianceRow {
  address: Address;
  published: boolean;
  lastPaySuccess: boolean | null;
}

export interface SettlementRow {
  id: number;
  executor: Address;
  timestamp: number;
  employeeCount: number;
  memo: string;
}

export interface ReportRow {
  id: number;
  publisher: Address;
  timestamp: number;
  reportHash: Hex;
  uri: string;
}

export interface AuditReportData {
  generatedAt?: string;
  network?: string;
  payroll?: string;
  agent?: string;
  employer?: string;
  auditor?: string | null;
  employees?: ComplianceRow[];
  settlements?: SettlementRow[];
  reportsAnchored?: ReportRow[];
  pool?: bigint | null;
  custody?: bigint | null;
}

export interface AuditReportStats {
  employees: number;
  flagsPublished: number;
  paidOk: number;
  paidFailed: number;
  unpublished: number;
  settlements: number;
  reportsAnchored: number;
}

export interface AuditReport {
  title: string;
  lang: AgentLang;
  markdown: string;
  summary: string;
  stats: AuditReportStats;
  findings: string[];
}

const fmtToken = (v: bigint): string => {
  const whole = v / TOKEN_UNIT;
  const frac = v % TOKEN_UNIT;
  if (frac === 0n) return whole.toString();
  return `${whole.toString()}.${frac.toString().padStart(6, "0").replace(/0+$/, "")}`;
};

export function formatTimestamp(ts: number): string {
  if (!Number.isFinite(ts) || ts <= 0) return "—";
  return new Date(ts * 1000).toISOString().replace("T", " ").slice(0, 19) + " UTC";
}

/** 确定性自然语言审计报告（与 Node 端 agent/src/audit.mjs 同模板） */
export function buildAuditReport(data: AuditReportData, opts?: { lang?: AgentLang }): AuditReport {
  const lang: AgentLang = opts?.lang ?? "zh";
  const zh = lang === "zh";
  const generatedAt = data.generatedAt ?? new Date().toISOString().replace("T", " ").slice(0, 19) + " UTC";
  const network = data.network ?? "BSC Testnet (chainId 97)";
  const payroll = data.payroll ?? "—";
  const agent = data.agent ?? "—";
  const employer = data.employer ?? "—";
  const auditor = data.auditor ?? null;
  const employees = (data.employees ?? []).map((e) => ({
    address: e.address,
    published: !!e.published,
    lastPaySuccess: e.published ? (e.lastPaySuccess ?? null) : null,
  }));
  const settlements = data.settlements ?? [];
  const reportsAnchored = data.reportsAnchored ?? [];
  const pool = data.pool ?? null;
  const custody = data.custody ?? null;

  const published = employees.filter((e) => e.published);
  const ok = published.filter((e) => e.lastPaySuccess === true);
  const failed = published.filter((e) => e.lastPaySuccess === false);
  const unpublished = employees.filter((e) => !e.published);
  const stats: AuditReportStats = {
    employees: employees.length,
    flagsPublished: published.length,
    paidOk: ok.length,
    paidFailed: failed.length,
    unpublished: unpublished.length,
    settlements: settlements.length,
    reportsAnchored: reportsAnchored.length,
  };
  const title = zh ? "ConfidentialPayroll · AI 审计报告" : "ConfidentialPayroll · AI Audit Report";

  const findings: string[] = [];
  for (const e of failed) {
    findings.push(
      zh
        ? `⚠️ ${shortAddr(e.address)} 最近一次发薪未成功（公开合规标志 = false）：应发每期薪资超过当时未分配资金池。建议雇主充值（fund）并对该员工重跑一次结算。`
        : `⚠️ ${shortAddr(e.address)} last pay FAILED (public compliance flag = false): salary exceeded the unallocated pool. Top up (fund) and re-run payroll for this employee.`
    );
  }
  for (const e of unpublished) {
    findings.push(
      zh
        ? `ℹ️ ${shortAddr(e.address)} 尚未发布公开合规标志（isLastPayResultPublic = false）。雇主可调用 publishLastPayResult 公开「最近一次是否发薪成功」，便于放贷方 / 审计方验证。`
        : `ℹ️ ${shortAddr(e.address)} has not published its compliance flag (isLastPayResultPublic = false). The employer can call publishLastPayResult to expose only the boolean success flag.`
    );
  }
  if (settlements.length === 0) {
    findings.push(zh ? "ℹ️ PayrollAgent 尚无自动结算记录。" : "ℹ️ PayrollAgent has no settlements yet.");
  } else {
    findings.push(
      zh
        ? `✅ PayrollAgent 已登记 ${settlements.length} 笔自动结算，全部由策略网关校验（paused / maxBatch / cooldown / allowlist）后调用薪资合约，结算备注（memo）可追溯。`
        : `✅ PayrollAgent recorded ${settlements.length} automated settlement(s); each was policy-gated (paused / maxBatch / cooldown / allowlist) before calling the payroll contract, with traceable memos.`
    );
  }
  if (reportsAnchored.length === 0) {
    findings.push(
      zh
        ? "ℹ️ 尚无审计报告哈希锚定上链。可调用 PayrollAgent.recordAuditReport(reportHash, uri) 固化本报告版本。"
        : "ℹ️ No audit report hash anchored on-chain yet. Call PayrollAgent.recordAuditReport(reportHash, uri) to notarize this version."
    );
  } else {
    findings.push(
      zh
        ? `✅ 已有 ${reportsAnchored.length} 份审计报告哈希锚定到 PayrollAgent，本报告内容可与链上 reportHash 对照（keccak256 完全一致才未被篡改）。`
        : `✅ ${reportsAnchored.length} audit report hash(es) anchored on PayrollAgent; compare this report's keccak256 with on-chain reportHash to prove integrity.`
    );
  }
  if (pool !== null && custody !== null) {
    const diff = custody - pool;
    if (diff >= 0n) {
      findings.push(
        zh
          ? `✅ 资金对账：合约托管 ${fmtToken(custody)} cUSDC ＝ 未分配资金池 ${fmtToken(pool)} ＋ 已计提未领取 ${fmtToken(diff)} cUSDC，无缺口。`
          : `✅ Treasury reconciliation: contract custody ${fmtToken(custody)} cUSDC = unallocated pool ${fmtToken(pool)} + accrued-but-unclaimed ${fmtToken(diff)} cUSDC — no shortfall.`
      );
    } else {
      findings.push(
        zh
          ? `⚠️ 资金对账异常：合约托管 ${fmtToken(custody)} cUSDC 小于未分配资金池 ${fmtToken(pool)} cUSDC。`
          : `⚠️ Reconciliation anomaly: custody ${fmtToken(custody)} cUSDC < unallocated pool ${fmtToken(pool)} cUSDC.`
      );
    }
  }

  const summary = zh
    ? `在册员工 ${stats.employees} 人；已发布公开合规标志 ${stats.flagsPublished} 人（成功 ${stats.paidOk} ｜ 失败 ${stats.paidFailed}），未发布 ${stats.unpublished} 人；PayrollAgent 自动结算 ${stats.settlements} 笔；已锚定报告 ${stats.reportsAnchored} 份。`
    : `${stats.employees} registered employees; ${stats.flagsPublished} published public compliance flags (${stats.paidOk} succeeded | ${stats.paidFailed} failed), ${stats.unpublished} unpublished; ${stats.settlements} automated settlement(s) by PayrollAgent; ${stats.reportsAnchored} anchored report(s).`;

  const L: string[] = [];
  L.push(`# ${title}`);
  L.push("");
  L.push(zh ? `- 生成时间（UTC）：${generatedAt}` : `- Generated at (UTC): ${generatedAt}`);
  L.push(zh ? `- 网络：${network}` : `- Network: ${network}`);
  L.push(zh ? `- 薪资合约 ConfidentialPayroll：\`${payroll}\`` : `- Payroll contract ConfidentialPayroll: \`${payroll}\``);
  L.push(zh ? `- Agent 网关 PayrollAgent：\`${agent}\`` : `- Agent gateway PayrollAgent: \`${agent}\``);
  L.push(zh ? `- 雇主：\`${employer}\`${auditor ? ` ｜ 审计员：\`${auditor}\`` : ""}` : `- Employer: \`${employer}\`${auditor ? ` | Auditor: \`${auditor}\`` : ""}`);
  L.push("");
  L.push(zh ? "## 一、执行摘要" : "## 1. Executive summary");
  L.push(`- ${summary}`);
  if (pool !== null) L.push(zh ? `- 未分配资金池（雇主解密）：${fmtToken(pool)} cUSDC` : `- Unallocated pool (employer-decrypted): ${fmtToken(pool)} cUSDC`);
  if (custody !== null) L.push(zh ? `- 合约实际托管（雇主解密）：${fmtToken(custody)} cUSDC` : `- Contract custody (employer-decrypted): ${fmtToken(custody)} cUSDC`);
  L.push("");
  L.push(zh ? "## 二、公开合规标志（public decrypt，无需许可）" : "## 2. Public compliance flags (public decrypt, permissionless)");
  L.push("");
  if (employees.length === 0) {
    L.push(zh ? "_暂无员工_" : "_No employees_");
  } else {
    L.push(zh ? "| 员工 | 是否已发布 | 最近一次发薪结果 |" : "| Employee | Flag published | Last pay result |");
    L.push("|---|---|---|");
    for (const e of employees) {
      const result = !e.published ? "—" : e.lastPaySuccess === true ? (zh ? "✅ 成功" : "✅ Success") : e.lastPaySuccess === false ? (zh ? "❌ 失败" : "❌ Failed") : "—";
      L.push(`| \`${shortAddr(e.address)}\` | ${e.published ? (zh ? "是" : "Yes") : (zh ? "否" : "No")} | ${result} |`);
    }
  }
  L.push("");
  L.push(zh ? "## 三、自动结算记录（PayrollAgent）" : "## 3. Automated settlements (PayrollAgent)");
  L.push("");
  if (settlements.length === 0) {
    L.push(zh ? "_暂无自动结算_" : "_No automated settlements_");
  } else {
    L.push(zh ? "| # | 执行者 | 时间 | 人数 | 备注（memo） |" : "| # | Executor | Time | Employees | Memo |");
    L.push("|---|---|---|---|---|");
    for (const s of settlements) {
      L.push(`| ${s.id} | \`${shortAddr(s.executor)}\` | ${formatTimestamp(s.timestamp)} | ${s.employeeCount} | ${String(s.memo ?? "").replace(/\|/g, "\\|")} |`);
    }
  }
  L.push("");
  L.push(zh ? "## 四、审计发现与建议" : "## 4. Findings & recommendations");
  L.push("");
  for (const f of findings) L.push(`- ${f}`);
  L.push("");
  L.push(zh ? "> 本报告由 AI Agent 依据链上公开数据与 public decrypt 结果自动生成；所有密文薪资均未被解密。" : "> Generated by the AI Agent from public on-chain data and public-decrypt results; no encrypted salary value was decrypted.");
  L.push("");

  return { title, lang, markdown: L.join("\n"), summary, stats, findings };
}

/** 供 UI 展示：把 compliance 行格式化 */
export function describeComplianceRow(r: ComplianceRow, lang: AgentLang): string {
  if (!r.published) return pickT(lang, "未发布", "unpublished");
  if (r.lastPaySuccess === true) return pickT(lang, "✅ 成功", "✅ success");
  if (r.lastPaySuccess === false) return pickT(lang, "❌ 失败", "❌ failed");
  return "—";
}

/** 让格式函数在 bundle 内被使用（避免未使用导入告警） */
export const _fmt = { formatTokenAmount, shortHash };
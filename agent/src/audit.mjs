/**
 * agent/src/audit.mjs — 自然语言审计报告生成器（纯函数、确定性、可单测）
 *
 * 输入数据全部来自链上读取 + public decrypt（公开合规标志）/ 雇主解密（资金池），
 * 不含任何明文薪资。
 */
import { formatToken, shortAddr, formatTimestamp } from "./format.mjs";

const isZh = (lang) => lang === "zh";

function computeStats(employees, settlements, reportsAnchored) {
  const published = employees.filter((e) => e.published);
  const ok = published.filter((e) => e.lastPaySuccess === true);
  const failed = published.filter((e) => e.lastPaySuccess === false);
  const unpublished = employees.filter((e) => !e.published);
  return {
    employees: employees.length,
    flagsPublished: published.length,
    paidOk: ok.length,
    paidFailed: failed.length,
    unpublished: unpublished.length,
    settlements: settlements.length,
    reportsAnchored: reportsAnchored.length,
    failedList: failed,
    unpublishedList: unpublished,
  };
}

/**
 * @param {object} data
 * @param {object} [opts]
 * @param {"zh"|"en"} [opts.lang]
 * @returns {{title:string, lang:string, markdown:string, summary:string, stats:object, findings:string[]}}
 */
export function buildAuditReport(data, { lang = "zh" } = {}) {
  const zh = isZh(lang);
  const d = data ?? {};
  const generatedAt = d.generatedAt ?? new Date().toISOString();
  const network = d.network ?? "BSC Testnet (chainId 97)";
  const payroll = d.payroll ?? "—";
  const agent = d.agent ?? "—";
  const employer = d.employer ?? "—";
  const auditor = d.auditor ?? null;
  const employees = (d.employees ?? []).map((e) => ({
    address: e.address,
    published: !!e.published,
    lastPaySuccess: e.published ? (e.lastPaySuccess ?? null) : null,
  }));
  const settlements = d.settlements ?? [];
  const reportsAnchored = d.reportsAnchored ?? [];
  const pool = d.pool ?? null;
  const custody = d.custody ?? null;

  const stats = computeStats(employees, settlements, reportsAnchored);
  const title = zh ? "ConfidentialPayroll · AI 审计报告" : "ConfidentialPayroll · AI Audit Report";

  // ---------- 发现与建议 ----------
  const findings = [];
  for (const e of stats.failedList) {
    findings.push(
      zh
        ? `⚠️ ${shortAddr(e.address)} 最近一次发薪未成功（公开合规标志 = false）：应发每期薪资超过当时未分配资金池。建议雇主充值（fund）并对该员工重跑一次结算。`
        : `⚠️ ${shortAddr(e.address)} last pay FAILED (public compliance flag = false): salary exceeded the unallocated pool. Top up (fund) and re-run payroll for this employee.`
    );
  }
  for (const e of stats.unpublishedList) {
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
    const diff = BigInt(custody) - BigInt(pool);
    if (diff >= 0n) {
      findings.push(
        zh
          ? `✅ 资金对账：合约托管 ${formatToken(custody)} cUSDC ＝ 未分配资金池 ${formatToken(pool)} ＋ 已计提未领取 ${formatToken(diff)} cUSDC，无缺口。`
          : `✅ Treasury reconciliation: contract custody ${formatToken(custody)} cUSDC = unallocated pool ${formatToken(pool)} + accrued-but-unclaimed ${formatToken(diff)} cUSDC — no shortfall.`
      );
    } else {
      findings.push(
        zh
          ? `⚠️ 资金对账异常：合约托管 ${formatToken(custody)} cUSDC 小于未分配资金池 ${formatToken(pool)} cUSDC。`
          : `⚠️ Reconciliation anomaly: custody ${formatToken(custody)} cUSDC < unallocated pool ${formatToken(pool)} cUSDC.`
      );
    }
  }

  // ---------- 摘要 ----------
  const summary = zh
    ? `在册员工 ${stats.employees} 人；已发布公开合规标志 ${stats.flagsPublished} 人（成功 ${stats.paidOk} ｜ 失败 ${stats.paidFailed}），未发布 ${stats.unpublished} 人；PayrollAgent 自动结算 ${stats.settlements} 笔；已锚定报告 ${stats.reportsAnchored} 份。`
    : `${stats.employees} registered employees; ${stats.flagsPublished} published public compliance flags (${stats.paidOk} succeeded | ${stats.paidFailed} failed), ${stats.unpublished} unpublished; ${stats.settlements} automated settlement(s) by PayrollAgent; ${stats.reportsAnchored} anchored report(s).`;

  // ---------- Markdown ----------
  const L = [];
  L.push(`# ${title}`);
  L.push("");
  L.push(zh ? `- 生成时间（UTC）：${generatedAt}` : `- Generated at (UTC): ${generatedAt}`);
  L.push(zh ? `- 网络：${network}` : `- Network: ${network}`);
  L.push(zh ? `- 薪资合约 ConfidentialPayroll：\`${payroll}\`` : `- Payroll contract ConfidentialPayroll: \`${payroll}\``);
  L.push(zh ? `- Agent 网关 PayrollAgent：\`${agent}\`` : `- Agent gateway PayrollAgent: \`${agent}\``);
  L.push(zh ? `- 雇主：\`${employer}\`` + (auditor ? ` ｜ 审计员：\`${auditor}\`` : "") : `- Employer: \`${employer}\`` + (auditor ? ` | Auditor: \`${auditor}\`` : ""));
  L.push("");
  L.push(zh ? "## 一、执行摘要" : "## 1. Executive summary");
  L.push(`- ${summary}`);
  if (pool !== null) L.push(zh ? `- 未分配资金池（雇主解密）：${formatToken(pool)} cUSDC` : `- Unallocated pool (employer-decrypted): ${formatToken(pool)} cUSDC`);
  if (custody !== null) L.push(zh ? `- 合约实际托管（雇主解密）：${formatToken(custody)} cUSDC` : `- Contract custody (employer-decrypted): ${formatToken(custody)} cUSDC`);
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
      L.push(`| ${s.id ?? "-"} | \`${shortAddr(s.executor)}\` | ${formatTimestamp(s.timestamp)} | ${s.employeeCount ?? "-"} | ${String(s.memo ?? "").replace(/\|/g, "\\|")} |`);
    }
  }
  L.push("");
  L.push(zh ? "## 四、审计发现与建议" : "## 4. Findings & recommendations");
  L.push("");
  for (const f of findings) L.push(`- ${f}`);
  L.push("");
  L.push(zh ? "> 本报告由 AI Agent 依据链上公开数据与 public decrypt 结果自动生成；所有密文薪资均未被解密。" : "> Generated by the AI Agent from public on-chain data and public-decrypt results; no encrypted salary value was decrypted.");
  L.push("");

  return { title, lang: zh ? "zh" : "en", markdown: L.join("\n"), summary, stats, findings };
}
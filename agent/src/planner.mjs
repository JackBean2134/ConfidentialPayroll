/**
 * agent/src/planner.mjs
 * 把 parseIntent 的结构化意图编排为「工具调用计划 + 确定性自然语言回复」。
 * 前端 AgentPanel 与 Node CLI 共用同一套计划结构：
 *   { intent, tool, args, confidence, lang, role, matched, requiresTx, steps[], reply }
 */
import { normalizeText, parseIntent } from "./intents.mjs";

export const MAX_MEMO_LEN = 140;

/** 生成上链 memo：保留 "NL: " 前缀，过长截断（≤ MAX_MEMO_LEN 字符） */
export function buildMemo(text) {
  const prefix = "NL: ";
  const body = normalizeText(text).slice(0, MAX_MEMO_LEN - prefix.length);
  return prefix + body;
}

const pick = (lang, zh, en) => (lang === "zh" ? zh : en);

/**
 * @param {string} text
 * @param {{role?: "employer"|"employee"}} opts
 */
export function planFromMessage(text, { role = "employer" } = {}) {
  const p = parseIntent(text, { role });
  const lang = p.lang;
  const base = { ...p, requiresTx: false, steps: [], reply: "" };

  switch (p.intent) {
    case "run_payroll": {
      const targets = p.args.employees ?? null;
      const n = targets ? targets.length : null;
      return {
        ...base,
        requiresTx: true,
        args: { ...p.args, memo: buildMemo(text) },
        steps: [
          pick(lang, "读取 PayrollAgent 策略（paused / maxBatch / cooldown / allowlist）", "Read PayrollAgent policy (paused / maxBatch / cooldown / allowlist)"),
          targets
            ? pick(lang, `目标员工：${targets.join(", ")}`, `Targets: ${targets.join(", ")}`)
            : pick(lang, "读取在册员工列表，解析「全部员工」为目标集合", "Resolve all registered employees as the target batch"),
          pick(lang, "调用 PayrollAgent.executePayroll(targets, memo) 触发链上自动结算", "Call PayrollAgent.executePayroll(targets, memo) to settle on-chain"),
          pick(lang, "等待交易回执，读取 settlementCount / 结算记录并汇报 tx 哈希", "Wait for receipt, read settlementCount / settlement record and report the tx hash"),
        ],
        reply: pick(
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
          pick(lang, "读取在册员工列表 employees()", "Read registered employees via employees()"),
          pick(lang, "调用 PayrollAgent.complianceFlags(employees) 得到每位员工是否「已公开且最近一次发薪成功」", "Call PayrollAgent.complianceFlags(employees) — for each: flag published AND last pay succeeded"),
          pick(lang, "对已发布的 lastPaySuccessOf(e) 句柄做 public decrypt（无需许可、任何人可验证）", "Public-decrypt each published lastPaySuccessOf(e) handle (permissionless, anyone can verify)"),
          pick(lang, "汇总为合规表并标注未发布 / 发薪失败的员工", "Summarize into a compliance table and flag unpublished / failed employees"),
        ],
        reply: pick(
          lang,
          "我来读取公开合规标志：先看每位员工的 isLastPayResultPublic，对已公开的 lastPaySuccessOf 句柄做 public decrypt，全程不接触任何密文薪资。",
          "I'll read the public compliance flags: check isLastPayResultPublic per employee, then public-decrypt the published lastPaySuccessOf handles — no encrypted salary data is touched."
        ),
      };
    case "audit_report":
      return {
        ...base,
        steps: [
          pick(lang, "扫描公开合规标志（complianceFlags + public decrypt）", "Scan public compliance flags (complianceFlags + public decrypt)"),
          pick(lang, "读取 PayrollAgent 的结算记录 settlement(0..n)", "Read PayrollAgent settlement records (settlement(0..n))"),
          pick(lang, "（已连接雇主钱包时）解密资金池 pool 与合约托管 tokenBalance", "(when employer wallet is connected) Decrypt treasury pool and contract custody tokenBalance"),
          pick(lang, "生成自然语言审计报告（Markdown），可调用 recordAuditReport 把报告哈希锚定上链", "Generate the natural-language audit report (Markdown); optionally anchor its hash on-chain via recordAuditReport"),
        ],
        reply: pick(
          lang,
          "我将生成一份自然语言审计报告：汇总公开合规标志、Agent 自动结算记录与（雇主视角的）资金池余额，给出发现与建议；你可以一键把报告哈希锚定到 PayrollAgent 上。",
          "I'll generate a natural-language audit report: public compliance flags, agent settlement history and (employer-side) treasury balances, with findings & recommendations. You can anchor the report hash on-chain via PayrollAgent."
        ),
      };
    case "query_payslip":
      return {
        ...base,
        steps: [
          pick(lang, "用你的钱包授权解密 salaryOf / claimableOf / withdrawnOf 三个密文句柄", "Use your wallet to decrypt salaryOf / claimableOf / withdrawnOf handles"),
          pick(lang, "读取钱包 cUSDC 余额", "Read wallet cUSDC balance"),
          pick(lang, "整理成自然语言工资条", "Compose a natural-language payslip"),
        ],
        reply: pick(lang, "好的，我用你的钱包解密属于你的密文薪资：每期薪资、待领、已领，再加上钱包余额，生成你的工资条。", "Sure — I'll decrypt your own encrypted salary (per-period salary, claimable, withdrawn) plus your wallet balance and compose your payslip."),
      };
    case "query_claimable":
      return {
        ...base,
        steps: [pick(lang, "授权解密 claimableOf(your address)", "Decrypt claimableOf(your address) with your wallet"), pick(lang, "汇报待领金额并提示可点击 Claim 领取", "Report the claimable amount and point to the Claim button")],
        reply: pick(lang, "我来解密你的「待领」密文（只有你 / 雇主 / 审计员在授权范围内可解）。", "I'll decrypt your claimable amount (decryptable only by you / employer / auditor within ACL)."),
      };
    case "query_withdrawn":
      return {
        ...base,
        steps: [pick(lang, "授权解密 withdrawnOf(your address)", "Decrypt withdrawnOf(your address) with your wallet")],
        reply: pick(lang, "我来解密你的「已领」累计密文。", "I'll decrypt your cumulative withdrawn amount."),
      };
    case "query_salary":
      return {
        ...base,
        steps: [pick(lang, "授权解密 salaryOf(your address)", "Decrypt salaryOf(your address) with your wallet")],
        reply: pick(lang, "我来解密你的每期薪资密文（只有你本人与授权方可解）。", "I'll decrypt your per-period salary ciphertext (only you and authorized parties can)."),
      };
    case "query_wallet":
      return {
        ...base,
        steps: [pick(lang, "授权解密 cUSDCMock.confidentialBalanceOf(your address)", "Decrypt cUSDCMock.confidentialBalanceOf(your address)")],
        reply: pick(lang, "我来解密你的 cUSDC 密文余额。", "I'll decrypt your confidential cUSDC balance."),
      };
    default:
      return {
        ...base,
        confidence: p.confidence,
        reply: pick(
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
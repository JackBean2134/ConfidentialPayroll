/**
 * agent/src/intents.mjs
 * 零依赖本地确定性 NL 意图解析器（中英文），浏览器与 Node 均可直接使用。
 * 设计：规则/关键词匹配 + 地址提取 → 结构化 intent + tool + args，无需任何 API Key / LLM。
 */

/** 归一化：去多余空白 */
export function normalizeText(text) {
  return String(text ?? "")
    .replace(/[\u3000]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** 提取消息中的 EVM 地址（0x + 40 hex），小写去重 */
export function extractAddresses(text) {
  const m = String(text ?? "").match(/0x[a-fA-F0-9]{40}/g) ?? [];
  return [...new Set(m.map((a) => a.toLowerCase()))];
}

/** 语言探测：含 CJK → zh，否则 en */
export function detectLang(text) {
  return /[\u4e00-\u9fff]/.test(String(text ?? "")) ? "zh" : "en";
}

const RULES = {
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

/**
 * @param {string} text 用户自然语言
 * @param {{role?: "employer"|"employee"}} opts
 * @returns {{intent:string, tool:string|null, args:{employees?:string[]}, confidence:number, lang:"zh"|"en", role:string, matched:string|null}}
 */
export function parseIntent(text, { role = "employer" } = {}) {
  const clean = normalizeText(text);
  const lang = detectLang(clean);
  const addresses = extractAddresses(clean);
  const r = role === "employee" ? "employee" : "employer";

  let best = null;
  for (const rule of RULES[r]) {
    for (const p of rule.patterns) {
      const m = clean.match(p);
      if (!m) continue;
      const score = 0.7 + Math.min(0.3, m[0].length / 40);
      if (!best || score > best.score) best = { rule, score, matched: m[0] };
    }
  }

  if (!best) {
    // 雇主的消息里只要带了地址，也视为「对这批地址发薪」
    if (r === "employer" && addresses.length > 0) {
      return {
        intent: "run_payroll",
        tool: "agent.executePayroll",
        args: { employees: addresses },
        confidence: 0.6,
        lang,
        role: r,
        matched: addresses[0],
      };
    }
    return { intent: "unknown", tool: null, args: {}, confidence: 0.2, lang, role: r, matched: null };
  }

  const args = {};
  if (best.rule.intent === "run_payroll" && addresses.length > 0) args.employees = addresses;

  return {
    intent: best.rule.intent,
    tool: best.rule.tool,
    args,
    confidence: Math.round(best.score * 100) / 100,
    lang,
    role: r,
    matched: best.matched,
  };
}

/** 给前端 / CLI 的示例指令，便于 UI 显示快捷提示 */
export const SAMPLE_COMMANDS = {
  employer: {
    zh: ["为所有员工发工资", "查看公开合规标志", "生成审计报告"],
    en: ["Run payroll for all employees", "Check compliance flags", "Generate audit report"],
  },
  employee: {
    zh: ["我的每期薪资是多少", "我待领多少钱", "我的工资条"],
    en: ["What is my salary per period?", "How much can I claim?", "Show my payslip"],
  },
};
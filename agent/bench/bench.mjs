#!/usr/bin/env node
/**
 * agent/bench/bench.mjs — AI Agent 层压测脚本
 *
 * 指标：
 *   A. 本地 NL 意图解析延迟（intents + planner，纯 JS，无网络）
 *   B. 审计报告生成延迟（buildAuditReport，20 员工 × 10 结算）
 *   C. 链上（--onchain，可选）：公开合规扫描（complianceFlags + public decrypt）端到端延迟、资金池解密延迟、RPC 读延迟
 *   D. 汇总 agent-e2e-result.json 中 5 笔自动结算的端到端延迟（send → receipt）与 gasUsed
 *
 * 用法：
 *   node agent/bench/bench.mjs            # 本地 + 读取 agent-e2e-result.json
 *   node agent/bench/bench.mjs --onchain  # 额外跑链上只读压测（需要 .env）
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { planFromMessage } from "../src/planner.mjs";
import { buildAuditReport } from "../src/audit.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, "..", "..");
const BENCH_DIR = path.join(ROOT, "agent", "bench");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function stats(samples) {
  const s = [...samples].sort((a, b) => a - b);
  const sum = s.reduce((a, b) => a + b, 0);
  const pct = (p) => s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
  return {
    n: s.length,
    avgMs: +(sum / s.length).toFixed(4),
    p50Ms: +pct(50).toFixed(4),
    p95Ms: +pct(95).toFixed(4),
    maxMs: +s[s.length - 1].toFixed(4),
  };
}

const SAMPLES = [
  { text: "为所有员工发工资", role: "employer" },
  { text: "Run payroll for all employees", role: "employer" },
  { text: "查看公开合规标志", role: "employer" },
  { text: "Generate the audit report", role: "employer" },
  { text: "我的月薪是多少", role: "employee" },
  { text: "How much can I claim?", role: "employee" },
  { text: "What have I withdrawn so far?", role: "employee" },
  { text: "Show my payslip", role: "employee" },
];

function benchIntent(iterations = 2000) {
  for (let i = 0; i < 50; i++) planFromMessage(SAMPLES[i % SAMPLES.length].text, { role: SAMPLES[i % SAMPLES.length].role });
  const samples = [];
  for (let i = 0; i < iterations; i++) {
    const q = SAMPLES[i % SAMPLES.length];
    const t0 = performance.now();
    planFromMessage(q.text, { role: q.role });
    samples.push(performance.now() - t0);
  }
  return stats(samples);
}

const bigReportData = () => {
  const employees = Array.from({ length: 20 }, (_, i) => ({
    address: "0x" + String(i + 1).padStart(40, "a"),
    published: i % 5 !== 0,
    lastPaySuccess: i % 9 !== 0,
  }));
  const settlements = Array.from({ length: 10 }, (_, i) => ({
    id: i,
    executor: "0x53F036C270BeaD1A95A0abdFE352963Af6E1A8C6",
    timestamp: 1798013474 + i * 20,
    employeeCount: (i % 3) + 1,
    memo: `NL: automated payroll run #${i + 1}`,
  }));
  return { generatedAt: "2026-12-23 08:30:00 UTC", payroll: "0xe0387af326B30204e280f8EAc35337E0878E491d", agent: "0x5345e8082E50081D023661212fA24f2142e71cAd", employer: "0x53e5029aB31A67FbBB9EF025b09C6288e9C1b746", auditor: "0x227a462F0ed0e5DcD3e546bfDc5C315d493AB67b", employees, settlements, reportsAnchored: [], pool: 1000_000_000n, custody: 5000_000_000n };
};

function benchReport(iterations = 500) {
  const data = bigReportData();
  for (let i = 0; i < 20; i++) buildAuditReport(data, { lang: i % 2 ? "en" : "zh" });
  const samples = [];
  for (let i = 0; i < iterations; i++) {
    const t0 = performance.now();
    buildAuditReport(data, { lang: i % 2 ? "en" : "zh" });
    samples.push(performance.now() - t0);
  }
  return stats(samples);
}

async function benchOnchain() {
  const { loadEnv, createAgentRuntime } = await import("../src/chain.mjs");
  const env = loadEnv(ROOT);
  const rt = createAgentRuntime(env);
  try {
    const out = {};
    // RPC 读延迟：nextAvailableAt / settlementCount 各 5 次
    const readSamples = [];
    for (let i = 0; i < 5; i++) {
      const t0 = performance.now();
      await rt.listEmployees();
      readSamples.push(performance.now() - t0);
      await sleep(300);
    }
    out.rpcReadEmployees = stats(readSamples);

    // 公开合规扫描：complianceFlags + 逐个 public decrypt（无钱包、无许可）
    const scanSamples = [];
    let lastRows = null;
    for (let i = 0; i < 3; i++) {
      const t0 = performance.now();
      lastRows = await rt.compliance();
      scanSamples.push(performance.now() - t0);
      await sleep(500);
    }
    out.complianceScan = stats(scanSamples);
    out.complianceScanned = lastRows?.map((r) => ({ address: r.address, published: r.published, lastPaySuccess: r.lastPaySuccess })) ?? [];

    // 资金池 / 托管解密（雇主视角，relayer 用户解密）
    const decSamples = [];
    let treasure = null;
    for (let i = 0; i < 3; i++) {
      const t0 = performance.now();
      treasure = await rt.treasury();
      decSamples.push(performance.now() - t0);
      await sleep(500);
    }
    out.treasuryDecrypt = stats(decSamples);
    out.treasury = { pool: treasure.pool.toString(), custody: treasure.custody.toString() };

    // 端到端「一句话 → 计划」延迟（含本地解析）
    const e2eSamples = [];
    for (let i = 0; i < 20; i++) {
      const t0 = performance.now();
      planFromMessage("查看公开合规标志", { role: "employer" });
      e2eSamples.push(performance.now() - t0);
    }
    out.nlPlan = stats(e2eSamples);
    return out;
  } finally {
    rt.terminate();
  }
}

async function main() {
  const onchain = process.argv.includes("--onchain");
  const result = { generatedAt: new Date().toISOString(), node: process.version, platform: process.platform };

  console.log("== A. 本地 NL 意图解析延迟（2000 次，8 条中英文样本） ==");
  result.intentParse = benchIntent(2000);
  console.log(JSON.stringify(result.intentParse));

  console.log("== B. 自然语言审计报告生成延迟（500 次，20 员工 × 10 结算） ==");
  result.auditReport = benchReport(500);
  console.log(JSON.stringify(result.auditReport));

  if (onchain) {
    console.log("== C. 链上只读压测（compliance 扫描 / 资金池解密） ==");
    result.onchain = await benchOnchain();
    console.log(JSON.stringify(result.onchain, null, 2));
  }

  // D. 汇总 e2e 结果
  const e2ePath = path.join(BENCH_DIR, "agent-e2e-result.json");
  if (fs.existsSync(e2ePath)) {
    const e2e = JSON.parse(fs.readFileSync(e2ePath, "utf8"));
    const settlements = e2e.settlements ?? [];
    const lat = settlements.map((s) => Number(s.latencyMs));
    const gas = settlements.map((s) => Number(s.gasUsed));
    const cost = settlements.map((s) => Number(s.costTbnb));
    result.settlements = {
      count: settlements.length,
      e2eLatencyMs: lat.length ? stats(lat) : null,
      gasUsed: gas.length ? stats(gas) : null,
      totalCostTbnb: cost.reduce((a, b) => a + b, 0),
      rows: settlements.map((s) => ({ id: s.id, txHash: s.txHash, block: s.block, employeeCount: s.employeeCount, memo: s.memo, latencyMs: s.latencyMs, gasUsed: s.gasUsed, costTbnb: s.costTbnb })),
    };
    console.log("== D. 已链上自动结算汇总（来自 agent-e2e-result.json） ==");
    console.log("| # | tx | 人数 | 延迟 send→receipt (ms) | gasUsed | 成本 (tBNB) | memo |");
    console.log("|---|---|---|---|---|---|---|");
    for (const r of result.settlements.rows) console.log(`| ${r.id} | ${String(r.txHash).slice(0, 14)}… | ${r.employeeCount} | ${r.latencyMs} | ${r.gasUsed} | ${r.costTbnb} | ${r.memo} |`);
    console.log("settlements stats:", JSON.stringify({ count: result.settlements.count, latency: result.settlements.e2eLatencyMs, gasUsed: result.settlements.gasUsed, totalCostTbnb: result.settlements.totalCostTbnb }));
  } else {
    console.log("（未找到 agent/bench/agent-e2e-result.json，跳过 D 部分）");
  }

  fs.mkdirSync(BENCH_DIR, { recursive: true });
  const outPath = path.join(BENCH_DIR, "bench-result.json");
  fs.writeFileSync(outPath, JSON.stringify(result, null, 2));
  console.log(`\n📄 压测结果已写入 ${path.relative(ROOT, outPath)}`);
}

main().catch((e) => {
  console.error("bench 失败:", e?.shortMessage ?? e?.message ?? e);
  process.exit(1);
});
#!/usr/bin/env node
/**
 * agent/run-agent.mjs — AI Agent CLI（自然语言 → 链上动作）
 *
 * 用法：
 *   node agent/run-agent.mjs "为所有员工发工资"            # 雇主：触发 PayrollAgent 自动结算（executor 私钥优先）
 *   node agent/run-agent.mjs "查看公开合规标志"            # 雇主：公开合规扫描（public decrypt）
 *   node agent/run-agent.mjs "生成审计报告" [--anchor]     # 雇主：自然语言审计报告；--anchor 把报告哈希锚定上链
 *   node agent/run-agent.mjs "我的月薪是多少" --as employee # 员工：解密自己的密文薪资/待领/已领
 *   node agent/run-agent.mjs --summary                     # 打印合约/Agent 部署摘要
 *
 * 说明：意图解析为本地确定性规则（agent/src/intents.mjs），不依赖任何 LLM API Key；
 *      所有链上读写都经由 agent/src/chain.mjs（viem + @zama-fhe/sdk node relayer）。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { planFromMessage } from "./src/planner.mjs";
import { buildAuditReport } from "./src/audit.mjs";
import { formatToken, shortAddr, shortHash } from "./src/format.mjs";
import { loadEnv, createAgentRuntime } from "./src/chain.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, "..");

function parseArgs(argv) {
  const out = { message: [], role: "employer", anchor: false, summary: false, json: false };
  for (const a of argv) {
    if (a === "--as") out.expectRole = true;
    else if (out.expectRole) {
      out.role = a === "employee" ? "employee" : "employer";
      out.expectRole = false;
    } else if (a === "--anchor") out.anchor = true;
    else if (a === "--summary") out.summary = true;
    else if (a === "--json") out.json = true;
    else out.message.push(a);
  }
  out.text = out.message.join(" ").trim();
  return out;
}

function printCompliance(rows) {
  console.log("  地址                                      已发布  最近发薪  句柄");
  for (const r of rows) {
    const res = !r.published ? "  —  " : r.lastPaySuccess === true ? " ✅ 成功 " : r.lastPaySuccess === false ? " ❌ 失败 " : "  ?  ";
    console.log(`  ${r.address}  ${r.published ? " 是 " : " 否 "}   ${res}  ${shortHash(r.flagHandle)}`);
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const env = loadEnv(ROOT);
  for (const k of ["BSC_TESTNET_RPC", "CONTRACT_ADDRESS", "AGENT_ADDRESS", "PRIVATE_KEY"]) {
    if (!env[k]) throw new Error(`.env 缺少 ${k}`);
  }
  const rt = createAgentRuntime(env);

  try {
    if (args.summary) {
      const s = await rt.summary();
      console.log("📦 部署摘要");
      for (const [k, v] of Object.entries(s)) console.log(`  ${k.padEnd(16)} ${String(v)}`);
      return;
    }
    if (!args.text) {
      console.log('用法: node agent/run-agent.mjs "为所有员工发工资" [--as employee] [--anchor] | --summary');
      return;
    }

    const plan = planFromMessage(args.text, { role: args.role });
    console.log("🧠 意图解析");
    console.log(`  input      : ${args.text}`);
    console.log(`  role       : ${plan.role}  lang: ${plan.lang}  matched: ${JSON.stringify(plan.matched)}`);
    console.log(`  intent     : ${plan.intent}  confidence: ${plan.confidence}  tool: ${plan.tool ?? "—"}  requiresTx: ${plan.requiresTx}`);
    console.log(`  memo       : ${plan.args.memo ?? "—"}`);
    console.log("📋 计划步骤");
    plan.steps.forEach((s, i) => console.log(`  ${i + 1}. ${s}`));
    console.log("💬 回复");
    console.log(`  ${plan.reply}`);
    console.log("▶ 执行");

    switch (plan.intent) {
      case "run_payroll": {
        let targets = plan.args.employees ?? null;
        if (!targets) targets = await rt.listEmployees();
        if (targets.length === 0) {
          console.log("  没有可发薪的员工");
          return;
        }
        const pre = await rt.canRun(targets.length);
        console.log(`  策略预检 canRun(${targets.length}) → ok=${pre.ok} reason=${pre.reason}`);
        if (!pre.ok) {
          console.log("  ⛔ 策略网关拒绝本次结算，未发交易（暂停 / 超大批量 / 冷却期 / 白名单）");
          process.exitCode = 2;
          return;
        }
        const res = await rt.runPayroll(targets, plan.args.memo);
        console.log(`  ✅ 自动结算完成`);
        console.log(`     tx          : ${res.txHash}`);
        console.log(`     block       : ${res.blockNumber}  gasUsed: ${res.gasUsed}  latency: ${res.latencyMs} ms`);
        console.log(`     settlement  : #${res.settlementId}  executor: ${res.executor}`);
        console.log(`     targets(${res.targets.length}) : ${res.targets.join(", ")}`);
        console.log(`     memo        : ${res.settlement.memo}`);
        break;
      }
      case "compliance_scan": {
        const rows = await rt.compliance();
        console.log(`  公开合规标志（${rows.length} 位员工，public decrypt 无需许可）`);
        printCompliance(rows);
        break;
      }
      case "audit_report": {
        console.log("  1) 扫描公开合规标志 ...");
        const employees = await rt.compliance();
        console.log("  2) 读取 PayrollAgent 结算记录 ...");
        const settlements = await rt.listSettlements();
        const reportsAnchored = await rt.listReports();
        console.log("  3) 解密资金池（雇主视角） ...");
        const { pool, custody } = await rt.treasury();
        const s = await rt.summary();
        const report = buildAuditReport(
          {
            generatedAt: new Date().toISOString().replace("T", " ").slice(0, 19) + " UTC",
            network: "BSC Testnet (chainId 97)",
            payroll: rt.addresses.payroll,
            agent: rt.addresses.agent,
            employer: s.employer,
            auditor: s.auditor,
            employees,
            settlements,
            reportsAnchored,
            pool,
            custody,
          },
          { lang: plan.lang }
        );
        console.log("\n" + report.markdown + "\n");
        if (args.anchor) {
          const uri = `agent://audit-report/${Date.now()}`;
          const a = await rt.anchorReport(report.markdown, uri);
          const mdPath = path.join(ROOT, "agent", "bench", `audit-report-anchored-${a.reportId}.md`);
          fs.mkdirSync(path.dirname(mdPath), { recursive: true });
          fs.writeFileSync(mdPath, report.markdown);
          console.log(`  ⛓ 已锚定报告哈希: ${a.reportHash}`);
          console.log(`     uri: ${uri}  reportId: #${a.reportId}  tx: ${a.txHash}  block: ${a.blockNumber}`);
          console.log(`     报告原文已保存: agent/bench/audit-report-anchored-${a.reportId}.md（对它做 keccak256 应等于链上 reportHash）`);
        } else {
          console.log("  （加 --anchor 可把本报告 keccak256 锚定到 PayrollAgent.recordAuditReport）");
        }
        break;
      }
      case "query_payslip":
      case "query_salary":
      case "query_claimable":
      case "query_withdrawn":
      case "query_wallet": {
        const snap = await rt.employeeSnapshot();
        console.log(`  👤 员工 ${shortAddr(snap.address)} 的密文数据（仅本人解密）`);
        if (plan.intent === "query_payslip") {
          console.log(`     月薪 salary        : ${formatToken(snap.salary)} cUSDC`);
          console.log(`     待领 claimable     : ${formatToken(snap.claimable)} cUSDC`);
          console.log(`     已领 withdrawn     : ${formatToken(snap.withdrawn)} cUSDC`);
          console.log(`     钱包余额 cUSDC     : ${formatToken(snap.walletBalance)} cUSDC`);
        } else if (plan.intent === "query_salary") {
          console.log(`     月薪 salary        : ${formatToken(snap.salary)} cUSDC`);
        } else if (plan.intent === "query_claimable") {
          console.log(`     待领 claimable     : ${formatToken(snap.claimable)} cUSDC`);
        } else if (plan.intent === "query_withdrawn") {
          console.log(`     已领 withdrawn     : ${formatToken(snap.withdrawn)} cUSDC`);
        } else {
          console.log(`     钱包余额 cUSDC     : ${formatToken(snap.walletBalance)} cUSDC`);
        }
        break;
      }
      default:
        console.log("  （未识别出可执行意图，未发起任何链上操作）");
    }
  } finally {
    rt.terminate();
  }
}

main().catch((e) => {
  console.error("❌ Agent 执行失败:", e?.shortMessage ?? e?.message ?? e);
  if (e?.cause) console.error("  cause:", e.cause?.reason ?? e.cause?.data?.errorName ?? String(e.cause?.message ?? e.cause).slice(0, 300));
  process.exit(1);
});
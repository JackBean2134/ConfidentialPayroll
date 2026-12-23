import { test } from "node:test";
import assert from "node:assert/strict";
import { planFromMessage, buildMemo, MAX_MEMO_LEN } from "../src/planner.mjs";

test("planner: run_payroll 计划 requiresTx=true、带 memo 且 4 个步骤", () => {
  const p = planFromMessage("Run payroll for all employees", { role: "employer" });
  assert.equal(p.intent, "run_payroll");
  assert.equal(p.tool, "agent.executePayroll");
  assert.equal(p.requiresTx, true);
  assert.equal(p.steps.length, 4);
  assert.ok(p.args.memo.startsWith("NL: "));
  assert.match(p.reply, /PayrollAgent/);
});

test("planner: 带地址的 run_payroll 计划保留 addresses 并写入 reply 数量", () => {
  const a = "0x2222222222222222222222222222222222222222";
  const p = planFromMessage(`pay ${a} now`, { role: "employer" });
  assert.deepEqual(p.args.employees, [a]);
  assert.match(p.reply, /1 specified employee|1 位/);
});

test("planner: buildMemo 截断到 MAX_MEMO_LEN 并保留 NL: 前缀", () => {
  const long = "发工资 ".repeat(80);
  const memo = buildMemo(long);
  assert.equal(memo.length, MAX_MEMO_LEN);
  assert.ok(memo.startsWith("NL: "));
  assert.equal(buildMemo("  pay   all  "), "NL: pay all");
});

test("planner: compliance_scan 计划 requiresTx=false 且步骤含 public decrypt", () => {
  const p = planFromMessage("查看公开合规标志", { role: "employer" });
  assert.equal(p.intent, "compliance_scan");
  assert.equal(p.requiresTx, false);
  assert.ok(p.steps.some((s) => s.includes("public decrypt")));
  assert.match(p.reply, /公开合规标志/);
});

test("planner: audit_report 计划 steps 含 recordAuditReport 锚定", () => {
  const p = planFromMessage("Generate an audit report", { role: "employer" });
  assert.equal(p.intent, "audit_report");
  assert.equal(p.requiresTx, false);
  assert.ok(p.steps.some((s) => s.includes("recordAuditReport")));
  assert.match(p.reply, /audit report/i);
});

test("planner: 员工查询类计划 requiresTx=false 且不暴露任何工具名给写操作", () => {
  const p = planFromMessage("我待领多少钱", { role: "employee" });
  assert.equal(p.intent, "query_claimable");
  assert.equal(p.requiresTx, false);
  assert.equal(p.tool, "payroll.queryClaimable");
  assert.ok(p.steps.length >= 1);
  const p2 = planFromMessage("How much is my salary?", { role: "employee" });
  assert.equal(p2.tool, "payroll.querySalary");
  assert.match(p2.reply, /salary/i);
});

test("planner: unknown 意图给出引导回复且无 tool", () => {
  const p = planFromMessage("blah blah", { role: "employer" });
  assert.equal(p.intent, "unknown");
  assert.equal(p.tool, null);
  assert.equal(p.requiresTx, false);
  assert.match(p.reply, /发工资|audit report/i);
  const pe = planFromMessage("blah blah", { role: "employee" });
  assert.match(pe.reply, /每期薪资|salary/i);
});
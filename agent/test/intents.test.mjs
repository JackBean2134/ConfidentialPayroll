import { test } from "node:test";
import assert from "node:assert/strict";
import { parseIntent, extractAddresses, detectLang, normalizeText } from "../src/intents.mjs";

const EMP = ["employer"];

test("intent: 英文 run payroll → run_payroll", () => {
  const r = parseIntent("Run payroll for all employees", { role: "employer" });
  assert.equal(r.intent, "run_payroll");
  assert.equal(r.tool, "agent.executePayroll");
  assert.equal(r.lang, "en");
  assert.ok(r.confidence >= 0.7);
});

test("intent: 中文 发工资 → run_payroll", () => {
  const r = parseIntent("帮我给所有员工发工资", { role: "employer" });
  assert.equal(r.intent, "run_payroll");
  assert.equal(r.lang, "zh");
});

test("intent: 带地址的 pay 指令 → run_payroll 且地址小写去重进入 args", () => {
  const a = "0xAbCdEf0123456789aBcDeF0123456789AbCdEf01";
  const r = parseIntent(`Pay ${a} and ${a.toLowerCase()}`, { role: "employer" });
  assert.equal(r.intent, "run_payroll");
  assert.deepEqual(r.args.employees, [a.toLowerCase()]);
});

test("intent: 雇主消息只给地址（无关键词）也能解析为 run_payroll", () => {
  const a = "0x1111111111111111111111111111111111111111";
  const r = parseIntent(a, { role: "employer" });
  assert.equal(r.intent, "run_payroll");
  assert.deepEqual(r.args.employees, [a]);
  assert.equal(r.confidence, 0.6);
});

test("intent: 英文 compliance flags → compliance_scan", () => {
  const r = parseIntent("Check the public compliance flags please", { role: "employer" });
  assert.equal(r.intent, "compliance_scan");
  assert.equal(r.tool, "agent.complianceScan");
});

test("intent: 中文 合规标志 → compliance_scan", () => {
  const r = parseIntent("看一下合规标志", { role: "employer" });
  assert.equal(r.intent, "compliance_scan");
});

test("intent: 英文 audit report → audit_report（优先级高于 compliance）", () => {
  const r = parseIntent("Generate an audit report with compliance flags", { role: "employer" });
  assert.equal(r.intent, "audit_report");
  assert.equal(r.tool, "agent.auditReport");
});

test("intent: 中文 审计报告 → audit_report", () => {
  const r = parseIntent("帮我生成一份审计报告", { role: "employer" });
  assert.equal(r.intent, "audit_report");
  assert.equal(r.lang, "zh");
});

test("intent: 雇主无关文本 → unknown", () => {
  const r = parseIntent("hello world how are you", { role: "employer" });
  assert.equal(r.intent, "unknown");
  assert.equal(r.tool, null);
  assert.equal(r.confidence, 0.2);
});

test("intent: 员工 salary → query_salary", () => {
  const r = parseIntent("How much is my salary?", { role: "employee" });
  assert.equal(r.intent, "query_salary");
  assert.equal(r.tool, "payroll.querySalary");
});

test("intent: 员工 月薪 → query_salary", () => {
  const r = parseIntent("我的月薪是多少", { role: "employee" });
  assert.equal(r.intent, "query_salary");
});

test("intent: 员工 每期薪资 → query_salary", () => {
  const r = parseIntent("我的每期薪资是多少", { role: "employee" });
  assert.equal(r.intent, "query_salary");
});

test("intent: employee 'salary per period' → query_salary", () => {
  const r = parseIntent("What is my salary per period?", { role: "employee" });
  assert.equal(r.intent, "query_salary");
});

test("intent: 员工 claimable → query_claimable（优先于 salary）", () => {
  const r = parseIntent("How much salary can I claim now?", { role: "employee" });
  assert.equal(r.intent, "query_claimable");
});

test("intent: 员工 待领 → query_claimable", () => {
  assert.equal(parseIntent("我待领多少钱", { role: "employee" }).intent, "query_claimable");
  assert.equal(parseIntent("我可以领多少", { role: "employee" }).intent, "query_claimable");
});

test("intent: 员工 withdrawn → query_withdrawn", () => {
  const r = parseIntent("What have I withdrawn so far?", { role: "employee" });
  assert.equal(r.intent, "query_withdrawn");
  assert.equal(parseIntent("我已经领了多少", { role: "employee" }).intent, "query_withdrawn");
});

test("intent: 员工 payslip → query_payslip", () => {
  assert.equal(parseIntent("Show my payslip", { role: "employee" }).intent, "query_payslip");
  assert.equal(parseIntent("我的工资条", { role: "employee" }).intent, "query_payslip");
});

test("intent: 员工 wallet → query_wallet", () => {
  assert.equal(parseIntent("What is my wallet balance?", { role: "employee" }).intent, "query_wallet");
  assert.equal(parseIntent("我的 cUSDC 余额", { role: "employee" }).intent, "query_wallet");
});

test("intent: 员工说发工资不触发雇主意图（角色隔离）", () => {
  const r = parseIntent("Run payroll for everyone", { role: "employee" });
  assert.equal(r.intent, "unknown");
});

test("helper: detectLang / normalizeText / extractAddresses", () => {
  assert.equal(detectLang("你好"), "zh");
  assert.equal(detectLang("hello"), "en");
  assert.equal(normalizeText("  a   b\u3000c "), "a b c");
  assert.deepEqual(extractAddresses("no addresses here"), []);
  const addr = "0x" + "aB".repeat(20);
  assert.deepEqual(extractAddresses(`to ${addr} and ${addr.toLowerCase()}`), [addr.toLowerCase()]);
});
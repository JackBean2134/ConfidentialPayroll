import { test } from "node:test";
import assert from "node:assert/strict";
import { buildAuditReport } from "../src/audit.mjs";

const SAMPLE = {
  generatedAt: "2026-12-23 08:30:00 UTC",
  payroll: "0xe0387af326B30204e280f8EAc35337E0878E491d",
  agent: "0x5345e8082E50081D023661212fA24f2142e71cAd",
  employer: "0x53e5029aB31A67FbBB9EF025b09C6288e9C1b746",
  auditor: "0x227a462F0ed0e5DcD3e546bfDc5C315d493AB67b",
  employees: [
    { address: "0xeddaB3afB159F7dCFC8eCAa949Aa8E5784CD5d44", published: true, lastPaySuccess: true },
    { address: "0x35B5b9d2CA0fDd26Ecf90d9052c22D4EA6c4C7bA", published: true, lastPaySuccess: true },
    { address: "0x1111111111111111111111111111111111111111", published: true, lastPaySuccess: false },
    { address: "0x2222222222222222222222222222222222222222", published: false, lastPaySuccess: null },
  ],
  settlements: [
    { id: 0, executor: "0x53F036C270BeaD1A95A0abdFE352963Af6E1A8C6", timestamp: 1798013474, employeeCount: 1, memo: "NL: run December payroll for employee" },
    { id: 1, executor: "0x53F036C270BeaD1A95A0abdFE352963Af6E1A8C6", timestamp: 1798013500, employeeCount: 2, memo: "NL: pay bob and carol" },
  ],
  reportsAnchored: [{ id: 0, reportHash: "0xabc", uri: "agent://report/1" }],
  pool: 0n,
  custody: 14000_000_000n,
};

test("audit: stats 统计正确（发布/成功/失败/未发布/结算/锚定）", () => {
  const r = buildAuditReport(SAMPLE, { lang: "zh" });
  assert.equal(r.stats.employees, 4);
  assert.equal(r.stats.flagsPublished, 3);
  assert.equal(r.stats.paidOk, 2);
  assert.equal(r.stats.paidFailed, 1);
  assert.equal(r.stats.unpublished, 1);
  assert.equal(r.stats.settlements, 2);
  assert.equal(r.stats.reportsAnchored, 1);
  assert.equal(r.lang, "zh");
});

test("audit: 中文报告包含标题、表格行与失败提示", () => {
  const r = buildAuditReport(SAMPLE, { lang: "zh" });
  assert.match(r.markdown, /^# ConfidentialPayroll · AI 审计报告/);
  assert.match(r.markdown, /0xedda…5d44/);
  assert.match(r.markdown, /❌ 失败/);
  assert.match(r.markdown, /尚未发布公开合规标志/);
  assert.match(r.markdown, /NL: pay bob and carol/);
  assert.match(r.markdown, /资金对账.*无缺口/);
});

test("audit: 英文报告使用英文模板", () => {
  const r = buildAuditReport(SAMPLE, { lang: "en" });
  assert.match(r.markdown, /^# ConfidentialPayroll · AI Audit Report/);
  assert.match(r.markdown, /## 4\. Findings & recommendations/);
  assert.match(r.markdown, /last pay FAILED/);
  assert.match(r.markdown, /Treasury reconciliation/);
  assert.match(r.summary, /4 registered employees/);
});

test("audit: 空数据也生成合法报告", () => {
  const r = buildAuditReport({}, { lang: "zh" });
  assert.match(r.markdown, /_暂无员工_/);
  assert.match(r.markdown, /_暂无自动结算_/);
  assert.match(r.markdown, /尚无自动结算记录/);
  assert.equal(r.stats.employees, 0);
});

test("audit: 资金对账异常时给出告警", () => {
  const r = buildAuditReport({ ...SAMPLE, pool: 20000_000_000n, custody: 5000_000_000n }, { lang: "zh" });
  assert.ok(r.findings.some((f) => f.includes("资金对账异常")));
});

test("audit: 确定性——同输入两次输出完全一致", () => {
  const a = buildAuditReport(SAMPLE, { lang: "zh" });
  const b = buildAuditReport(JSON.parse(JSON.stringify({ ...SAMPLE, pool: "0", custody: "14000000000" })), { lang: "zh" });
  assert.equal(a.markdown, b.markdown);
});

test("audit: 已锚定报告时不再提示「尚无报告」", () => {
  const r = buildAuditReport(SAMPLE, { lang: "zh" });
  assert.ok(!r.findings.some((f) => f.includes("尚无审计报告哈希")));
  assert.ok(r.findings.some((f) => f.includes("锚定")));
});
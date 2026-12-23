#!/usr/bin/env node
/**
 * e2e/agent-e2e.mjs — AI Agent 层端到端验证（BSC 测试网 chainId 97）
 *
 * 前置：在同一份「全新」的 ConfidentialPayroll v1.2 上先跑完 e2e/confidential-e2e.mjs（经典流程，40 条断言），
 *      此时状态为：pool = 2000 cUSDC，employee 已领 6000、bob 已领 2000，auditor 已设置并已披露，employees = [employee, bob]。
 *
 * 本脚本验证 PayrollAgent（策略网关 + 结算登记）与 Agent 能力：
 *   [1] 检查部署关系（payroll.isAgent(agent)=true、owner/executor/policy），给 executor 充 gas，充值 9000、新增员工 carol(1000)/dave(1,000,000)
 *   [2] 雇主公开员工合规标志（publishLastPayResult），Agent 读取 complianceFlags 并做 public decrypt
 *   [3] 策略负向用例（均用 eth_call 模拟，不发交易）：NotExecutor / BatchTooLarge / EmptyBatch / EmployeeNotAllowed / AgentPaused
 *   [4] Run 1：executor → PayrollAgent.executePayroll([employee], "NL: ...") —— 真实自动结算 tx #1
 *   [5] Run 2：[bob, carol] —— 自动结算 tx #2
 *   [6] Run 3：[dave]（月薪 1,000,000 > 池子）→ paid = 加密 0，公开合规标志 = false —— 自动结算 tx #3
 *   [7] Run 4：[employee, bob]（含冷却期 CooldownActive 模拟）—— 自动结算 tx #4
 *   [8] 充值 3000 → Run 5：[employee] —— 自动结算 tx #5；随后 employee claim 真实出金
 *   [9] recordAuditReport 锚定审计报告哈希（+ 重复哈希被拒）
 *   [10] 结果写入 agent/bench/agent-e2e-result.json（交易哈希 / gasUsed / 延迟），供 README 压测表引用
 *
 * 运行：NODE_USE_ENV_PROXY=1 node e2e/agent-e2e.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createPublicClient,
  createWalletClient,
  http,
  parseAbi,
  getAddress,
  formatUnits,
  keccak256,
  toHex,
  parseEther,
} from "viem";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import { bscTestnet as bscTestnetViem } from "viem/chains";
import { createConfig } from "@zama-fhe/sdk/viem";
import { ZamaSDK, memoryStorage } from "@zama-fhe/sdk";
import { node } from "@zama-fhe/sdk/node";
import { bscTestnet } from "@zama-fhe/sdk/chains";

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, "..");

// ---------- .env ----------
const ENV = {};
for (const raw of fs.readFileSync(path.join(ROOT, ".env"), "utf8").split(/\r?\n/)) {
  const line = raw.trim();
  if (!line || line.startsWith("#")) continue;
  const i = line.indexOf("=");
  if (i > 0) ENV[line.slice(0, i).trim()] = line.slice(i + 1).trim();
}
for (const k of ["BSC_TESTNET_RPC", "CONTRACT_ADDRESS", "AGENT_ADDRESS", "PRIVATE_KEY", "EMPLOYEE_PRIVATE_KEY", "AUDITOR_PRIVATE_KEY", "AGENT_PRIVATE_KEY"]) {
  if (!ENV[k]) throw new Error(`.env 缺少 ${k}`);
}
const RPC = ENV.BSC_TESTNET_RPC;
const CONTRACT = getAddress(ENV.CONTRACT_ADDRESS);
const AGENT = getAddress(ENV.AGENT_ADDRESS);
const ONE = 1_000_000n;
const ZERO_HANDLE = `0x${"0".repeat(64)}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- ABIs ----------
const PAYROLL_ABI = parseAbi([
  "function fund(bytes32 encAmount, bytes proof)",
  "function setEmployeeSalary(address employee, bytes32 encSalary, bytes proof)",
  "function paySalaryBatch(address[] employees)",
  "function publishLastPayResult(address employee)",
  "function isLastPayResultPublic(address employee) view returns (bool)",
  "function lastPaySuccessOf(address employee) view returns (bytes32)",
  "function salaryOf(address employee) view returns (bytes32)",
  "function claimableOf(address employee) view returns (bytes32)",
  "function withdrawnOf(address employee) view returns (bytes32)",
  "function pool() view returns (bytes32)",
  "function tokenBalance() view returns (bytes32)",
  "function employeesCount() view returns (uint256)",
  "function employees() view returns (address[])",
  "function isAgent(address) view returns (bool)",
  "function owner() view returns (address)",
  "function employer() view returns (address)",
  "function auditor() view returns (address)",
  "function claim()",
]);

const AGENT_ABI = parseAbi([
  "function executePayroll(address[] employees, string memo) returns (uint256)",
  "function recordAuditReport(bytes32 reportHash, string uri) returns (uint256)",
  "function setPolicy(uint16 maxBatch, uint32 cooldown, bool paused)",
  "function setAllowlist(address[] accounts, bool allowed)",
  "function setUseAllowlist(bool enabled)",
  "function payroll() view returns (address)",
  "function owner() view returns (address)",
  "function executor() view returns (address)",
  "function paused() view returns (bool)",
  "function maxBatch() view returns (uint16)",
  "function cooldown() view returns (uint32)",
  "function useAllowlist() view returns (bool)",
  "function isAllowed(address) view returns (bool)",
  "function lastRunAt() view returns (uint64)",
  "function settlementCount() view returns (uint256)",
  "function reportCount() view returns (uint256)",
  "function lastPaidAt(address) view returns (uint64)",
  "function nextAvailableAt() view returns (uint256)",
  "function canRun(uint256 batchSize) view returns (bool ok, bytes4 reason)",
  "function complianceFlags(address[] employees) view returns (bool[] memory)",
  "function settlement(uint256 id) view returns ((address executor, uint64 timestamp, uint16 employeeCount, bytes32 memoHash, string memo))",
  "function report(uint256 id) view returns ((address publisher, uint64 timestamp, bytes32 reportHash, string uri))",
  "error NotOwner()",
  "error NotExecutor()",
  "error AgentPaused()",
  "error EmptyBatch()",
  "error BatchTooLarge()",
  "error CooldownActive(uint256 availableAt)",
  "error EmployeeNotAllowed(address employee)",
  "error AlreadyRecorded()",
]);

const CUSDCMOCK_ABI = parseAbi([
  "function confidentialBalanceOf(address account) view returns (bytes32)",
]);

// ---------- 断言 / 工具 ----------
const report = {
  startedAt: new Date().toISOString(),
  contract: CONTRACT,
  agent: AGENT,
  txs: [],
  settlements: [],
  policyChecks: [],
  asserts: 0,
};
let passed = 0;
function assertEq(actual, expected, label) {
  if (String(actual).toLowerCase() !== String(expected).toLowerCase()) {
    throw new Error(`断言失败 [${label}]: 期望 ${expected}，实际 ${actual}`);
  }
  passed++;
  console.log(`  ✅ ${label} = ${String(actual)}`);
}
function assertTrue(cond, label) {
  if (!cond) throw new Error(`断言失败 [${label}]`);
  passed++;
  console.log(`  ✅ ${label}`);
}
function toBool(v) {
  if (typeof v === "boolean") return v;
  if (typeof v === "bigint") return v !== 0n;
  if (typeof v === "number") return v !== 0;
  const s = String(v).toLowerCase();
  if (s === "true") return true;
  if (s === "false") return false;
  try {
    return BigInt(s) !== 0n;
  } catch {
    return false;
  }
}
const usdc = (v) => `${formatUnits(BigInt(v), 6)} cUSDC`;
const isZeroHandle = (h) => String(h).toLowerCase() === ZERO_HANDLE;
const field = (o, name, idx) => (o && o[name] !== undefined ? o[name] : o?.[idx]);

function makeActor(name, pk) {
  const account = privateKeyToAccount(pk);
  const transport = http(RPC, { timeout: 180_000 });
  const publicClient = createPublicClient({ chain: bscTestnetViem, transport });
  const walletClient = createWalletClient({ account, chain: bscTestnetViem, transport });
  const chain = { ...bscTestnet, network: RPC };
  const config = createConfig({
    chains: [chain],
    publicClient,
    walletClient,
    storage: memoryStorage,
    relayers: { [chain.id]: node() },
  });
  const sdk = new ZamaSDK(config);
  return { name, account, address: account.address, sdk, publicClient, walletClient };
}

function gasOf(receipt) {
  const gasUsed = BigInt(receipt.gasUsed ?? 0n);
  const price = BigInt(receipt.effectiveGasPrice ?? receipt.gasPrice ?? 1_000_000_000n);
  return { gasUsed, gasPrice: price, costWei: gasUsed * price };
}

async function sendRaw(actor, address, abi, functionName, args = [], label = "") {
  const signer = actor.sdk.signer;
  if (!signer) throw new Error(`${actor.name}: sdk.signer 不存在`);
  const t0 = performance.now();
  const txHash = await signer.writeContract({ address, abi, functionName, args });
  const receipt = await actor.sdk.provider.waitForTransactionReceipt(txHash);
  const ms = Math.round(performance.now() - t0);
  const ok = receipt.status === "success" || receipt.status === 1 || receipt.status === "0x1";
  if (!ok) throw new Error(`${actor.name}.${functionName} 交易失败: ${txHash} status=${receipt.status}`);
  const g = gasOf(receipt);
  console.log(`  [${actor.name}] ${functionName} → tx ${txHash.slice(0, 18)}… @ block ${receipt.blockNumber} gasUsed ${g.gasUsed}`);
  if (label) {
    report.txs.push({
      label,
      actor: actor.name,
      functionName,
      hash: txHash,
      block: Number(receipt.blockNumber),
      gasUsed: g.gasUsed.toString(),
      gasPriceWei: g.gasPrice.toString(),
      costTbnb: formatUnits(g.costWei, 18),
      latencyMs: ms,
    });
  }
  return { receipt, txHash, ms };
}
const sendPayroll = (actor, fn, args = [], label = "") => sendRaw(actor, CONTRACT, PAYROLL_ABI, fn, args, label);
const sendAgent = (actor, fn, args = [], label = "") => sendRaw(actor, AGENT, AGENT_ABI, fn, args, label);

async function readPayroll(actor, fn, args = []) {
  return await actor.publicClient.readContract({ address: CONTRACT, abi: PAYROLL_ABI, functionName: fn, args });
}
async function readAgent(actor, fn, args = []) {
  return await actor.publicClient.readContract({ address: AGENT, abi: AGENT_ABI, functionName: fn, args });
}

async function decryptHandle(actor, handle, label, contractAddress = CONTRACT) {
  if (isZeroHandle(handle)) {
    console.log(`  🔓 ${actor.name} 解密 ${label} = (未初始化句柄 0x0 → 0)`);
    return 0n;
  }
  let lastErr;
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const out = await actor.sdk.decryption.decryptValues([{ encryptedValue: handle, contractAddress }]);
      const v = out[handle];
      console.log(`  🔓 ${actor.name} 解密 ${label} = ${String(v)}`);
      return v;
    } catch (e) {
      lastErr = e;
      console.log(`  ⏳ ${actor.name} 解密 ${label} 第 ${attempt} 次失败，重试: ${String(e?.shortMessage ?? e?.message ?? e).replace(/\s+/g, " ").slice(0, 100)}`);
      await sleep(4000);
    }
  }
  throw lastErr;
}
async function decryptU64(actor, handle, label, contractAddress = CONTRACT) {
  return BigInt(await decryptHandle(actor, handle, label, contractAddress));
}
async function decryptTokenBal(actor, who, label) {
  const h = await actor.publicClient.readContract({ address: getAddress("0xbD875FBC6048461f703691793049Da082CeF9e78"), abi: CUSDCMOCK_ABI, functionName: "confidentialBalanceOf", args: [who] });
  return decryptU64(actor, h, label, getAddress("0xbD875FBC6048461f703691793049Da082CeF9e78"));
}

/** 公开解密一个 ebool 合规标志（任何地址都能做，不需要 ACL / 钱包签名） */
async function publicDecryptBool(actor, handle, label) {
  let lastErr;
  for (let attempt = 1; attempt <= 5; attempt++) {
    try {
      const out = await actor.sdk.decryption.decryptPublicValues([handle], { proof: false });
      const b = toBool(out[handle]);
      console.log(`  🌐 public decrypt ${label} = ${b}`);
      return b;
    } catch (e) {
      lastErr = e;
      console.log(`  ⏳ public decrypt ${label} 第 ${attempt} 次失败，重试: ${String(e?.shortMessage ?? e?.message ?? e).replace(/\s+/g, " ").slice(0, 100)}`);
      await sleep(3000);
    }
  }
  throw lastErr;
}

async function encryptUint64(actor, value) {
  const { encryptedValues, inputProof } = await actor.sdk.encrypt({
    values: [{ value: BigInt(value), type: "euint64" }],
    contractAddress: CONTRACT,
    userAddress: actor.address,
  });
  return { enc: encryptedValues[0], proof: inputProof };
}

/** 用 eth_call 模拟调用，断言它以 expectedName 自定义错误 revert */
async function expectRevert(actor, address, abi, functionName, args, expectedName, label) {
  let reverted = false;
  let seen = "";
  try {
    await actor.publicClient.simulateContract({ address, abi, functionName, args, account: actor.account });
  } catch (e) {
    reverted = true;
    seen = JSON.stringify({
      errorName: e?.cause?.data?.errorName ?? e?.data?.errorName ?? e?.cause?.errorName ?? "",
      short: e?.shortMessage ?? "",
      msg: String(e?.message ?? e).slice(0, 300),
    });
  }
  assertTrue(reverted, `${label}：被拒绝（未发交易）`);
  assertTrue(seen.includes(expectedName), `${label}：拒绝原因 = ${expectedName}`);
  report.policyChecks.push({ label, expected: expectedName, ok: reverted && seen.includes(expectedName) });
}

/** 等冷却期结束（按链上区块时间判断） */
async function waitCooldown(executor) {
  const availableAt = await readAgent(executor, "nextAvailableAt");
  if (availableAt === 0n) return;
  console.log(`  ⏳ 等待冷却期结束（nextAvailableAt=${availableAt}）...`);
  for (let i = 0; i < 40; i++) {
    const blk = await executor.publicClient.getBlock({ blockTag: "latest" });
    if (blk.timestamp > availableAt + 1n) return;
    await sleep(2000);
  }
  throw new Error("等待冷却期超时");
}

async function main() {
  console.log("========================================================");
  console.log("ConfidentialPayroll v1.2 · PayrollAgent 端到端验证（BSC Testnet 97）");
  console.log("Payroll :", CONTRACT);
  console.log("Agent   :", AGENT);
  console.log("========================================================");

  const employer = makeActor("employer", ENV.PRIVATE_KEY);
  const employee = makeActor("employee", ENV.EMPLOYEE_PRIVATE_KEY);
  const auditor = makeActor("auditor", ENV.AUDITOR_PRIVATE_KEY);
  const executor = makeActor("executor", ENV.AGENT_PRIVATE_KEY);
  const carol = makeActor("carol", generatePrivateKey());
  const dave = makeActor("dave", generatePrivateKey());
  console.log("employer:", employer.address);
  console.log("employee:", employee.address);
  console.log("executor:", executor.address);
  console.log("carol   :", carol.address, "(新员工 1000 cUSDC)");
  console.log("dave    :", dave.address, "(新员工 1,000,000 cUSDC，用于池子不足场景)");

  // ---------- [1] 部署关系与准备 ----------
  console.log("\n[1] 检查 PayrollAgent 部署关系；给 executor 充 gas；充值 9000；新增 carol / dave");
  const employeeCusdcBase = await decryptTokenBal(employee, employee.address, "employee cUSDCMock 基线");
  {
    assertEq(await readAgent(employer, "payroll"), CONTRACT, "agent.payroll() = ConfidentialPayroll");
    assertEq(await readAgent(employer, "owner"), employer.address, "agent.owner() = employer");
    assertEq(await readAgent(employer, "executor"), executor.address, "agent.executor() = AI executor EOA");
    assertEq(await readAgent(employer, "maxBatch"), 3n, "agent.maxBatch()");
    assertEq(await readAgent(employer, "cooldown"), 15n, "agent.cooldown() (秒)");
    assertEq(await readAgent(employer, "paused"), false, "agent.paused()");
    assertEq(await readAgent(employer, "useAllowlist"), false, "agent.useAllowlist()");
    assertEq(await readPayroll(employer, "isAgent", [AGENT]), true, "payroll.isAgent(agent) = true");
    assertEq(await readPayroll(employer, "employeesCount"), 2n, "employeesCount = 2（classic e2e 后）");
    assertEq(await readAgent(employer, "settlementCount"), 0n, "agent.settlementCount() = 0");

    // executor 需要 tBNB 付 gas
    const execBal = await executor.publicClient.getBalance({ address: executor.address });
    console.log(`  executor tBNB 余额 = ${formatUnits(execBal, 18)}`);
    if (execBal < parseEther("0.05")) {
      const h = await employer.walletClient.sendTransaction({ to: executor.address, value: parseEther("0.08") });
      const r = await employer.publicClient.waitForTransactionReceipt({ hash: h });
      console.log(`  [employer] 给 executor 转 0.08 tBNB → tx ${h}`);
      report.txs.push({ label: "fund executor gas 0.08 tBNB", actor: "employer", functionName: "transfer", hash: h, block: Number(r.blockNumber), gasUsed: String(r.gasUsed) });
    }
    for (const a of [carol, dave]) {
      const h = await employer.walletClient.sendTransaction({ to: a.address, value: parseEther("0.01") });
      await employer.publicClient.waitForTransactionReceipt({ hash: h });
      console.log(`  [employer] 给 ${a.name} 转 0.01 tBNB → tx ${h}`);
    }

    // 再充值 9000 cUSDC 到资金池（classic e2e 结束时 pool = 2000）
    {
      const { enc, proof } = await encryptUint64(employer, 9000n * ONE);
      await sendPayroll(employer, "fund", [enc, proof], "fund 9000 cUSDC");
    }
    assertEq(await decryptU64(employer, await readPayroll(employer, "pool"), "pool"), 11000n * ONE, "pool = 11000 cUSDC（2000 + 9000）");

    // 新员工：carol 1000、dave 1,000,000（大于资金池）
    {
      const { enc, proof } = await encryptUint64(employer, 1000n * ONE);
      await sendPayroll(employer, "setEmployeeSalary", [carol.address, enc, proof], "setEmployeeSalary(carol, 1000)");
    }
    {
      const { enc, proof } = await encryptUint64(employer, 1_000_000n * ONE);
      await sendPayroll(employer, "setEmployeeSalary", [dave.address, enc, proof], "setEmployeeSalary(dave, 1000000)");
    }
    assertEq(await readPayroll(employer, "employeesCount"), 4n, "employeesCount = 4");
    const list = await readPayroll(employer, "employees");
    assertEq(list.length, 4, "employees() 返回 4 个地址");
  }

  // ---------- [2] 公开合规标志 + Agent 读取 ----------
  console.log("\n[2] 雇主发布公共合规标志 → Agent 读取 complianceFlags + public decrypt");
  {
    const emps = await readPayroll(employer, "employees");
    const bobAddr = emps[1];
    await sendPayroll(employer, "publishLastPayResult", [employee.address], "publishLastPayResult(employee)");
    await sendPayroll(employer, "publishLastPayResult", [bobAddr], "publishLastPayResult(bob)");

    assertEq(await readPayroll(employer, "isLastPayResultPublic", [employee.address]), true, "isLastPayResultPublic(employee) = true");
    assertEq(await readPayroll(employer, "isLastPayResultPublic", [bobAddr]), true, "isLastPayResultPublic(bob) = true");
    assertEq(await readPayroll(employer, "isLastPayResultPublic", [carol.address]), false, "isLastPayResultPublic(carol) = false（尚未发布）");

    const flags = await readAgent(executor, "complianceFlags", [[employee.address, bobAddr, carol.address]]);
    assertEq(flags[0], true, "agent.complianceFlags()[0] employee = true");
    assertEq(flags[1], true, "agent.complianceFlags()[1] bob = true");
    assertEq(flags[2], false, "agent.complianceFlags()[2] carol = false");

    const flagHandle = await readPayroll(executor, "lastPaySuccessOf", [employee.address]);
    const flagVal = await publicDecryptBool(executor, flagHandle, "lastPaySuccess(employee)");
    assertTrue(flagVal === true, "public decrypt lastPaySuccess(employee) = true（任何人可验证）");
  }

  // ---------- [3] 策略负向用例（全部 eth_call 模拟） ----------
  console.log("\n[3] 策略负向用例（模拟，不发交易）");
  {
    const one = [employee.address];
    // 非 executor / 非 owner 调用 → NotExecutor
    await expectRevert(employee, AGENT, AGENT_ABI, "executePayroll", [one, "hack"], "NotExecutor", "非授权地址调用 executePayroll");

    // 超出 maxBatch → BatchTooLarge
    const four = [employee.address, carol.address, dave.address, (await readPayroll(employer, "employees"))[1]];
    await expectRevert(executor, AGENT, AGENT_ABI, "executePayroll", [four, "too many"], "BatchTooLarge", "批量 4 > maxBatch 3");

    // 空批量 → EmptyBatch
    await expectRevert(executor, AGENT, AGENT_ABI, "executePayroll", [[], "empty"], "EmptyBatch", "空批量");

    // 暂停 → AgentPaused
    await sendAgent(employer, "setPolicy", [3, 15, true], "setPolicy(3, 15, paused=true)");
    await expectRevert(executor, AGENT, AGENT_ABI, "executePayroll", [one, "paused"], "AgentPaused", "策略暂停时 executePayroll");
    await sendAgent(employer, "setPolicy", [3, 15, false], "setPolicy(3, 15, paused=false)");

    // 白名单 → EmployeeNotAllowed
    await sendAgent(employer, "setAllowlist", [[employee.address], true], "setAllowlist([employee], true)");
    await sendAgent(employer, "setUseAllowlist", [true], "setUseAllowlist(true)");
    await expectRevert(executor, AGENT, AGENT_ABI, "executePayroll", [[carol.address], "not allowlisted"], "EmployeeNotAllowed", "白名单模式：carol 不在白名单");
    await sendAgent(employer, "setUseAllowlist", [false], "setUseAllowlist(false)");
  }

  // ---------- [4] 自动结算 Run 1：executor → executePayroll([employee]) ----------
  console.log("\n[4] Run 1：executor 通过 PayrollAgent 自动结算 [employee]（NL: run December payroll for employee）");
  {
    const before = await readAgent(executor, "settlementCount");
    const who = [employee.address];
    const memo = "NL: run December payroll for employee";
    const res = await sendAgent(executor, "executePayroll", [who, memo], "auto settlement #1: executePayroll([employee])");
    assertEq(await readAgent(executor, "settlementCount"), before + 1n, "settlementCount = 1");
    const s = await readAgent(executor, "settlement", [0n]);
    const sExecutor = field(s, "executor", 0);
    const sCount = field(s, "employeeCount", 2);
    const sMemo = field(s, "memo", 4);
    assertEq(sExecutor, executor.address, "settlement[0].executor = executor");
    assertEq(sCount, 1n, "settlement[0].employeeCount = 1");
    assertEq(sMemo, memo, "settlement[0].memo 原样上链");
    assertEq(await readAgent(executor, "lastPaidAt", [employee.address]), field(s, "timestamp", 1), "lastPaidAt(employee) = block timestamp");
    assertEq(await decryptU64(employer, await readPayroll(employer, "pool"), "pool"), 8000n * ONE, "run1 后 pool = 8000 cUSDC");
    assertEq(await decryptU64(employee, await readPayroll(employee, "claimableOf", [employee.address]), "employee claimable"), 3000n * ONE, "employee claimable = 3000 cUSDC");

    report.settlements.push({
      id: 0,
      txHash: res.txHash,
      block: Number(res.receipt.blockNumber),
      employeeCount: 1,
      memo,
      gasUsed: gasOf(res.receipt).gasUsed.toString(),
      gasPriceWei: gasOf(res.receipt).gasPrice.toString(),
      costTbnb: formatUnits(gasOf(res.receipt).costWei, 18),
      latencyMs: res.ms,
    });

    // 冷却期内再次结算 → CooldownActive
    await expectRevert(executor, AGENT, AGENT_ABI, "executePayroll", [who, "too early"], "CooldownActive", "冷却期内再次 executePayroll");

    // 发布 employee 的新一轮合规标志并公开解密
    await sendPayroll(employer, "publishLastPayResult", [employee.address], "publishLastPayResult(employee) after run1");
    const flag = await publicDecryptBool(executor, await readPayroll(executor, "lastPaySuccessOf", [employee.address]), "lastPaySuccess(employee) after run1");
    assertTrue(flag === true, "run1 后公开合规标志 = true");
  }

  // ---------- [5] Run 2：[bob, carol] ----------
  await waitCooldown(executor);
  console.log("\n[5] Run 2：executor 自动结算 [bob, carol]（NL: pay bob and carol）");
  {
    const emps = await readPayroll(employer, "employees");
    const bobAddr = emps[1];
    const who = [bobAddr, carol.address];
    const memo = "NL: pay bob and carol";
    const res = await sendAgent(executor, "executePayroll", [who, memo], "auto settlement #2: executePayroll([bob, carol])");
    assertEq(await readAgent(executor, "settlementCount"), 2n, "settlementCount = 2");
    assertEq(await decryptU64(employer, await readPayroll(employer, "pool"), "pool"), 5000n * ONE, "run2 后 pool = 5000 cUSDC");
    assertEq(await decryptU64(carol, await readPayroll(carol, "claimableOf", [carol.address]), "carol claimable"), 1000n * ONE, "carol claimable = 1000 cUSDC");
    assertEq(await decryptU64(employer, await readPayroll(employer, "claimableOf", [bobAddr]), "bob claimable"), 2000n * ONE, "bob claimable = 2000 cUSDC");

    report.settlements.push({
      id: 1,
      txHash: res.txHash,
      block: Number(res.receipt.blockNumber),
      employeeCount: 2,
      memo,
      gasUsed: gasOf(res.receipt).gasUsed.toString(),
      gasPriceWei: gasOf(res.receipt).gasPrice.toString(),
      costTbnb: formatUnits(gasOf(res.receipt).costWei, 18),
      latencyMs: res.ms,
    });

    await sendPayroll(employer, "publishLastPayResult", [bobAddr], "publishLastPayResult(bob)");
    await sendPayroll(employer, "publishLastPayResult", [carol.address], "publishLastPayResult(carol)");
    assertTrue((await publicDecryptBool(executor, await readPayroll(executor, "lastPaySuccessOf", [bobAddr]), "lastPaySuccess(bob)")) === true, "bob 公开合规标志 = true");
    assertTrue((await publicDecryptBool(executor, await readPayroll(executor, "lastPaySuccessOf", [carol.address]), "lastPaySuccess(carol)")) === true, "carol 公开合规标志 = true");
  }

  // ---------- [6] Run 3：[dave] 池子不足 → 加密 0 且公开标志 = false ----------
  await waitCooldown(executor);
  console.log("\n[6] Run 3：executor 自动结算 [dave]（月薪 1,000,000 > 池子 5000 → paid = 加密 0）");
  {
    const who = [dave.address];
    const memo = "NL: pay dave";
    const res = await sendAgent(executor, "executePayroll", [who, memo], "auto settlement #3: executePayroll([dave]) insufficient pool");
    assertEq(await readAgent(executor, "settlementCount"), 3n, "settlementCount = 3");
    assertEq(await decryptU64(employer, await readPayroll(employer, "pool"), "pool"), 5000n * ONE, "run3 后 pool 仍 5000 cUSDC（未支付）");
    assertEq(await decryptU64(employer, await readPayroll(employer, "claimableOf", [dave.address]), "dave claimable"), 0n, "dave claimable = 0 cUSDC");
    assertFalseDecrypt(await decryptHandle(employer, await readPayroll(employer, "lastPaySuccessOf", [dave.address]), "lastPaySuccess(dave)"), "employer 解密 lastPaySuccess(dave) = false");

    report.settlements.push({
      id: 2,
      txHash: res.txHash,
      block: Number(res.receipt.blockNumber),
      employeeCount: 1,
      memo,
      gasUsed: gasOf(res.receipt).gasUsed.toString(),
      gasPriceWei: gasOf(res.receipt).gasPrice.toString(),
      costTbnb: formatUnits(gasOf(res.receipt).costWei, 18),
      latencyMs: res.ms,
    });

    await sendPayroll(employer, "publishLastPayResult", [dave.address], "publishLastPayResult(dave)");
    const pub = await publicDecryptBool(executor, await readPayroll(executor, "lastPaySuccessOf", [dave.address]), "lastPaySuccess(dave) [public]");
    assertTrue(pub === false, "dave 公开合规标志 = false（公开可见的「未发成功」信号，供审计/放贷方验证）");
  }

  // ---------- [7] Run 4：[employee, bob] ----------
  await waitCooldown(executor);
  console.log("\n[7] Run 4：executor 自动结算 [employee, bob]（NL: batch run — employee and bob）");
  {
    const emps = await readPayroll(employer, "employees");
    const bobAddr = emps[1];
    const who = [employee.address, bobAddr];
    const memo = "NL: batch run — employee and bob";
    const res = await sendAgent(executor, "executePayroll", [who, memo], "auto settlement #4: executePayroll([employee, bob])");
    assertEq(await readAgent(executor, "settlementCount"), 4n, "settlementCount = 4");
    assertEq(await decryptU64(employer, await readPayroll(employer, "pool"), "pool"), 0n, "run4 后 pool = 0 cUSDC");
    assertEq(await decryptU64(employee, await readPayroll(employee, "claimableOf", [employee.address]), "employee claimable"), 6000n * ONE, "employee claimable 累计 = 6000 cUSDC");
    assertEq(await decryptU64(employer, await readPayroll(employer, "claimableOf", [bobAddr]), "bob claimable"), 4000n * ONE, "bob claimable 累计 = 4000 cUSDC");

    report.settlements.push({
      id: 3,
      txHash: res.txHash,
      block: Number(res.receipt.blockNumber),
      employeeCount: 2,
      memo,
      gasUsed: gasOf(res.receipt).gasUsed.toString(),
      gasPriceWei: gasOf(res.receipt).gasPrice.toString(),
      costTbnb: formatUnits(gasOf(res.receipt).costWei, 18),
      latencyMs: res.ms,
    });

    await sendPayroll(employer, "publishLastPayResult", [employee.address], "publishLastPayResult(employee) after run4");
    await sendPayroll(employer, "publishLastPayResult", [bobAddr], "publishLastPayResult(bob) after run4");
  }

  // ---------- [8] 充值 3000 → Run 5：[employee]；employee claim ----------
  console.log("\n[8] 雇主充值 3000 → Run 5：executor 自动结算 [employee]（NL: retry run after top-up）→ employee claim");
  {
    const { enc, proof } = await encryptUint64(employer, 3000n * ONE);
    await sendPayroll(employer, "fund", [enc, proof], "fund 3000 cUSDC");
    assertEq(await decryptU64(employer, await readPayroll(employer, "pool"), "pool"), 3000n * ONE, "充值后 pool = 3000 cUSDC");
  }
  await waitCooldown(executor);
  {
    const who = [employee.address];
    const memo = "NL: retry run after top-up";
    const res = await sendAgent(executor, "executePayroll", [who, memo], "auto settlement #5: executePayroll([employee]) after top-up");
    assertEq(await readAgent(executor, "settlementCount"), 5n, "settlementCount = 5");
    assertEq(await decryptU64(employer, await readPayroll(employer, "pool"), "pool"), 0n, "run5 后 pool = 0 cUSDC");
    assertEq(await decryptU64(employee, await readPayroll(employee, "claimableOf", [employee.address]), "employee claimable"), 9000n * ONE, "employee claimable 累计 = 9000 cUSDC（3000×3）");
    const custody = await decryptU64(employer, await readPayroll(employer, "tokenBalance"), "tokenBalance() 合约托管");
    assertEq(custody, 14000n * ONE, "合约真实托管 = 14000 cUSDC（= pool 0 + employee 9000 + bob 4000 + carol 1000 + dave 0）");

    report.settlements.push({
      id: 4,
      txHash: res.txHash,
      block: Number(res.receipt.blockNumber),
      employeeCount: 1,
      memo,
      gasUsed: gasOf(res.receipt).gasUsed.toString(),
      gasPriceWei: gasOf(res.receipt).gasPrice.toString(),
      costTbnb: formatUnits(gasOf(res.receipt).costWei, 18),
      latencyMs: res.ms,
    });

    await sendPayroll(employer, "publishLastPayResult", [employee.address], "publishLastPayResult(employee) after run5");
    assertTrue((await publicDecryptBool(executor, await readPayroll(executor, "lastPaySuccessOf", [employee.address]), "lastPaySuccess(employee) after run5")) === true, "run5 后 employee 公开合规标志 = true");
  }
  {
    // employee claim：真实 ERC-7984 出金
    await sendPayroll(employee, "claim", [], "employee claim 9000 cUSDC");
    const withdrawn = await decryptU64(employee, await readPayroll(employee, "withdrawnOf", [employee.address]), "employee withdrawn");
    assertEq(withdrawn, 15000n * ONE, "employee 已领累计 = 15000 cUSDC（classic 6000 + agent 9000）");
    const bal = await decryptTokenBal(employee, employee.address, "employee cUSDCMock 余额");
    assertEq(bal, employeeCusdcBase + 9000n * ONE, "employee cUSDCMock 余额 = 基线 + 9000");
    const custody = await decryptU64(employer, await readPayroll(employer, "tokenBalance"), "tokenBalance() 合约托管");
    assertEq(custody, 5000n * ONE, "claim 后合约托管 = 5000 cUSDC（bob 4000 + carol 1000）");
  }

  // ---------- [9] recordAuditReport ----------
  console.log("\n[9] executor 锚定审计报告哈希 recordAuditReport");
  {
    const reportText = [
      "ConfidentialPayroll Audit Report (agent-e2e)",
      `contract: ${CONTRACT}`,
      `agent: ${AGENT}`,
      `settlements: 5 | employee paid: 9000 cUSDC | dave shortfall: true`,
    ].join("\n");
    const hash = keccak256(toHex(reportText));
    const res = await sendAgent(executor, "recordAuditReport", [hash, "agent://report/agent-e2e-001"], "recordAuditReport #0");
    assertEq(await readAgent(executor, "reportCount"), 1n, "reportCount = 1");
    const r = await readAgent(executor, "report", [0n]);
    assertEq(field(r, "reportHash", 2), hash, "report[0].reportHash = keccak256(report)");
    assertEq(field(r, "publisher", 0), executor.address, "report[0].publisher = executor");
    assertEq(field(r, "uri", 3), "agent://report/agent-e2e-001", "report[0].uri");
    report.auditReport = { hash, uri: "agent://report/agent-e2e-001", txHash: res.txHash };

    await expectRevert(executor, AGENT, AGENT_ABI, "recordAuditReport", [hash, "agent://report/dup"], "AlreadyRecorded", "重复锚定同一报告哈希");
  }

  // ---------- [10] 汇总 ----------
  report.asserts = passed;
  report.finishedAt = new Date().toISOString();
  report.solution = {
    contract: CONTRACT,
    agent: AGENT,
    executor: executor.address,
    employee: employee.address,
    carol: carol.address,
    dave: dave.address,
  };
  const outDir = path.join(ROOT, "agent", "bench");
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, "agent-e2e-result.json"), JSON.stringify(report, null, 2));

  console.log(`\n🎉 Agent e2e 全部通过（${passed} 条断言）：5 笔自动结算交易 + public 合规标志 + 策略守卫 + 审计报告锚定`);
  console.log("   结果已写入 agent/bench/agent-e2e-result.json");
  for (const a of [employer, employee, auditor, executor, carol, dave]) {
    try { a.sdk.terminate(); } catch {}
  }
  process.exit(0);
}

function assertFalseDecrypt(v, label) {
  const b = toBool(v);
  if (b !== false) throw new Error(`断言失败 [${label}]: 期望 false，实际 ${v}`);
  passed++;
  console.log(`  ✅ ${label}`);
}

main().catch((e) => {
  console.error("\n❌ 失败:", e?.shortMessage ?? e?.message ?? e);
  if (e?.cause) {
    const c = e.cause;
    console.error("  cause:", c?.reason ?? c?.data?.errorName ?? c?.errorName ?? String(c?.message ?? c).slice(0, 400));
  }
  process.exit(1);
});
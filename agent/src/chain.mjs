/**
 * agent/src/chain.mjs — Agent 的链上「工具层」（Node 端）：读合规标志 / 触发自动发薪 / 读结算 / 解密资金池 / 员工查自己的密文薪资 / 锚定审计报告
 * 依赖：viem + @zama-fhe/sdk（与 e2e 相同的 node() relayer 配置）
 */
import fs from "node:fs";
import path from "node:path";
import { createPublicClient, createWalletClient, http, parseAbi, getAddress, keccak256, toHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { bscTestnet as bscTestnetViem } from "viem/chains";
import { createConfig } from "@zama-fhe/sdk/viem";
import { ZamaSDK, memoryStorage } from "@zama-fhe/sdk";
import { node } from "@zama-fhe/sdk/node";
import { bscTestnet } from "@zama-fhe/sdk/chains";

export const ZERO_HANDLE = `0x${"0".repeat(64)}`;
export const DEFAULT_CUSDC = "0xbD875FBC6048461f703691793049Da082CeF9e78";
export const isZeroHandle = (h) => String(h).toLowerCase() === ZERO_HANDLE;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const field = (o, name, idx) => (o && o[name] !== undefined ? o[name] : o?.[idx]);

export const PAYROLL_ABI = parseAbi([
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
  "function auditor() view returns (address)",
]);

export const AGENT_ABI = parseAbi([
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
  "function nextAvailableAt() view returns (uint256)",
  "function canRun(uint256 batchSize) view returns (bool ok, bytes4 reason)",
  "function complianceFlags(address[] employees) view returns (bool[] memory)",
  "function settlement(uint256 id) view returns ((address executor, uint64 timestamp, uint16 employeeCount, bytes32 memoHash, string memo))",
  "function report(uint256 id) view returns ((address publisher, uint64 timestamp, bytes32 reportHash, string uri))",
]);

const TOKEN_ABI = parseAbi(["function confidentialBalanceOf(address account) view returns (bytes32)"]);

/** 读取项目根目录 .env → object */
export function loadEnv(root) {
  const p = path.join(root, ".env");
  const out = {};
  if (!fs.existsSync(p)) return out;
  for (const raw of fs.readFileSync(p, "utf8").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const i = line.indexOf("=");
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out;
}

export function toBool(v) {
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

export function createAgentRuntime(env) {
  const RPC = env.BSC_TESTNET_RPC;
  const PAYROLL = getAddress(env.CONTRACT_ADDRESS);
  const AGENT = getAddress(env.AGENT_ADDRESS);
  const CUSDC = getAddress(env.CUSDC_ADDRESS || DEFAULT_CUSDC);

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

  const employer = makeActor("employer", env.PRIVATE_KEY);
  const executor = env.AGENT_PRIVATE_KEY ? makeActor("executor", env.AGENT_PRIVATE_KEY) : null;
  const employee = env.EMPLOYEE_PRIVATE_KEY ? makeActor("employee", env.EMPLOYEE_PRIVATE_KEY) : null;
  const reader = employer.publicClient;

  async function readPayroll(fn, args = []) {
    return reader.readContract({ address: PAYROLL, abi: PAYROLL_ABI, functionName: fn, args });
  }
  async function readAgent(fn, args = []) {
    return reader.readContract({ address: AGENT, abi: AGENT_ABI, functionName: fn, args });
  }

  async function send(actorObj, address, abi, functionName, args = []) {
    const t0 = performance.now();
    const txHash = await actorObj.sdk.signer.writeContract({ address, abi, functionName, args });
    const receipt = await actorObj.sdk.provider.waitForTransactionReceipt(txHash);
    const ok = receipt.status === "success" || receipt.status === 1 || receipt.status === "0x1";
    if (!ok) throw new Error(`${actorObj.name}.${functionName} reverted: ${txHash}`);
    return { txHash, receipt, latencyMs: Math.round(performance.now() - t0) };
  }

  async function decryptOne(actorObj, handle, contractAddress = PAYROLL, tries = 4) {
    if (isZeroHandle(handle)) return 0n;
    let lastErr;
    for (let i = 1; i <= tries; i++) {
      try {
        const out = await actorObj.sdk.decryption.decryptValues([{ encryptedValue: handle, contractAddress }]);
        return BigInt(out[handle]);
      } catch (e) {
        lastErr = e;
        await sleep(3000);
      }
    }
    throw lastErr;
  }

  async function publicDecryptBool(handle, tries = 5) {
    let lastErr;
    for (let i = 1; i <= tries; i++) {
      try {
        const out = await executorOrEmployer().sdk.decryption.decryptPublicValues([handle], { proof: false });
        return toBool(out[handle]);
      } catch (e) {
        lastErr = e;
        await sleep(2500);
      }
    }
    throw lastErr;
  }
  const executorOrEmployer = () => executor ?? employer;

  // ---------------- 工具方法 ----------------
  async function listEmployees() {
    return await readPayroll("employees");
  }

  /** 公开合规扫描：读 complianceFlags（合约视图）+ 对已发布句柄 public decrypt 拿到真实布尔值 */
  async function compliance(employees) {
    const list = employees ?? (await listEmployees());
    if (list.length === 0) return [];
    const flags = await readAgent("complianceFlags", [list]);
    const out = [];
    for (let i = 0; i < list.length; i++) {
      const published = Boolean(flags[i]);
      const handle = await readPayroll("lastPaySuccessOf", [list[i]]);
      let lastPaySuccess = null;
      if (published && !isZeroHandle(handle)) lastPaySuccess = await publicDecryptBool(handle);
      out.push({ address: list[i], published, flagHandle: handle, lastPaySuccess });
    }
    return out;
  }

  async function canRun(batchSize) {
    const res = await readAgent("canRun", [BigInt(batchSize)]);
    // viem 对多返回值返回数组 [ok, reason]
    const ok = Array.isArray(res) ? res[0] : (res?.ok ?? res?.[0]);
    const reason = Array.isArray(res) ? res[1] : (res?.reason ?? res?.[1]);
    return { ok: Boolean(ok), reason: String(reason ?? "0x") };
  }

  async function runPayroll(targets, memo) {
    const list = targets && targets.length ? targets : await listEmployees();
    const checksummed = list.map((a) => getAddress(a));
    if (checksummed.length === 0) throw new Error("没有可发薪的员工");
    const actorObj = executor ?? employer;
    const res = await send(actorObj, AGENT, AGENT_ABI, "executePayroll", [checksummed, memo]);
    const count = await readAgent("settlementCount");
    const id = Number(count) - 1;
    const s = await readAgent("settlement", [BigInt(id)]);
    return {
      txHash: res.txHash,
      blockNumber: Number(res.receipt.blockNumber),
      gasUsed: BigInt(res.receipt.gasUsed).toString(),
      latencyMs: res.latencyMs,
      settlementId: id,
      executor: actorObj.address,
      targets: checksummed,
      settlement: {
        id,
        executor: field(s, "executor", 0),
        timestamp: field(s, "timestamp", 1),
        employeeCount: field(s, "employeeCount", 2),
        memoHash: field(s, "memoHash", 3),
        memo: field(s, "memo", 4),
      },
    };
  }

  async function listSettlements() {
    const n = Number(await readAgent("settlementCount"));
    const out = [];
    for (let i = 0; i < n; i++) {
      const s = await readAgent("settlement", [BigInt(i)]);
      out.push({
        id: i,
        executor: field(s, "executor", 0),
        timestamp: Number(field(s, "timestamp", 1)),
        employeeCount: Number(field(s, "employeeCount", 2)),
        memoHash: field(s, "memoHash", 3),
        memo: field(s, "memo", 4),
      });
    }
    return out;
  }

  async function listReports() {
    const n = Number(await readAgent("reportCount"));
    const out = [];
    for (let i = 0; i < n; i++) {
      const r = await readAgent("report", [BigInt(i)]);
      out.push({
        id: i,
        publisher: field(r, "publisher", 0),
        timestamp: Number(field(r, "timestamp", 1)),
        reportHash: field(r, "reportHash", 2),
        uri: field(r, "uri", 3),
      });
    }
    return out;
  }

  async function treasury() {
    const [poolH, custodyH] = await Promise.all([readPayroll("pool"), readPayroll("tokenBalance")]);
    return {
      pool: await decryptOne(employer, poolH, PAYROLL),
      custody: await decryptOne(employer, custodyH, PAYROLL),
    };
  }

  async function employeeSnapshot() {
    if (!employee) throw new Error(".env 缺少 EMPLOYEE_PRIVATE_KEY，无法以员工身份解密");
    const me = employee.address;
    const [salaryH, claimableH, withdrawnH, walletH] = await Promise.all([
      readPayroll("salaryOf", [me]),
      readPayroll("claimableOf", [me]),
      readPayroll("withdrawnOf", [me]),
      reader.readContract({ address: CUSDC, abi: TOKEN_ABI, functionName: "confidentialBalanceOf", args: [me] }),
    ]);
    return {
      address: me,
      salary: await decryptOne(employee, salaryH, PAYROLL),
      claimable: await decryptOne(employee, claimableH, PAYROLL),
      withdrawn: await decryptOne(employee, withdrawnH, PAYROLL),
      walletBalance: await decryptOne(employee, walletH, CUSDC),
    };
  }

  /** 锚定审计报告：hash = keccak256(toHex(reportMarkdown)) */
  async function anchorReport(markdown, uri = "agent://audit-report") {
    const reportHash = keccak256(toHex(markdown));
    const actorObj = executor ?? employer;
    const res = await send(actorObj, AGENT, AGENT_ABI, "recordAuditReport", [reportHash, uri]);
    const count = Number(await readAgent("reportCount"));
    return { reportHash, uri, reportId: count - 1, txHash: res.txHash, blockNumber: Number(res.receipt.blockNumber) };
  }

  async function summary() {
    return {
      payroll: PAYROLL,
      agent: AGENT,
      cusdc: CUSDC,
      employer: employer.address,
      executor: (await readAgent("executor")),
      auditor: await readPayroll("auditor"),
      employeesCount: Number(await readPayroll("employeesCount")),
      isAgent: await readPayroll("isAgent", [AGENT]),
      paused: await readAgent("paused"),
      maxBatch: Number(await readAgent("maxBatch")),
      cooldown: Number(await readAgent("cooldown")),
      useAllowlist: await readAgent("useAllowlist"),
      settlementCount: Number(await readAgent("settlementCount")),
      reportCount: Number(await readAgent("reportCount")),
    };
  }

  function terminate() {
    for (const a of [employer, executor, employee]) {
      if (!a) continue;
      try {
        a.sdk.terminate();
      } catch {}
    }
  }

  return { addresses: { payroll: PAYROLL, agent: AGENT, cusdc: CUSDC }, listEmployees, compliance, canRun, runPayroll, listSettlements, listReports, treasury, employeeSnapshot, anchorReport, summary, terminate };
}
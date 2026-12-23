/**
 * 客户端 AI Agent 的「链上工具层」：全部调用都走用户自己的钱包 + Zama SDK（web relayer）。
 *   - 读策略 / 公开合规标志扫描（complianceFlags + public decrypt，无需许可）
 *   - 自然语言触发自动发薪：PayrollAgent.executePayroll(targets, memo)（雇主钱包 = agent owner 亦可调用；超过 maxBatch 自动分批并等待冷却期）
 *   - 自然语言审计报告 + 报告哈希锚定：PayrollAgent.recordAuditReport(keccak256(report), uri)
 *   - 员工侧：用员工自己的钱包解密 salaryOf / claimableOf / withdrawnOf / confidentialBalanceOf
 */
import { bscTestnet } from "viem/chains";
import { getAddress, keccak256, toHex, type Address, type Hex } from "viem";
import {
  AGENT_ABI,
  AGENT_ADDRESS,
  CONTRACT_ABI,
  CONTRACT_ADDRESS,
  CUSDCMOCK_ABI,
  CUSDCMOCK_ADDRESS,
  ZERO_ADDRESS,
  isZeroHandle,
} from "./contract";
import type { ZamaContext } from "./zama";
import { decryptHandle } from "./fhe";
import { errorMessage } from "./format";
import { buildAuditReport, type AgentLang, type AuditReport, type ComplianceRow, type ReportRow, type SettlementRow } from "./agent";

export interface AgentPolicy {
  payroll: Address;
  owner: Address;
  executor: Address;
  paused: boolean;
  maxBatch: number;
  cooldown: number;
  useAllowlist: boolean;
  settlementCount: number;
  reportCount: number;
}

export interface PayrollBatchResult {
  txHash: Hex;
  blockNumber: number;
  gasUsed: string;
  settlementId: number;
  employeeCount: number;
  timestamp: number;
  memo: string;
}

export interface EmployeeSnapshot {
  address: Address;
  salary: bigint;
  claimable: bigint;
  withdrawn: bigint;
  walletBalance: bigint;
}

/** 把 public decrypt 的明文（boolean / bigint / string / hex）归一为布尔 */
export function clearValueToBool(v: unknown): boolean {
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

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/* ------------------------------ 读取 ------------------------------ */

export async function readAgentPolicy(ctx: ZamaContext): Promise<AgentPolicy> {
  const pc = ctx.publicClient;
  const [payroll, owner, executor, paused, maxBatch, cooldown, useAllowlist, settlementCount, reportCount] = await Promise.all([
    pc.readContract({ address: AGENT_ADDRESS, abi: AGENT_ABI, functionName: "payroll" }),
    pc.readContract({ address: AGENT_ADDRESS, abi: AGENT_ABI, functionName: "owner" }),
    pc.readContract({ address: AGENT_ADDRESS, abi: AGENT_ABI, functionName: "executor" }),
    pc.readContract({ address: AGENT_ADDRESS, abi: AGENT_ABI, functionName: "paused" }),
    pc.readContract({ address: AGENT_ADDRESS, abi: AGENT_ABI, functionName: "maxBatch" }),
    pc.readContract({ address: AGENT_ADDRESS, abi: AGENT_ABI, functionName: "cooldown" }),
    pc.readContract({ address: AGENT_ADDRESS, abi: AGENT_ABI, functionName: "useAllowlist" }),
    pc.readContract({ address: AGENT_ADDRESS, abi: AGENT_ABI, functionName: "settlementCount" }),
    pc.readContract({ address: AGENT_ADDRESS, abi: AGENT_ABI, functionName: "reportCount" }),
  ]);
  return {
    payroll: payroll as Address,
    owner: owner as Address,
    executor: executor as Address,
    paused: Boolean(paused),
    maxBatch: Number(maxBatch),
    cooldown: Number(cooldown),
    useAllowlist: Boolean(useAllowlist),
    settlementCount: Number(settlementCount),
    reportCount: Number(reportCount),
  };
}

export async function listEmployees(ctx: ZamaContext): Promise<Address[]> {
  const list = await ctx.publicClient.readContract({ address: CONTRACT_ADDRESS, abi: CONTRACT_ABI, functionName: "employees" });
  return [...list] as Address[];
}

/** 公开解密一个 ebool 句柄（relayer public decrypt，任何人可做，不需要钱包签名 / ACL 授权） */
export async function publicDecryptBool(ctx: ZamaContext, handle: Hex): Promise<boolean> {
  const out = await ctx.sdk.decryption.decryptPublicValues([handle], { proof: false });
  const rec = out as unknown as Record<string, unknown>;
  const raw = rec[handle] !== undefined ? rec[handle] : Object.values(rec)[0];
  return clearValueToBool(raw);
}

/** 公开合规扫描：complianceFlags（合约视图）+ 对已发布句柄 public decrypt 出真实布尔值 */
export async function scanCompliance(ctx: ZamaContext): Promise<ComplianceRow[]> {
  const emps = await listEmployees(ctx);
  if (emps.length === 0) return [];
  const flags = await ctx.publicClient.readContract({ address: AGENT_ADDRESS, abi: AGENT_ABI, functionName: "complianceFlags", args: [emps] });
  const rows: ComplianceRow[] = [];
  for (let i = 0; i < emps.length; i++) {
    const published = Boolean((flags as readonly boolean[])[i]);
    let lastPaySuccess: boolean | null = null;
    if (published) {
      const handle = (await ctx.publicClient.readContract({ address: CONTRACT_ADDRESS, abi: CONTRACT_ABI, functionName: "lastPaySuccessOf", args: [emps[i]] })) as Hex;
      if (!isZeroHandle(handle)) {
        try {
          lastPaySuccess = await publicDecryptBool(ctx, handle);
        } catch {
          lastPaySuccess = null;
        }
      }
    }
    rows.push({ address: emps[i], published, lastPaySuccess });
  }
  return rows;
}

export async function listSettlements(ctx: ZamaContext): Promise<SettlementRow[]> {
  const n = Number(await ctx.publicClient.readContract({ address: AGENT_ADDRESS, abi: AGENT_ABI, functionName: "settlementCount" }));
  const out: SettlementRow[] = [];
  for (let i = 0; i < n; i++) {
    const s = (await ctx.publicClient.readContract({ address: AGENT_ADDRESS, abi: AGENT_ABI, functionName: "settlement", args: [BigInt(i)] })) as unknown as {
      executor: Address;
      timestamp: bigint;
      employeeCount: number;
      memo: string;
    };
    out.push({ id: i, executor: s.executor, timestamp: Number(s.timestamp), employeeCount: Number(s.employeeCount), memo: s.memo });
  }
  return out;
}

export async function listReports(ctx: ZamaContext): Promise<ReportRow[]> {
  const n = Number(await ctx.publicClient.readContract({ address: AGENT_ADDRESS, abi: AGENT_ABI, functionName: "reportCount" }));
  const out: ReportRow[] = [];
  for (let i = 0; i < n; i++) {
    const r = (await ctx.publicClient.readContract({ address: AGENT_ADDRESS, abi: AGENT_ABI, functionName: "report", args: [BigInt(i)] })) as unknown as {
      publisher: Address;
      timestamp: bigint;
      reportHash: Hex;
      uri: string;
    };
    out.push({ id: i, publisher: r.publisher, timestamp: Number(r.timestamp), reportHash: r.reportHash, uri: r.uri });
  }
  return out;
}

/** 雇主视角资金池：解密 pool() 与 tokenBalance()（密文句柄为 0 时按 0 计） */
export async function decryptTreasury(ctx: ZamaContext): Promise<{ pool: bigint; custody: bigint }> {
  const pc = ctx.publicClient;
  const [poolH, custodyH] = await Promise.all([
    pc.readContract({ address: CONTRACT_ADDRESS, abi: CONTRACT_ABI, functionName: "pool" }) as Promise<Hex>,
    pc.readContract({ address: CONTRACT_ADDRESS, abi: CONTRACT_ABI, functionName: "tokenBalance" }) as Promise<Hex>,
  ]);
  const pool = isZeroHandle(poolH) ? 0n : BigInt(await decryptHandle(ctx.sdk, poolH));
  const custody = isZeroHandle(custodyH) ? 0n : BigInt(await decryptHandle(ctx.sdk, custodyH));
  return { pool, custody };
}

/* ------------------------------ 雇主：自然语言审计报告 ------------------------------ */

export async function generateAuditReport(
  ctx: ZamaContext,
  lang: AgentLang,
  opts?: { includeTreasury?: boolean; onProgress?: (step: string) => void }
): Promise<AuditReport> {
  const onProgress = opts?.onProgress;
  onProgress?.(lang === "zh" ? "扫描公开合规标志（complianceFlags + public decrypt）…" : "Scanning public compliance flags (complianceFlags + public decrypt)…");
  const employees = await scanCompliance(ctx);
  onProgress?.(lang === "zh" ? "读取 PayrollAgent 结算记录与锚定报告…" : "Reading PayrollAgent settlements & anchored reports…");
  const [settlements, reportsAnchored] = await Promise.all([listSettlements(ctx), listReports(ctx)]);
  const [employer, auditor] = await Promise.all([
    ctx.publicClient.readContract({ address: CONTRACT_ADDRESS, abi: CONTRACT_ABI, functionName: "employer" }),
    ctx.publicClient.readContract({ address: CONTRACT_ADDRESS, abi: CONTRACT_ABI, functionName: "auditor" }),
  ]);
  let pool: bigint | null = null;
  let custody: bigint | null = null;
  if (opts?.includeTreasury) {
    onProgress?.(lang === "zh" ? "解密资金池与合约托管（雇主视角，首次会弹钱包签名授权）…" : "Decrypting treasury & custody (employer view; first time asks for a wallet signature)…");
    try {
      const t = await decryptTreasury(ctx);
      pool = t.pool;
      custody = t.custody;
    } catch (e) {
      onProgress?.((lang === "zh" ? "（资金池解密失败，已跳过： " : "(treasury decryption failed, skipped: ") + errorMessage(e) + "）");
    }
  }
  return buildAuditReport(
    {
      generatedAt: new Date().toISOString().replace("T", " ").slice(0, 19) + " UTC",
      network: "BSC Testnet (chainId 97)",
      payroll: CONTRACT_ADDRESS,
      agent: AGENT_ADDRESS,
      employer: employer as string,
      auditor: auditor && (auditor as string).toLowerCase() !== ZERO_ADDRESS ? (auditor as string) : null,
      employees,
      settlements,
      reportsAnchored,
      pool,
      custody,
    },
    { lang }
  );
}

/** 把审计报告哈希锚定到 PayrollAgent：reportHash = keccak256(toHex(markdown)) */
export async function anchorAuditReport(
  ctx: ZamaContext,
  account: Address,
  markdown: string,
  lang: AgentLang
): Promise<{ reportHash: Hex; txHash: Hex; reportId: number; uri: string; blockNumber: number }> {
  const reportHash = keccak256(toHex(markdown));
  const uri = `agent://audit-report/${Date.now()}`;
  const txHash = await ctx.walletClient.writeContract({
    address: AGENT_ADDRESS,
    abi: AGENT_ABI,
    functionName: "recordAuditReport",
    args: [reportHash, uri],
    account,
    chain: bscTestnet,
  });
  const receipt = await ctx.publicClient.waitForTransactionReceipt({ hash: txHash });
  if (receipt.status !== "success") throw new Error(lang === "zh" ? "recordAuditReport 交易被回滚" : "recordAuditReport transaction reverted");
  const count = Number(await ctx.publicClient.readContract({ address: AGENT_ADDRESS, abi: AGENT_ABI, functionName: "reportCount" }));
  return { reportHash, txHash, reportId: count - 1, uri, blockNumber: Number(receipt.blockNumber) };
}

/* ------------------------------ 雇主：自然语言触发自动发薪 ------------------------------ */

async function waitForCooldown(ctx: ZamaContext, lang: AgentLang, onProgress?: (msg: string) => void): Promise<void> {
  const availableAt = await ctx.publicClient.readContract({ address: AGENT_ADDRESS, abi: AGENT_ABI, functionName: "nextAvailableAt" });
  let announced = false;
  for (let i = 0; i < 45; i++) {
    const blk = await ctx.publicClient.getBlock({ blockTag: "latest" });
    if (blk.timestamp > (availableAt as bigint) + 1n) return;
    if (!announced) {
      announced = true;
      onProgress?.(lang === "zh" ? "⏳ 冷却期未过（PayrollAgent 限流），等待下一次可结算时间…" : "⏳ Cooldown active (PayrollAgent rate limit), waiting for the next allowed run…");
    }
    await sleep(2000);
  }
  throw new Error(lang === "zh" ? "等待冷却期超时" : "Timed out waiting for the cooldown");
}

/**
 * 通过 PayrollAgent 自动结算：先读策略 → 超过 maxBatch 自动分批 → 每批发 executePayroll 并等回执 → 批间等冷却期。
 * 浏览器里由雇主钱包（= agent owner，合约允许 owner 或 executor 调用）直接发起交易。
 */
export async function runPayrollViaAgent(
  ctx: ZamaContext,
  account: Address,
  targets: string[] | null,
  memo: string,
  opts?: { lang?: AgentLang; onProgress?: (msg: string) => void }
): Promise<{ targets: Address[]; batches: PayrollBatchResult[]; policy: AgentPolicy }> {
  const lang: AgentLang = opts?.lang ?? "zh";
  const onProgress = opts?.onProgress;
  const policy = await readAgentPolicy(ctx);
  if (policy.payroll.toLowerCase() !== CONTRACT_ADDRESS.toLowerCase()) {
    throw new Error(lang === "zh" ? "PayrollAgent 绑定的 payroll 地址与前端配置不一致" : "PayrollAgent is bound to a different payroll contract than the frontend config");
  }
  if (policy.paused) {
    throw new Error(lang === "zh" ? "Reverted: AgentPaused() · 策略已暂停（paused=true），请先在 PayrollAgent 取消暂停" : "Reverted: AgentPaused() · The agent policy is paused — unpause it first");
  }
  const all = await listEmployees(ctx);
  const rawTargets = targets && targets.length > 0 ? targets.map((a) => getAddress(a)) : all;
  const valid = rawTargets.filter((a) => all.some((e) => e.toLowerCase() === a.toLowerCase()));
  const invalid = rawTargets.filter((a) => !all.some((e) => e.toLowerCase() === a.toLowerCase()));
  if (invalid.length > 0) {
    throw new Error(lang === "zh" ? `这些地址不是已登记员工（合约会以 NotEmployee 拒绝）：${invalid.join(", ")}` : `These addresses are not registered employees (the contract rejects with NotEmployee): ${invalid.join(", ")}`);
  }
  if (valid.length === 0) throw new Error(lang === "zh" ? "没有可发薪的已登记员工" : "No registered employee to pay");

  const size = Math.max(1, policy.maxBatch);
  const chunks: Address[][] = [];
  for (let i = 0; i < valid.length; i += size) chunks.push(valid.slice(i, i + size));

  const batches: PayrollBatchResult[] = [];
  for (let ci = 0; ci < chunks.length; ci++) {
    if (ci > 0) await waitForCooldown(ctx, lang, onProgress);
    const chunk = chunks[ci];
    onProgress?.(
      lang === "zh"
        ? `调用 PayrollAgent.executePayroll（第 ${ci + 1}/${chunks.length} 批，${chunk.length} 人）— 请在钱包确认…`
        : `Calling PayrollAgent.executePayroll (batch ${ci + 1}/${chunks.length}, ${chunk.length} employee(s)) — confirm in your wallet…`
    );
    const txHash = await ctx.walletClient.writeContract({
      address: AGENT_ADDRESS,
      abi: AGENT_ABI,
      functionName: "executePayroll",
      args: [chunk, memo],
      account,
      chain: bscTestnet,
    });
    const receipt = await ctx.publicClient.waitForTransactionReceipt({ hash: txHash });
    if (receipt.status !== "success") throw new Error(lang === "zh" ? `executePayroll 交易被回滚：${txHash}` : `executePayroll transaction reverted: ${txHash}`);
    const count = Number(await ctx.publicClient.readContract({ address: AGENT_ADDRESS, abi: AGENT_ABI, functionName: "settlementCount" }));
    const id = count - 1;
    const s = (await ctx.publicClient.readContract({ address: AGENT_ADDRESS, abi: AGENT_ABI, functionName: "settlement", args: [BigInt(id)] })) as unknown as { timestamp: bigint; memo: string };
    batches.push({
      txHash,
      blockNumber: Number(receipt.blockNumber),
      gasUsed: receipt.gasUsed.toString(),
      settlementId: id,
      employeeCount: chunk.length,
      timestamp: Number(s.timestamp),
      memo: s.memo,
    });
  }
  return { targets: valid, batches, policy };
}

/* ------------------------------ 员工：自然语言查询自己的密文薪资 ------------------------------ */

export async function readEmployeeSnapshot(ctx: ZamaContext, account: Address): Promise<EmployeeSnapshot> {
  const pc = ctx.publicClient;
  const [salaryH, claimableH, withdrawnH, walletH] = await Promise.all([
    pc.readContract({ address: CONTRACT_ADDRESS, abi: CONTRACT_ABI, functionName: "salaryOf", args: [account] }) as Promise<Hex>,
    pc.readContract({ address: CONTRACT_ADDRESS, abi: CONTRACT_ABI, functionName: "claimableOf", args: [account] }) as Promise<Hex>,
    pc.readContract({ address: CONTRACT_ADDRESS, abi: CONTRACT_ABI, functionName: "withdrawnOf", args: [account] }) as Promise<Hex>,
    pc.readContract({ address: CUSDCMOCK_ADDRESS, abi: CUSDCMOCK_ABI, functionName: "confidentialBalanceOf", args: [account] }) as Promise<Hex>,
  ]);
  const salary = isZeroHandle(salaryH) ? 0n : BigInt(await decryptHandle(ctx.sdk, salaryH, CONTRACT_ADDRESS));
  const claimable = isZeroHandle(claimableH) ? 0n : BigInt(await decryptHandle(ctx.sdk, claimableH, CONTRACT_ADDRESS));
  const withdrawn = isZeroHandle(withdrawnH) ? 0n : BigInt(await decryptHandle(ctx.sdk, withdrawnH, CONTRACT_ADDRESS));
  const walletBalance = isZeroHandle(walletH) ? 0n : BigInt(await decryptHandle(ctx.sdk, walletH, CUSDCMOCK_ADDRESS));
  return { address: account, salary, claimable, withdrawn, walletBalance };
}
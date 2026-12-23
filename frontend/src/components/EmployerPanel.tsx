"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import type { Address, Hex } from "viem";
import { bscTestnet } from "viem/chains";
import {
  CONTRACT_ABI,
  CONTRACT_ADDRESS,
  CUSDCMOCK_ABI,
  CUSDCMOCK_ADDRESS,
  TOKEN_UNIT,
  USDCMOCK_ABI,
  USDCMOCK_ADDRESS,
  ZERO_ADDRESS,
  isZeroHandle,
} from "@/lib/contract";
import type { ZamaContext } from "@/lib/zama";
import { decryptHandle, isTruthyBool } from "@/lib/fhe";
import { assertAddress, errorMessage, formatTokenAmount, parseTokenAmount, shortHash } from "@/lib/format";
import { pick, useLang } from "@/lib/i18n";

type LogKind = "info" | "ok" | "err";

export interface ChainInfo {
  employer: Address;
  auditor: Address;
  employeesCount: bigint;
  poolHandle: Hex;
}

interface Props {
  ctx: ZamaContext;
  account: Address;
  isOwner: boolean;
  info: ChainInfo | null;
  log: (text: string, kind?: LogKind, txHash?: string) => void;
  onChainChanged?: () => void;
}

/** 一键准备时 mint + wrap 的测试 cUSDC 数量（20,000 cUSDC） */
const PREP_AMOUNT = 20_000n * TOKEN_UNIT;
/** uint48 最大值：operator 授权永不过期（viem 把 uint48 映射为 number，2^48-1 在安全整数范围内） */
const MAX_UINT48 = Number((1n << 48n) - 1n);

function Step({ n, title, tag, children, hint }: { n: number; title: string; tag?: string; children: ReactNode; hint?: ReactNode }) {
  return (
    <div className="step">
      <div className="step-num">{n}</div>
      <div className="step-body">
        <h3 className="step-title">
          {title}
          {tag && <span className="step-tag">{tag}</span>}
        </h3>
        {children}
        {hint && <p className="hint">{hint}</p>}
      </div>
    </div>
  );
}

export default function EmployerPanel({ ctx, account, isOwner, info, log, onChainChanged }: Props) {
  const { lang } = useLang();
  const [busy, setBusy] = useState<string | null>(null);

  const [fundAmount, setFundAmount] = useState("10000");
  const [empAddr, setEmpAddr] = useState("0xeddab3AfB159F7dCFC8eCAa949Aa8E5784CD5d44");
  const [salary, setSalary] = useState("3000");
  const [auditorAddr, setAuditorAddr] = useState("0x227a462F0ed0e5DcD3e546bfDc5C315d493AB67b");
  const [batchAddrs, setBatchAddrs] = useState("");

  const [poolHandle, setPoolHandle] = useState<Hex | null>(null);
  const [poolValue, setPoolValue] = useState<string | null>(null);
  const [vaultValue, setVaultValue] = useState<string | null>(null);
  const [paySuccess, setPaySuccess] = useState<string | null>(null);
  const [payOk, setPayOk] = useState<boolean | null>(null);

  // ---- cUSDCMock（ERC-7984）状态 ----
  const [usdcBal, setUsdcBal] = useState<bigint | null>(null);
  const [allowance, setAllowance] = useState<bigint | null>(null);
  const [cusdcHandle, setCusdcHandle] = useState<Hex | null>(null);
  const [cusdcValue, setCusdcValue] = useState<string | null>(null);
  const [operatorOk, setOperatorOk] = useState<boolean | null>(null);

  const refreshPool = useCallback(async () => {
    const h = await ctx.publicClient.readContract({
      address: CONTRACT_ADDRESS,
      abi: CONTRACT_ABI,
      functionName: "pool",
    });
    setPoolHandle(h);
    return h;
  }, [ctx]);

  const refreshTokenState = useCallback(async () => {
    const [bal, allow, handle, op] = await Promise.all([
      ctx.publicClient.readContract({
        address: USDCMOCK_ADDRESS,
        abi: USDCMOCK_ABI,
        functionName: "balanceOf",
        args: [account],
      }),
      ctx.publicClient.readContract({
        address: USDCMOCK_ADDRESS,
        abi: USDCMOCK_ABI,
        functionName: "allowance",
        args: [account, CUSDCMOCK_ADDRESS],
      }),
      ctx.publicClient.readContract({
        address: CUSDCMOCK_ADDRESS,
        abi: CUSDCMOCK_ABI,
        functionName: "confidentialBalanceOf",
        args: [account],
      }),
      ctx.publicClient.readContract({
        address: CUSDCMOCK_ADDRESS,
        abi: CUSDCMOCK_ABI,
        functionName: "isOperator",
        args: [account, CONTRACT_ADDRESS],
      }),
    ]);
    setUsdcBal(bal);
    setAllowance(allow);
    setCusdcHandle(handle);
    setOperatorOk(op);
  }, [ctx, account]);

  useEffect(() => {
    refreshPool().catch(() => undefined);
    refreshTokenState().catch(() => undefined);
  }, [refreshPool, refreshTokenState]);

  async function withBusy(key: string, fn: () => Promise<void>) {
    if (busy) return;
    setBusy(key);
    try {
      await fn();
    } catch (e) {
      console.error(e);
      log(pick(lang, `操作失败：${errorMessage(e)}`, `Failed: ${errorMessage(e)}`), "err");
    } finally {
      setBusy(null);
    }
  }

  async function waitTx(label: string, hash: Hex) {
    log(pick(lang, `[${label}] 交易已提交`, `[${label}] transaction submitted`), "info", hash);
    const receipt = await ctx.publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") {
      throw new Error(pick(lang, `${label} 交易执行失败（reverted）`, `${label} transaction reverted`));
    }
    log(pick(lang, `[${label}] 已上链，区块 ${receipt.blockNumber}`, `[${label}] confirmed in block ${receipt.blockNumber}`), "ok", hash);
    onChainChanged?.();
  }

  async function encryptAmount(value: bigint, display: string) {
    log(
      pick(lang, `正在本地加密 ${display} cUSDC 并生成 ZK 证明…`, `Encrypting ${display} cUSDC locally and generating ZK proof…`),
      "info"
    );
    const res = await ctx.sdk.encrypt({
      values: [{ value, type: "euint64" }],
      contractAddress: CONTRACT_ADDRESS,
      userAddress: account,
    });
    return { handle: res.encryptedValues[0] as Hex, proof: res.inputProof as Hex };
  }

  // ---------- 步骤 1：准备 cUSDCMock（mint → approve → wrap → setOperator） ----------

  const onPrepareCusdc = () =>
    withBusy("prepare", async () => {
      log(
        pick(
          lang,
          "准备测试 cUSDC：USDCMock.mint → approve → cUSDCMock.wrap → setOperator(payroll)，共最多 4 笔交易，每笔请在钱包里确认…",
          "Preparing test cUSDC: USDCMock.mint → approve → cUSDCMock.wrap → setOperator(payroll) — up to 4 transactions, confirm each in your wallet…"
        ),
        "info"
      );

      // 1) USDCMock.mint（公开水龙头）
      const bal = await ctx.publicClient.readContract({
        address: USDCMOCK_ADDRESS,
        abi: USDCMOCK_ABI,
        functionName: "balanceOf",
        args: [account],
      });
      if (bal < PREP_AMOUNT) {
        const hash = await ctx.walletClient.writeContract({
          address: USDCMOCK_ADDRESS,
          abi: USDCMOCK_ABI,
          functionName: "mint",
          args: [account, PREP_AMOUNT],
          account,
          chain: bscTestnet,
        });
        await waitTx("USDCMock.mint", hash);
      } else {
        log(pick(lang, `USDCMock 余额已足够（${formatTokenAmount(bal)}），跳过 mint`, `USDCMock balance is enough (${formatTokenAmount(bal)}), skipping mint`), "info");
      }

      // 2) USDCMock.approve(cUSDCMock, amount)
      const allow = await ctx.publicClient.readContract({
        address: USDCMOCK_ADDRESS,
        abi: USDCMOCK_ABI,
        functionName: "allowance",
        args: [account, CUSDCMOCK_ADDRESS],
      });
      if (allow < PREP_AMOUNT) {
        const hash = await ctx.walletClient.writeContract({
          address: USDCMOCK_ADDRESS,
          abi: USDCMOCK_ABI,
          functionName: "approve",
          args: [CUSDCMOCK_ADDRESS, PREP_AMOUNT],
          account,
          chain: bscTestnet,
        });
        await waitTx("USDCMock.approve", hash);
      } else {
        log(pick(lang, "USDCMock 授权额度已足够，跳过 approve", "USDCMock allowance is enough, skipping approve"), "info");
      }

      // 3) cUSDCMock.wrap(account, amount)：把明文 USDCMock 包装成机密 cUSDCMock
      const wrapHash = await ctx.walletClient.writeContract({
        address: CUSDCMOCK_ADDRESS,
        abi: CUSDCMOCK_ABI,
        functionName: "wrap",
        args: [account, PREP_AMOUNT],
        account,
        chain: bscTestnet,
      });
      await waitTx("cUSDCMock.wrap", wrapHash);
      setCusdcValue(null);

      // 4) cUSDCMock.setOperator(payroll, max)：允许 payroll 合约在 fund() 里 confidentialTransferFrom 你的 cUSDC
      const op = await ctx.publicClient.readContract({
        address: CUSDCMOCK_ADDRESS,
        abi: CUSDCMOCK_ABI,
        functionName: "isOperator",
        args: [account, CONTRACT_ADDRESS],
      });
      if (!op) {
        const hash = await ctx.walletClient.writeContract({
          address: CUSDCMOCK_ADDRESS,
          abi: CUSDCMOCK_ABI,
          functionName: "setOperator",
          args: [CONTRACT_ADDRESS, MAX_UINT48],
          account,
          chain: bscTestnet,
        });
        await waitTx("cUSDCMock.setOperator", hash);
      } else {
        log(pick(lang, "payroll 已是你的 cUSDCMock operator，跳过 setOperator", "payroll is already your cUSDCMock operator, skipping setOperator"), "info");
      }

      await refreshTokenState();
      log(
        pick(
          lang,
          "✅ 已准备 20000 cUSDC 并授权 payroll 作为 operator：现在可以执行 fund() 充实资金池",
          "✅ 20000 cUSDC ready and payroll set as operator: you can now call fund() to top up the pool"
        ),
        "ok"
      );
    });

  const onDecryptCusdc = () =>
    withBusy("decryptCusdc", async () => {
      const h = await ctx.publicClient.readContract({
        address: CUSDCMOCK_ADDRESS,
        abi: CUSDCMOCK_ABI,
        functionName: "confidentialBalanceOf",
        args: [account],
      });
      setCusdcHandle(h);
      if (isZeroHandle(h)) {
        setCusdcValue("0");
        log(pick(lang, "你还没有 cUSDCMock 余额（句柄为 0），请先做第 1 步准备 cUSDC", "You have no cUSDCMock balance yet (handle is 0) — run step 1 first"), "info");
        return;
      }
      const v = await decryptHandle(ctx.sdk, h, CUSDCMOCK_ADDRESS);
      const f = formatTokenAmount(v);
      setCusdcValue(f);
      log(pick(lang, `🔓 解密成功：我的 cUSDC 余额 = ${f}`, `🔓 Decrypted: my cUSDC balance = ${f}`), "ok");
    });

  // ---------- 步骤 2：加密充值 ----------

  const onFund = () =>
    withBusy("fund", async () => {
      const op = await ctx.publicClient.readContract({
        address: CUSDCMOCK_ADDRESS,
        abi: CUSDCMOCK_ABI,
        functionName: "isOperator",
        args: [account, CONTRACT_ADDRESS],
      });
      if (!op) {
        throw new Error(
          pick(
            lang,
            "payroll 合约还不是你的 cUSDCMock operator：请先点第 1 步「准备 cUSDC 并授权」（会调用 cUSDCMock.setOperator）",
            "The payroll contract is not your cUSDCMock operator yet: run step 1 (cUSDCMock.setOperator) first"
          )
        );
      }
      const value = parseTokenAmount(fundAmount, pick(lang, "充值金额", "Fund amount"));
      const { handle, proof } = await encryptAmount(value, fundAmount.trim());
      const hash = await ctx.walletClient.writeContract({
        address: CONTRACT_ADDRESS,
        abi: CONTRACT_ABI,
        functionName: "fund",
        args: [handle, proof],
        account,
        chain: bscTestnet,
      });
      await waitTx("fund", hash);
      await Promise.all([refreshPool(), refreshTokenState()]);
      setPoolValue(null);
      setVaultValue(null);
      setCusdcValue(null);
    });

  const onDecryptPool = () =>
    withBusy("decryptPool", async () => {
      const h = await refreshPool();
      if (isZeroHandle(h)) {
        setPoolValue(null);
        log(pick(lang, "资金池还没有充值（链上句柄为 0）", "Pool is not funded yet (on-chain handle is 0)"), "info");
        return;
      }
      log(
        pick(
          lang,
          "向 Zama relayer 请求用户解密（首次会弹出钱包签名授权）…",
          "Requesting user decryption from the Zama relayer (first time asks for a wallet signature)…"
        ),
        "info"
      );
      const v = await decryptHandle(ctx.sdk, h);
      const f = formatTokenAmount(v);
      setPoolValue(f);
      log(pick(lang, `🔓 解密成功：未分配资金池 = ${f} cUSDC`, `🔓 Decrypted: unallocated pool = ${f} cUSDC`), "ok");
    });

  const onDecryptVault = () =>
    withBusy("decryptVault", async () => {
      const h = await ctx.publicClient.readContract({
        address: CONTRACT_ADDRESS,
        abi: CONTRACT_ABI,
        functionName: "tokenBalance",
      });
      if (isZeroHandle(h)) {
        setVaultValue("0");
        log(pick(lang, "合约还没有托管任何 cUSDC（句柄为 0）", "The contract holds no cUSDC yet (handle is 0)"), "info");
        return;
      }
      const v = await decryptHandle(ctx.sdk, h);
      const f = formatTokenAmount(v);
      setVaultValue(f);
      log(pick(lang, `🔓 解密成功：合约实际托管 cUSDCMock = ${f}`, `🔓 Decrypted: real cUSDCMock held by contract = ${f}`), "ok");
    });

  // ---------- 步骤 3：设薪 / 发薪 / 批量发薪 / 公开标志 ----------

  const onSetSalary = () =>
    withBusy("setSalary", async () => {
      const who = assertAddress(empAddr, pick(lang, "员工地址", "Employee address"));
      const value = parseTokenAmount(salary, pick(lang, "每期薪资", "Salary per period"));
      const { handle, proof } = await encryptAmount(value, salary.trim());
      const hash = await ctx.walletClient.writeContract({
        address: CONTRACT_ADDRESS,
        abi: CONTRACT_ABI,
        functionName: "setEmployeeSalary",
        args: [who, handle, proof],
        account,
        chain: bscTestnet,
      });
      await waitTx("setEmployeeSalary", hash);
      log(
        pick(
          lang,
          `已为 ${who} 设置加密每期薪资 ${salary.trim()} cUSDC（明文只出现在你和员工的解密结果里）`,
          `Encrypted per-period salary ${salary.trim()} cUSDC set for ${who} (plaintext only appears in your and the employee's decryption results)`
        ),
        "ok"
      );
    });

  const onPay = () =>
    withBusy("pay", async () => {
      const who = assertAddress(empAddr, pick(lang, "员工地址", "Employee address"));
      setPaySuccess(null);
      setPayOk(null);
      const hash = await ctx.walletClient.writeContract({
        address: CONTRACT_ADDRESS,
        abi: CONTRACT_ABI,
        functionName: "paySalary",
        args: [who],
        account,
        chain: bscTestnet,
      });
      await waitTx("paySalary", hash);
      const h = await ctx.publicClient.readContract({
        address: CONTRACT_ADDRESS,
        abi: CONTRACT_ABI,
        functionName: "lastPaySuccessOf",
        args: [who],
      });
      if (isZeroHandle(h)) {
        setPaySuccess(pick(lang, "该员工还没有发过薪", "This employee has not been paid yet"));
        return;
      }
      const v = await decryptHandle(ctx.sdk, h);
      const ok = isTruthyBool(v);
      setPayOk(ok);
      setPaySuccess(
        ok
          ? pick(
              lang,
              "发薪成功：池子余额足够，已从池子预留到员工待领余额（员工 claim 时才真实转出 cUSDC）",
              "Paid: the pool covered it and the amount was reserved as the employee's claimable balance (cUSDC moves when the employee claims)"
            )
          : pick(lang, "发薪失败：池子余额不足，未预留任何金额", "Not paid: insufficient pool balance, nothing reserved")
      );
      log(
        ok
          ? pick(lang, "🔓 本次发薪是否成功（仅雇主可解密）：成功", "🔓 Payroll result (employer-only decryption): success")
          : pick(lang, "🔓 本次发薪是否成功（仅雇主可解密）：失败，池子余额不足", "🔓 Payroll result (employer-only decryption): failed — insufficient pool"),
        ok ? "ok" : "err"
      );
      await refreshPool();
    });

  const onPayBatch = () =>
    withBusy("payBatch", async () => {
      const list = batchAddrs
        .split(/[\s,;，；]+/)
        .map((s) => s.trim())
        .filter(Boolean)
        .map((a) => assertAddress(a, pick(lang, "批量发薪地址", "Batch address")));
      if (list.length === 0) {
        throw new Error(pick(lang, "请先填写至少一个员工地址（逗号或换行分隔）", "Enter at least one employee address (comma or newline separated)"));
      }
      const hash = await ctx.walletClient.writeContract({
        address: CONTRACT_ADDRESS,
        abi: CONTRACT_ABI,
        functionName: "paySalaryBatch",
        args: [list],
        account,
        chain: bscTestnet,
      });
      await waitTx("paySalaryBatch", hash);
      log(
        pick(
          lang,
          `批量发薪已提交：${list.length} 名员工，一笔交易内逐个执行 ge + select 预留（最多 10 人）`,
          `Batch payroll submitted: ${list.length} employees processed in one transaction with ge + select each (max 10)`
        ),
        "ok"
      );
      await refreshPool();
    });

  const onPublish = () =>
    withBusy("publish", async () => {
      const who = assertAddress(empAddr, pick(lang, "员工地址", "Employee address"));
      const hash = await ctx.walletClient.writeContract({
        address: CONTRACT_ADDRESS,
        abi: CONTRACT_ABI,
        functionName: "publishLastPayResult",
        args: [who],
        account,
        chain: bscTestnet,
      });
      await waitTx("publishLastPayResult", hash);
      log(
        pick(
          lang,
          `已把 ${who} 最近一次「发薪是否成功」的加密布尔标志设为公开可解密（任何人都能验证，无需 ACL 授权）`,
          `Published ${who}'s "last pay succeeded" encrypted flag for public decryption (anyone can verify without ACL access)`
        ),
        "ok"
      );
    });

  // ---------- 步骤 4：审计员 ----------

  const onSetAuditor = () =>
    withBusy("setAuditor", async () => {
      const who = assertAddress(auditorAddr, pick(lang, "审计员地址", "Auditor address"));
      const hash = await ctx.walletClient.writeContract({
        address: CONTRACT_ADDRESS,
        abi: CONTRACT_ABI,
        functionName: "setAuditor",
        args: [who],
        account,
        chain: bscTestnet,
      });
      await waitTx("setAuditor", hash);
      log(
        pick(
          lang,
          `审计员已设为 ${who}（只改角色，不等于授权解密）`,
          `Auditor set to ${who} (role only — does not grant decryption access)`
        ),
        "ok"
      );
    });

  const onDisclosePool = () =>
    withBusy("disclosePool", async () => {
      const hash = await ctx.walletClient.writeContract({
        address: CONTRACT_ADDRESS,
        abi: CONTRACT_ABI,
        functionName: "disclosePoolToAuditor",
        args: [],
        account,
        chain: bscTestnet,
      });
      await waitTx("disclosePoolToAuditor", hash);
      log(
        pick(
          lang,
          "已把当前未分配资金池句柄快照披露给审计员（之后新充值/发薪产生的新句柄需要重新披露）",
          "Disclosed the current unallocated pool handle snapshot to the auditor (new handles from later funding/payroll need re-disclosure)"
        ),
        "ok"
      );
    });

  const locked = !isOwner || busy !== null;
  const btnBusy = (key: string, idle: ReactNode, working: string) => (
    <>
      {busy === key && <span className="spin" />}
      {busy === key ? working : idle}
    </>
  );

  const funded = info ? !isZeroHandle(info.poolHandle) : false;
  const hasEmployees = info ? info.employeesCount > 0n : false;
  const hasAuditor = info ? info.auditor.toLowerCase() !== ZERO_ADDRESS : false;
  const cusdcReady = operatorOk === true;

  return (
    <>
      <div className="panel-head">
        <div>
          <h2>
            <span>🏢</span> {pick(lang, "雇主面板", "Employer")}
          </h2>
          <p className="panel-desc">
            {pick(
              lang,
              "真实 ERC-7984 结算：先把测试 USDC 包装成 cUSDCMock，加密充值进合约；加密设薪、在密文上发薪；员工 claim 时合约真实转出 cUSDCMock。",
              "Real ERC-7984 settlement: wrap test USDC into cUSDCMock, fund the contract confidentially, set encrypted salaries, pay on ciphertext; the contract really transfers cUSDCMock when an employee claims."
            )}
          </p>
        </div>
        <span className={`badge ${isOwner ? "badge-ok" : "badge-warn"}`}>
          {isOwner
            ? pick(lang, "● 当前钱包 = employer", "● Connected as employer")
            : pick(lang, "只读视图 · 仅 employer 地址可操作", "Read-only · only the employer wallet can operate")}
        </span>
      </div>

      <div className="checklist">
        <span className={`check-item ${cusdcReady ? "done" : ""}`}>
          {cusdcReady ? "✓" : "○"} {pick(lang, "cUSDC 已准备 & payroll 已授权", "cUSDC ready & payroll authorized")}
        </span>
        <span className={`check-item ${funded ? "done" : ""}`}>
          {funded ? "✓" : "○"} {pick(lang, "资金池已充值", "Pool funded")}
        </span>
        <span className={`check-item ${hasEmployees ? "done" : ""}`}>
          {hasEmployees ? "✓" : "○"} {pick(lang, "已登记员工薪资", "Salary registered")}
        </span>
        <span className={`check-item ${hasAuditor ? "done" : ""}`}>
          {hasAuditor ? "✓" : "○"} {pick(lang, "审计员已设置", "Auditor set")}
        </span>
      </div>

      <Step
        n={1}
        title={pick(lang, "准备测试 cUSDC（ERC-7984 cUSDCMock）", "Get test cUSDC (ERC-7984 cUSDCMock)")}
        tag="USDCMock.mint → approve → cUSDCMock.wrap → cUSDCMock.setOperator"
        hint={pick(
          lang,
          "BSC 测试网的 cUSDCMock 是 Zama 官方部署的机密 USDC 包装器（与底层 USDCMock 1:1）。资金池结算用它，所以充值前需要：mint 测试 USDC → approve → wrap 成 cUSDCMock → setOperator 授权 payroll 合约。",
          "cUSDCMock on BSC Testnet is Zama's official confidential wrapper of USDCMock (1:1). Settlement uses it, so before funding you need: mint test USDC → approve → wrap into cUSDCMock → setOperator for the payroll contract."
        )}
      >
        <div className="row">
          <button className="btn btn-primary" onClick={onPrepareCusdc} disabled={locked}>
            {btnBusy("prepare", <>{pick(lang, "① 准备 20000 cUSDC 并授权 payroll", "① Prepare 20000 cUSDC & authorize payroll")}</>, pick(lang, "准备中（多笔交易）…", "Preparing (several txs)…"))}
          </button>
          <button className="btn btn-violet" onClick={onDecryptCusdc} disabled={locked}>
            {btnBusy("decryptCusdc", <>{pick(lang, "🔓 解密我的 cUSDC 余额", "🔓 Decrypt my cUSDC balance")}</>, pick(lang, "解密中…", "Decrypting…"))}
          </button>
        </div>
        <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
          <span className="step-tag">
            {pick(lang, "USDCMock(ERC20) 余额：", "USDCMock (ERC20) balance: ")}
            {usdcBal === null ? "…" : formatTokenAmount(usdcBal)}
          </span>
          <span className="step-tag">
            {pick(lang, "cUSDC 余额：", "cUSDC balance: ")}
            {cusdcValue === null ? (cusdcHandle && !isZeroHandle(cusdcHandle) ? `${shortHash(cusdcHandle)}（点解密）` : pick(lang, "未解密/为 0", "encrypted / 0")) : `${cusdcValue} cUSDC`}
          </span>
          <span className="step-tag">
            operator：{operatorOk === null ? "…" : operatorOk ? "✓ payroll 已授权" : pick(lang, "✗ 未授权（点①）", "✗ not authorized (click ①)")}
          </span>
          <span className="step-tag">
            {pick(lang, "allowance：", "allowance: ")}
            {allowance === null ? "…" : formatTokenAmount(allowance)}
          </span>
        </div>
      </Step>

      <Step
        n={2}
        title={pick(lang, "加密充值资金池（真实 cUSDCMock 转入合约）", "Fund the encrypted pool (real cUSDCMock into the contract)")}
        tag="fund(bytes32, bytes) → confidentialTransferFrom"
        hint={pick(
          lang,
          "浏览器本地把金额加密成 euint64 并生成 ZK 证明；合约调用 cUSDCMock.confidentialTransferFrom 把你的 cUSDC 转进合约，并把「实际到账」记账到 _pool。链上只出现密文句柄。",
          "The amount is encrypted locally into an euint64 plus a ZK proof; the contract calls cUSDCMock.confidentialTransferFrom to pull your cUSDC in and books what actually arrived into _pool. Only ciphertext handles go on-chain."
        )}
      >
        <div className="row">
          <div className="input-wrap">
            <span className="input-prefix">{pick(lang, "金额", "Amount")}</span>
            <input
              className="input"
              value={fundAmount}
              onChange={(e) => setFundAmount(e.target.value)}
              placeholder="10000"
              inputMode="decimal"
              aria-label={pick(lang, "充值金额 cUSDC", "Fund amount cUSDC")}
            />
            <span className="input-prefix">cUSDC</span>
          </div>
          <button className="btn btn-primary" onClick={onFund} disabled={locked}>
            {btnBusy("fund", <>{pick(lang, "加密并充值", "Encrypt & fund")}</>, pick(lang, "加密 + 上链中…", "Encrypting…"))}
          </button>
        </div>
        <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
          <button className="btn btn-violet" onClick={onDecryptPool} disabled={locked}>
            {btnBusy("decryptPool", <>{pick(lang, "🔓 解密未分配资金池（仅雇主）", "🔓 Decrypt unallocated pool (employer only)")}</>, pick(lang, "解密中…", "Decrypting…"))}
          </button>
          <button className="btn" onClick={onDecryptVault} disabled={locked}>
            {btnBusy("decryptVault", <>{pick(lang, "🔓 解密合约实际托管余额 tokenBalance()", "🔓 Decrypt real vault balance tokenBalance()")}</>, pick(lang, "解密中…", "Decrypting…"))}
          </button>
          {poolValue !== null ? (
            <span className="pool-balance">
              <span className="k">{pick(lang, "未分配池子", "Unallocated pool")}</span>
              <span className="v">{poolValue} cUSDC</span>
            </span>
          ) : (
            poolHandle && (
              <span className="step-tag">
                {pick(lang, "链上句柄 ", "handle ")}
                {shortHash(poolHandle)}
              </span>
            )
          )}
          {vaultValue !== null && (
            <span className="pool-balance">
              <span className="k">{pick(lang, "合约托管", "Contract holds")}</span>
              <span className="v">{vaultValue} cUSDC</span>
            </span>
          )}
        </div>
      </Step>

      <Step
        n={3}
        title={pick(lang, "设置员工每期薪资并发薪（支持批量）", "Set per-period salaries & run payroll (batch supported)")}
        tag="setEmployeeSalary · paySalary · paySalaryBatch · publishLastPayResult"
        hint={pick(
          lang,
          "paySalary 在密文上执行 FHE.ge(pool ≥ salary) + FHE.select：余额够就把 salary 从池子预留到员工 claimable（不够则加密 0 并记失败）；员工 claim 时合约才用 ERC-7984 把 cUSDC 真实转给员工。批量最多 10 人/笔。",
          "paySalary runs FHE.ge(pool ≥ salary) + FHE.select on ciphertext: if the pool covers it, the salary is reserved from the pool into the employee's claimable (otherwise encrypted 0 and a failed run is recorded); the contract really moves cUSDC to the employee via ERC-7984 only when they claim. Batch: up to 10 employees per tx."
        )}
      >
        <div className="field">
          <label>{pick(lang, "员工地址", "Employee address")}</label>
          <input className="input mono" value={empAddr} onChange={(e) => setEmpAddr(e.target.value)} placeholder="0x…" />
        </div>
        <div className="row">
          <div className="input-wrap">
            <span className="input-prefix">{pick(lang, "每期薪资", "Per period")}</span>
            <input
              className="input"
              value={salary}
              onChange={(e) => setSalary(e.target.value)}
              placeholder="3000"
              inputMode="decimal"
              aria-label={pick(lang, "每期薪资 cUSDC", "Salary per period (cUSDC)")}
            />
            <span className="input-prefix">cUSDC</span>
          </div>
          <button className="btn btn-primary" onClick={onSetSalary} disabled={locked}>
            {btnBusy("setSalary", <>{pick(lang, "加密并设薪", "Encrypt & set salary")}</>, pick(lang, "加密 + 上链中…", "Encrypting…"))}
          </button>
          <button className="btn" onClick={onPay} disabled={locked}>
            {btnBusy("pay", <>{pick(lang, "发薪 paySalary", "Pay salary")}</>, pick(lang, "发薪中…", "Paying…"))}
          </button>
          <button className="btn" onClick={onPublish} disabled={locked} title={pick(lang, "把最近一次发薪是否成功的加密标志公开可解密", "Make the last-pay-success flag publicly decryptable")}>
            {btnBusy("publish", <>{pick(lang, "公开本次发薪标志", "Publish last-pay flag")}</>, pick(lang, "提交中…", "Submitting…"))}
          </button>
        </div>
        {paySuccess && (
          <div className={`result ${payOk === true ? "ok" : payOk === false ? "err" : "info"}`}>
            <span>{payOk === false ? "⚠️" : payOk === true ? "✅" : "ℹ️"}</span>
            <span>{paySuccess}</span>
          </div>
        )}
        <div className="field">
          <label>{pick(lang, "批量发薪地址（逗号 / 换行分隔，最多 10 个）", "Batch payroll addresses (comma / newline separated, max 10)")}</label>
          <textarea
            className="input mono"
            rows={2}
            value={batchAddrs}
            onChange={(e) => setBatchAddrs(e.target.value)}
            placeholder="0x…, 0x…"
          />
        </div>
        <div className="row">
          <button className="btn" onClick={onPayBatch} disabled={locked}>
            {btnBusy("payBatch", <>{pick(lang, "批量发薪 paySalaryBatch", "Pay batch (paySalaryBatch)")}</>, pick(lang, "批量发薪中…", "Paying batch…"))}
          </button>
        </div>
      </Step>

      <Step
        n={4}
        title={pick(lang, "合规审计员", "Compliance auditor")}
        tag="setAuditor · disclosePoolToAuditor"
        hint={pick(
          lang,
          "披露是快照式：只授权当前 _pool 句柄，之后再充值/发薪产生的新句柄需要重新披露。",
          "Disclosure is snapshot-based: only the current _pool handle is authorized; new handles from later funding/payroll need re-disclosure."
        )}
      >
        <div className="field">
          <label>{pick(lang, "审计员地址", "Auditor address")}</label>
          <input className="input mono" value={auditorAddr} onChange={(e) => setAuditorAddr(e.target.value)} placeholder="0x…" />
        </div>
        <div className="row">
          <button className="btn" onClick={onSetAuditor} disabled={locked}>
            {btnBusy("setAuditor", <>{pick(lang, "设置审计员", "Set auditor")}</>, pick(lang, "提交中…", "Submitting…"))}
          </button>
          <button className="btn btn-violet" onClick={onDisclosePool} disabled={locked}>
            {btnBusy("disclosePool", <>{pick(lang, "把资金池披露给审计员", "Disclose pool to auditor")}</>, pick(lang, "提交中…", "Submitting…"))}
          </button>
        </div>
      </Step>
    </>
  );
}
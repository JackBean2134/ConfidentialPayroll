"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import type { Address, Hex } from "viem";
import { bscTestnet } from "viem/chains";
import {
  CONTRACT_ABI,
  CONTRACT_ADDRESS,
  CUSDCMOCK_ABI,
  CUSDCMOCK_ADDRESS,
  ZERO_ADDRESS,
  isZeroHandle,
} from "@/lib/contract";
import type { ZamaContext } from "@/lib/zama";
import { decryptHandle } from "@/lib/fhe";
import { assertAddress, errorMessage, formatTokenAmount, shortAddr } from "@/lib/format";
import { pick, useLang } from "@/lib/i18n";

type LogKind = "info" | "ok" | "err";

interface Props {
  ctx: ZamaContext;
  account: Address;
  log: (text: string, kind?: LogKind, txHash?: string) => void;
  onChainChanged?: () => void;
}

type Field = "salary" | "claimable" | "withdrawn";

const FIELD_FN = { salary: "salaryOf", claimable: "claimableOf", withdrawn: "withdrawnOf" } as const;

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

export default function EmployeePanel({ ctx, account, log, onChainChanged }: Props) {
  const { lang } = useLang();
  const [busy, setBusy] = useState<string | null>(null);
  const [isEmployee, setIsEmployee] = useState<boolean | null>(null);
  const [salary, setSalary] = useState<string | null>(null);
  const [claimable, setClaimable] = useState<string | null>(null);
  const [withdrawn, setWithdrawn] = useState<string | null>(null);
  const [cusdc, setCusdc] = useState<string | null>(null);
  const [discloseTo, setDiscloseTo] = useState("");
  const [claimNote, setClaimNote] = useState<{ ok: boolean; text: string } | null>(null);

  const LABEL: Record<Field, string> = {
    salary: pick(lang, "每期薪资", "Per-period salary"),
    claimable: pick(lang, "待领工资", "Claimable"),
    withdrawn: pick(lang, "已领累计", "Withdrawn"),
  };

  const refreshState = useCallback(async () => {
    const [emp, aud] = await Promise.all([
      ctx.publicClient.readContract({
        address: CONTRACT_ADDRESS,
        abi: CONTRACT_ABI,
        functionName: "isEmployee",
        args: [account],
      }),
      ctx.publicClient.readContract({
        address: CONTRACT_ADDRESS,
        abi: CONTRACT_ABI,
        functionName: "auditor",
      }),
    ]);
    setIsEmployee(emp);
    setDiscloseTo((cur) => (cur ? cur : aud.toLowerCase() === ZERO_ADDRESS ? "" : aud));
  }, [ctx, account]);

  useEffect(() => {
    refreshState().catch(() => undefined);
    setSalary(null);
    setClaimable(null);
    setWithdrawn(null);
    setCusdc(null);
    setClaimNote(null);
  }, [refreshState]);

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

  async function readHandle(fn: (typeof FIELD_FN)[Field], who: Address): Promise<Hex> {
    const h = await ctx.publicClient.readContract({
      address: CONTRACT_ADDRESS,
      abi: CONTRACT_ABI,
      functionName: fn,
      args: [who],
    });
    return h as Hex;
  }

  const setters: Record<Field, (v: string | null) => void> = {
    salary: setSalary,
    claimable: setClaimable,
    withdrawn: setWithdrawn,
  };

  const onDecrypt = (which: Field) =>
    withBusy(`decrypt-${which}`, async () => {
      const label = LABEL[which];
      const h = await readHandle(FIELD_FN[which], account);
      if (isZeroHandle(h)) {
        setters[which](pick(lang, "0 · 未设置", "0 · not set"));
        log(pick(lang, `${label} 还没有数据（链上句柄为 0）`, `${label} has no data yet (on-chain handle is 0)`), "info");
        return;
      }
      log(pick(lang, `向 relayer 请求解密「我的${label}」…`, `Requesting decryption of "my ${label}" from the relayer…`), "info");
      const v = formatTokenAmount(await decryptHandle(ctx.sdk, h));
      setters[which](v);
      log(pick(lang, `🔓 解密成功：我的${label} = ${v} cUSDC`, `🔓 Decrypted: my ${label} = ${v} cUSDC`), "ok");
    });

  const onDecryptCusdc = () =>
    withBusy("decrypt-cusdc", async () => {
      const h = (await ctx.publicClient.readContract({
        address: CUSDCMOCK_ADDRESS,
        abi: CUSDCMOCK_ABI,
        functionName: "confidentialBalanceOf",
        args: [account],
      })) as Hex;
      if (isZeroHandle(h)) {
        setCusdc("0");
        log(pick(lang, "我的 cUSDCMock 钱包余额为 0（句柄未初始化）", "My cUSDCMock wallet balance is 0 (uninitialized handle)"), "info");
        return;
      }
      const v = formatTokenAmount(await decryptHandle(ctx.sdk, h, CUSDCMOCK_ADDRESS));
      setCusdc(v);
      log(pick(lang, `🔓 解密成功：我的 cUSDC 钱包余额 = ${v}`, `🔓 Decrypted: my cUSDC wallet balance = ${v}`), "ok");
    });

  const onClaim = () =>
    withBusy("claim", async () => {
      setClaimNote(null);
      // 0) 待领句柄为 0 就不要发交易：没有可领的（合约也会以 NothingToClaim 拒绝）
      const before = await readHandle("claimableOf", account);
      if (isZeroHandle(before)) {
        setClaimable(pick(lang, "0 · 无可领", "0 · nothing to claim"));
        setClaimNote({ ok: false, text: pick(lang, "当前没有待领工资，无需再 claim。", "Nothing to claim right now — no need to call claim.") });
        log(pick(lang, "当前没有待领工资（claimable 句柄为 0），无需再 claim", "Nothing to claim (claimable handle is 0) — no need to call claim"), "info");
        return;
      }

      // 1) 先解密「本次待领」，记下来作为本次领取额
      let claimAmount: string | null = null;
      try {
        claimAmount = formatTokenAmount(await decryptHandle(ctx.sdk, before));
        setClaimable(claimAmount);
        log(pick(lang, `本次待领 = ${claimAmount} cUSDC，开始领取…`, `Claimable now = ${claimAmount} cUSDC, claiming…`), "info");
      } catch (e) {
        log(
          pick(
            lang,
            `（先解密待领金额失败：${errorMessage(e)}，继续 claim）`,
            `(Pre-decrypt of claimable failed: ${errorMessage(e)}; continuing with claim)`
          ),
          "info"
        );
      }

      // 2) 发 claim 交易：合约用 ERC-7984 confidentialTransfer 把 cUSDCMock 真实转给你
      const hash = await ctx.walletClient.writeContract({
        address: CONTRACT_ADDRESS,
        abi: CONTRACT_ABI,
        functionName: "claim",
        args: [],
        account,
        chain: bscTestnet,
      });
      await waitTx("claim", hash);

      // 3) 待领句柄应归零
      const after = await readHandle("claimableOf", account);
      setClaimable(
        isZeroHandle(after)
          ? pick(lang, "0 · 已领取", "0 · claimed")
          : pick(lang, "已更新，请重新解密", "Updated — decrypt again")
      );

      // 4) 解密已领累计（注意：是历次 claim 的累加值，不是单次领取额）
      const wh = await readHandle("withdrawnOf", account);
      if (!isZeroHandle(wh)) {
        try {
          const v = formatTokenAmount(await decryptHandle(ctx.sdk, wh));
          setWithdrawn(v);
          const text = pick(
            lang,
            `领取成功！本次领取 ${claimAmount ?? "（未知）"} cUSDC 已由合约真实转入你的钱包 · 已领累计 ${v}（历次 claim 累加值）`,
            `Claimed! ${claimAmount ?? "(unknown)"} cUSDC was transferred from the contract to your wallet · Withdrawn total: ${v} (cumulative)`
          );
          setClaimNote({ ok: true, text });
          log(
            claimAmount
              ? pick(
                  lang,
                  `🔓 已领累计 = ${v} cUSDC（历次 claim 累加值，其中本次领取 = ${claimAmount}）`,
                  `🔓 Withdrawn (cumulative across all claims) = ${v} cUSDC — this claim added ${claimAmount}`
                )
              : pick(lang, `🔓 已领累计（历次累加）= ${v} cUSDC`, `🔓 Withdrawn (cumulative) = ${v} cUSDC`),
            "ok"
          );
        } catch (e) {
          log(pick(lang, `已领累计解密失败：${errorMessage(e)}`, `Failed to decrypt withdrawn: ${errorMessage(e)}`), "err");
        }
      }
      setCusdc(null); // 钱包 cUSDC 余额已变化，请点「解密钱包余额」重新查看
    });

  const onDisclose = () =>
    withBusy("disclose", async () => {
      const to = assertAddress(discloseTo, pick(lang, "披露对象地址", "Disclose-to address"));
      const hash = await ctx.walletClient.writeContract({
        address: CONTRACT_ADDRESS,
        abi: CONTRACT_ABI,
        functionName: "discloseTo",
        args: [to],
        account,
        chain: bscTestnet,
      });
      await waitTx("discloseTo", hash);
      log(
        pick(
          lang,
          `已把 每期薪资/待领/已领 的当前句柄快照披露给 ${shortAddr(to)}（之后新产生的句柄需重新披露）`,
          `Disclosed the current salary / claimable / withdrawn handle snapshot to ${shortAddr(to)} (new handles need re-disclosure)`
        ),
        "ok"
      );
    });

  const notEmployee = isEmployee === false;
  const tileCls = (v: string | null) => (v === null ? "tile" : "tile revealed");
  const valCls = (v: string | null) => (v === null ? "tile-value masked" : v.length > 10 ? "tile-value small" : "tile-value");
  const btnBusy = (key: string, idle: ReactNode, working: string) => (
    <>
      {busy === key && <span className="spin" />}
      {busy === key ? working : idle}
    </>
  );

  return (
    <section className="card panel">
      <div className="panel-head">
        <div>
          <h2>
            <span>👷</span> {pick(lang, "员工面板", "Employee")}
          </h2>
          <p className="panel-desc">
            {pick(
              lang,
              "解密查看自己的加密工资（单位 cUSDC，1 cUSDC = 1 USDC），领取待领薪资时合约会用 ERC-7984 把 cUSDCMock 真实转入你的钱包，并可把当前薪资快照选择性披露给审计员或放贷方。",
              "Decrypt your encrypted payroll (denominated in cUSDC, 1 cUSDC = 1 USDC); claiming makes the contract really transfer cUSDCMock to your wallet via ERC-7984; you can also selectively disclose a snapshot to an auditor or lender."
            )}
          </p>
        </div>
        <span className={`badge ${isEmployee ? "badge-ok" : "badge-warn"}`}>
          {isEmployee === null
            ? pick(lang, "检查中…", "Checking…")
            : isEmployee
              ? pick(lang, `● ${shortAddr(account)} 是已登记员工`, `● ${shortAddr(account)} is a registered employee`)
              : pick(lang, "当前钱包不是已登记员工（只读）", "This wallet is not a registered employee (read-only)")}
        </span>
      </div>

      <Step
        n={1}
        title={pick(lang, "解密查看我的加密工资", "Decrypt my encrypted payroll")}
        tag="salaryOf · claimableOf · withdrawnOf · cUSDCMock.confidentialBalanceOf"
        hint={pick(
          lang,
          "只有你（员工）和雇主能解密自己的薪资数据；解密时 relayer 会校验链上 ACL 授权。金额都是 cUSDC（6 位小数）。",
          "Only you (the employee) and the employer can decrypt your payroll data; the relayer checks the on-chain ACL grant. All amounts are cUSDC (6 decimals)."
        )}
      >
        <div className="tiles">
          <div className={tileCls(salary)}>
            <div className="tile-label">{pick(lang, "每期薪资 Salary (cUSDC)", "Salary per period (cUSDC)")}</div>
            <div className={valCls(salary)}>{salary ?? "••••"}</div>
            <button className="btn btn-violet btn-sm" onClick={() => onDecrypt("salary")} disabled={busy !== null || notEmployee}>
              {btnBusy("decrypt-salary", <>{pick(lang, "🔓 解密每期薪资", "🔓 Decrypt")}</>, pick(lang, "解密中…", "Decrypting…"))}
            </button>
          </div>
          <div className={tileCls(claimable)}>
            <div className="tile-label">{pick(lang, "待领 Claimable (cUSDC)", "Claimable (cUSDC)")}</div>
            <div className={valCls(claimable)}>{claimable ?? "••••"}</div>
            <button className="btn btn-violet btn-sm" onClick={() => onDecrypt("claimable")} disabled={busy !== null || notEmployee}>
              {btnBusy("decrypt-claimable", <>{pick(lang, "🔓 解密待领", "🔓 Decrypt")}</>, pick(lang, "解密中…", "Decrypting…"))}
            </button>
          </div>
          <div className={tileCls(withdrawn)}>
            <div className="tile-label">{pick(lang, "已领累计 Withdrawn (cUSDC)", "Withdrawn (cUSDC)")}</div>
            <div className={valCls(withdrawn)}>{withdrawn ?? "••••"}</div>
            <button className="btn btn-violet btn-sm" onClick={() => onDecrypt("withdrawn")} disabled={busy !== null || notEmployee}>
              {btnBusy("decrypt-withdrawn", <>{pick(lang, "🔓 解密已领", "🔓 Decrypt")}</>, pick(lang, "解密中…", "Decrypting…"))}
            </button>
          </div>
          <div className={tileCls(cusdc)}>
            <div className="tile-label">{pick(lang, "钱包 cUSDC 余额", "Wallet cUSDC balance")}</div>
            <div className={valCls(cusdc)}>{cusdc ?? "••••"}</div>
            <button className="btn btn-violet btn-sm" onClick={onDecryptCusdc} disabled={busy !== null}>
              {btnBusy("decrypt-cusdc", <>{pick(lang, "🔓 解密钱包余额", "🔓 Decrypt")}</>, pick(lang, "解密中…", "Decrypting…"))}
            </button>
          </div>
        </div>
        <p className="hint">
          {pick(
            lang,
            "「待领 claimable」= 雇主发薪时已从池子预留、还没领取的金额；「已领累计 withdrawn」= 这个钱包历次 claim() 的累加值；「钱包 cUSDC 余额」= 你的 cUSDCMock 真实余额（contract 在 claim 时转入）。",
            "Claimable = reserved from the pool by the employer but not yet withdrawn. Withdrawn = cumulative total of every claim() by this wallet. Wallet cUSDC balance = your real cUSDCMock balance (transferred by the contract on claim)."
          )}
        </p>
      </Step>

      <Step
        n={2}
        title={pick(lang, "领取工资（真实 ERC-7984 转账）", "Claim salary (real ERC-7984 transfer)")}
        tag="claim() → cUSDCMock.confidentialTransfer"
        hint={pick(
          lang,
          "claim 后待领句柄归零，已领累计累加，合约把等额 cUSDCMock 密文转给你；没有待领时合约会以 NothingToClaim 拒绝。新产生的句柄需要重新披露给审计员。",
          "After claim the claimable handle is reset to zero, withdrawn accumulates and the contract confidentially transfers the same amount of cUSDCMock to you; with nothing pending the contract reverts with NothingToClaim. New handles must be re-disclosed to the auditor."
        )}
      >
        <div className="row">
          <button className="btn btn-primary" onClick={onClaim} disabled={busy !== null || notEmployee}>
            {btnBusy("claim", <>{pick(lang, "💰 领取全部待领工资", "💰 Claim all claimable salary")}</>, pick(lang, "领取中…", "Claiming…"))}
          </button>
        </div>
        {claimNote && (
          <div className={`result ${claimNote.ok ? "ok" : "info"}`}>
            <span>{claimNote.ok ? "✅" : "ℹ️"}</span>
            <span>{claimNote.text}</span>
          </div>
        )}
      </Step>

      <Step
        n={3}
        title={pick(lang, "选择性披露给审计员 / 放贷方", "Selective disclosure to auditor / lender")}
        tag="discloseTo(address)"
        hint={pick(
          lang,
          "只授权「当前」salary / claimable / withdrawn 的句柄，是快照式的，不会扩散到以后的新数据。",
          "Only the CURRENT salary / claimable / withdrawn handles are authorized — a snapshot; future handles are not covered."
        )}
      >
        <div className="field">
          <label>{pick(lang, "披露对象地址（默认填链上的 auditor）", "Disclose-to address (defaults to the on-chain auditor)")}</label>
          <input className="input mono" value={discloseTo} onChange={(e) => setDiscloseTo(e.target.value)} placeholder="0x…" />
        </div>
        <div className="row">
          <button className="btn btn-violet" onClick={onDisclose} disabled={busy !== null || notEmployee}>
            {btnBusy("disclose", <>{pick(lang, "把当前薪资快照披露给对方", "Disclose current payroll snapshot")}</>, pick(lang, "提交中…", "Submitting…"))}
          </button>
        </div>
      </Step>
    </section>
  );
}
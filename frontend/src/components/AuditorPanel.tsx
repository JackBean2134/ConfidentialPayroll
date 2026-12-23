"use client";

import { useState, type ReactNode } from "react";
import type { Address, Hex } from "viem";
import { CONTRACT_ABI, CONTRACT_ADDRESS, isZeroHandle } from "@/lib/contract";
import type { ZamaContext } from "@/lib/zama";
import { decryptHandle } from "@/lib/fhe";
import { assertAddress, errorMessage, formatTokenAmount } from "@/lib/format";
import { pick, useLang } from "@/lib/i18n";

type LogKind = "info" | "ok" | "err";

interface Props {
  ctx: ZamaContext;
  account: Address;
  isAuditor: boolean;
  log: (text: string, kind?: LogKind, txHash?: string) => void;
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

export default function AuditorPanel({ ctx, isAuditor, log }: Props) {
  const { lang } = useLang();
  const [busy, setBusy] = useState<string | null>(null);
  const [empAddr, setEmpAddr] = useState("0xeddab3AfB159F7dCFC8eCAa949Aa8E5784CD5d44");
  const [salary, setSalary] = useState<string | null>(null);
  const [claimable, setClaimable] = useState<string | null>(null);
  const [withdrawn, setWithdrawn] = useState<string | null>(null);
  const [pool, setPool] = useState<string | null>(null);

  const LABEL: Record<Field, string> = {
    salary: pick(lang, "每期薪资", "Per-period salary"),
    claimable: pick(lang, "待领工资", "Claimable"),
    withdrawn: pick(lang, "已领累计", "Withdrawn"),
  };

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

  const onDecryptEmployee = () =>
    withBusy("emp", async () => {
      const who = assertAddress(empAddr, pick(lang, "员工地址", "Employee address"));
      for (const field of ["salary", "claimable", "withdrawn"] as Field[]) {
        setters[field](null);
      }
      for (const field of ["salary", "claimable", "withdrawn"] as Field[]) {
        const label = LABEL[field];
        try {
          const h = await readHandle(FIELD_FN[field], who);
          if (isZeroHandle(h)) {
            setters[field](pick(lang, "0 · 未设置", "0 · not set"));
            continue;
          }
          const v = formatTokenAmount(await decryptHandle(ctx.sdk, h));
          setters[field](v);
          log(pick(lang, `🔓 审计员解密 ${label} = ${v} cUSDC`, `🔓 Auditor decrypted ${label} = ${v} cUSDC`), "ok");
        } catch (e) {
          const msg = errorMessage(e);
          setters[field](pick(lang, `⛔ 被拒：${msg}`, `⛔ Rejected: ${msg}`));
          log(pick(lang, `${label} 解密被拒：${msg}`, `${label} decryption rejected: ${msg}`), "err");
        }
      }
    });

  const onDecryptPool = () =>
    withBusy("pool", async () => {
      try {
        const h = await ctx.publicClient.readContract({
          address: CONTRACT_ADDRESS,
          abi: CONTRACT_ABI,
          functionName: "pool",
        });
        if (isZeroHandle(h)) {
          setPool(pick(lang, "0 · 未充值", "0 · not funded"));
          return;
        }
        const v = formatTokenAmount(await decryptHandle(ctx.sdk, h));
        setPool(v);
        log(pick(lang, `🔓 审计员解密 资金池 = ${v} cUSDC`, `🔓 Auditor decrypted pool = ${v} cUSDC`), "ok");
      } catch (e) {
        const msg = errorMessage(e);
        setPool(pick(lang, `⛔ 被拒：${msg}`, `⛔ Rejected: ${msg}`));
        log(pick(lang, `资金池解密被拒：${msg}`, `Pool decryption rejected: ${msg}`), "err");
      }
    });

  const tileCls = (v: string | null) => (v === null ? "tile" : "tile revealed");
  const valCls = (v: string | null) => (v === null ? "tile-value masked" : v.length > 10 ? "tile-value small" : "tile-value");

  return (
    <section className="card panel">
      <div className="panel-head">
        <div>
          <h2>
            <span>🧾</span> {pick(lang, "审计员面板", "Auditor")}
          </h2>
          <p className="panel-desc">
            {pick(
              lang,
              "审计员只能解密被明确披露的快照：员工用 discloseTo 披露薪资，雇主用 disclosePoolToAuditor 披露资金池。金额单位 cUSDC（6 位小数，1 cUSDC = 1 USDC）。",
              "An auditor can only decrypt snapshots that were explicitly disclosed: employees call discloseTo, the employer calls disclosePoolToAuditor. Amounts are in cUSDC (6 decimals, 1 cUSDC = 1 USDC)."
            )}
          </p>
        </div>
        <span className={`badge ${isAuditor ? "badge-ok" : "badge-warn"}`}>
          {isAuditor
            ? pick(lang, "● 当前钱包 = auditor", "● Connected as auditor")
            : pick(lang, "当前钱包不是 auditor（也可测试被 ACL 拒绝）", "Not the on-chain auditor (try decrypting to see the ACL rejection)")}
        </span>
      </div>

      <Step
        n={1}
        title={pick(lang, "查看某位员工的披露快照", "View an employee's disclosed snapshot")}
        tag="salaryOf · claimableOf · withdrawnOf"
        hint={pick(
          lang,
          "员工调用 discloseTo(auditor) 之前，relayer 会以 ACL 未授权拒绝（NotEntitled）；披露后只能解到当时的快照。",
          "Before the employee calls discloseTo(auditor), the relayer rejects with NotEntitled (ACL not granted); after disclosure only that snapshot can be decrypted."
        )}
      >
        <div className="field">
          <label>{pick(lang, "员工地址", "Employee address")}</label>
          <input className="input mono" value={empAddr} onChange={(e) => setEmpAddr(e.target.value)} placeholder="0x…" />
        </div>
        <div className="row">
          <button className="btn btn-primary" onClick={onDecryptEmployee} disabled={busy !== null}>
            {busy === "emp" && <span className="spin" />}
            {busy === "emp"
              ? pick(lang, "解密中…", "Decrypting…")
              : pick(lang, "🔓 解密 每期薪资 / 待领 / 已领", "🔓 Decrypt salary / claimable / withdrawn")}
          </button>
        </div>
        <div className="tiles">
          <div className={tileCls(salary)}>
            <div className="tile-label">{pick(lang, "每期薪资 Salary (cUSDC)", "Salary per period (cUSDC)")}</div>
            <div className={valCls(salary)}>{salary ?? "••••"}</div>
          </div>
          <div className={tileCls(claimable)}>
            <div className="tile-label">{pick(lang, "待领 Claimable (cUSDC)", "Claimable (cUSDC)")}</div>
            <div className={valCls(claimable)}>{claimable ?? "••••"}</div>
          </div>
          <div className={tileCls(withdrawn)}>
            <div className="tile-label">{pick(lang, "已领累计 Withdrawn (cUSDC)", "Withdrawn (cUSDC)")}</div>
            <div className={valCls(withdrawn)}>{withdrawn ?? "••••"}</div>
          </div>
        </div>
      </Step>

      <Step
        n={2}
        title={pick(lang, "查看公司资金池快照", "View the company pool snapshot")}
        tag="pool()"
        hint={pick(
          lang,
          "需要雇主先调用 disclosePoolToAuditor() 才会授权。",
          "Only authorized after the employer calls disclosePoolToAuditor()."
        )}
      >
        <div className="row">
          <button className="btn btn-violet" onClick={onDecryptPool} disabled={busy !== null}>
            {busy === "pool" && <span className="spin" />}
            {busy === "pool" ? pick(lang, "解密中…", "Decrypting…") : pick(lang, "🔓 解密资金池 pool", "🔓 Decrypt pool")}
          </button>
          {pool !== null && (
            <span className="pool-balance">
              <span className="k">{pick(lang, "资金池", "Pool")}</span>
              <span className="v" style={pool.length > 12 ? { fontSize: 13, fontFamily: "var(--sans)" } : undefined}>
                {pool} cUSDC
              </span>
            </span>
          )}
        </div>
      </Step>
    </section>
  );
}
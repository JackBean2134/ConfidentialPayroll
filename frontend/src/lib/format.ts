import { BaseError, ContractFunctionRevertedError } from "viem";
import { TOKEN_DECIMALS, TOKEN_UNIT } from "./contract";

export function shortAddr(a?: string | null, head = 6, tail = 4): string {
  if (!a) return "—";
  return `${a.slice(0, head)}…${a.slice(-tail)}`;
}

export function shortHash(h?: string | null): string {
  if (!h) return "—";
  return `${h.slice(0, 10)}…${h.slice(-6)}`;
}

/** 把 viem / 钱包 / SDK 抛出的错误压成一行能看的文案 */
export function errorMessage(err: unknown): string {
  let msg: string;
  if (err instanceof BaseError) {
    const revert = err.walk((e) => e instanceof ContractFunctionRevertedError) as ContractFunctionRevertedError | null;
    const name = revert?.data?.errorName;
    if (name) return `Reverted: ${name}() · 合约拒绝`;
    msg = err.shortMessage || err.message;
  } else {
    msg = err instanceof Error ? err.message : String(err);
  }
  return msg.length > 220 ? `${msg.slice(0, 220)}…` : msg;
}

/** 解析 euint64 的正整数输入（不缩放） */
export function parsePositiveUint(input: string, label = "Amount"): bigint {
  const t = input.trim();
  if (!/^\d+$/.test(t)) throw new Error(`${label}: must be a positive integer（必须为正整数）`);
  const v = BigInt(t);
  if (v <= 0n) throw new Error(`${label}: must be > 0（必须大于 0）`);
  if (v >= 1n << 64n) throw new Error(`${label}: exceeds euint64 range（超出 euint64 范围）`);
  return v;
}

/**
 * 解析人类可读的 cUSDC 金额（最多 6 位小数）→ 链上最小单位 bigint（× 10^6）。
 * 例："3000" → 3_000_000_000n；"12.5" → 12_500_000n
 */
export function parseTokenAmount(input: string, label = "Amount"): bigint {
  const t = input.trim().replace(/,/g, "");
  const m = /^(\d+)(?:\.(\d{1,6}))?$/.exec(t);
  if (!m) {
    throw new Error(`${label}: invalid amount — 请输入最多 ${TOKEN_DECIMALS} 位小数的正数，如 10000 或 12.5`);
  }
  const whole = BigInt(m[1]);
  const frac = BigInt((m[2] ?? "").padEnd(TOKEN_DECIMALS, "0"));
  const v = whole * TOKEN_UNIT + frac;
  if (v <= 0n) throw new Error(`${label}: must be > 0（必须大于 0）`);
  if (v >= 1n << 64n) throw new Error(`${label}: exceeds euint64 range（超出 euint64 范围）`);
  return v;
}

/** 链上最小单位（bigint 或十进制字符串）→ 人类可读 cUSDC 字符串（去掉多余的 0） */
export function formatTokenAmount(v: bigint | string): string {
  let n: bigint;
  try {
    n = typeof v === "bigint" ? v : BigInt(String(v).trim());
  } catch {
    return String(v);
  }
  const neg = n < 0n;
  if (neg) n = -n;
  const whole = n / TOKEN_UNIT;
  const frac = n % TOKEN_UNIT;
  let s = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  if (frac > 0n) {
    s += "." + frac.toString().padStart(TOKEN_DECIMALS, "0").replace(/0+$/, "");
  }
  return (neg ? "-" : "") + s;
}

/** 校验 0x 开头的 40 位十六进制地址 */
export function assertAddress(input: string, label = "Address"): `0x${string}` {
  const t = input.trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(t)) throw new Error(`${label}: invalid address, expect 0x + 40 hex chars（地址格式不正确）`);
  return t as `0x${string}`;
}
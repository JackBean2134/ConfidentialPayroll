/**
 * agent/src/format.mjs — 纯工具函数（零依赖，浏览器 / Node 通用）
 */

/** 大整数 → 十进制字符串，去掉多余的尾随 0（decimals 默认 6，对应 cUSDC） */
export function formatToken(value, decimals = 6) {
  let v = BigInt(value ?? 0n);
  const neg = v < 0n;
  if (neg) v = -v;
  const base = 10n ** BigInt(decimals);
  const whole = v / base;
  const frac = v % base;
  if (frac === 0n) return `${neg ? "-" : ""}${whole.toString()}`;
  const fracStr = frac.toString().padStart(decimals, "0").replace(/0+$/, "");
  return `${neg ? "-" : ""}${whole.toString()}.${fracStr}`;
}

/** 0x1234…abcd */
export function shortAddr(addr) {
  const s = String(addr ?? "");
  if (s.length <= 12) return s;
  return `${s.slice(0, 6)}…${s.slice(-4)}`;
}

/** 0x1234…cdef（交易哈希） */
export function shortHash(hash) {
  const s = String(hash ?? "");
  if (s.length <= 20) return s;
  return `${s.slice(0, 10)}…${s.slice(-6)}`;
}

/** unix 秒 → "YYYY-MM-DD HH:mm:ss UTC" */
export function formatTimestamp(ts) {
  const n = Number(ts);
  if (!Number.isFinite(n) || n <= 0) return "—";
  return new Date(n * 1000).toISOString().replace("T", " ").slice(0, 19) + " UTC";
}
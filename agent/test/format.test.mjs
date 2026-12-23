import { test } from "node:test";
import assert from "node:assert/strict";
import { formatToken, shortAddr, shortHash, formatTimestamp } from "../src/format.mjs";

test("format: formatToken 6 位精度去尾零", () => {
  assert.equal(formatToken(3000n * 1_000_000n), "3000");
  assert.equal(formatToken(1_500_000n), "1.5");
  assert.equal(formatToken(0n), "0");
  assert.equal(formatToken(1n), "0.000001");
  assert.equal(formatToken(-2_500_000n), "-2.5");
});

test("format: formatToken 接受字符串 BigInt 输入", () => {
  assert.equal(formatToken("12000000"), "12");
  assert.equal(formatToken(undefined), "0");
});

test("format: shortAddr / shortHash / formatTimestamp", () => {
  assert.equal(shortAddr("0xeddaB3afB159F7dCFC8eCAa949Aa8E5784CD5d44"), "0xedda…5d44");
  assert.equal(shortHash("0x7bb0f6ff999977be8de5bdf58add2f1fc8cf69b30ddbdd45daf339ed0206b840"), "0x7bb0f6ff…06b840");
  assert.equal(formatTimestamp(0), "—");
  assert.equal(formatTimestamp(1798013474), "2026-12-23 08:11:14 UTC");
});
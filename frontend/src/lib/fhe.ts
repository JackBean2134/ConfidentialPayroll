import type { ZamaSDK } from "@zama-fhe/sdk";
import type { Hex } from "viem";
import { CONTRACT_ADDRESS } from "./contract";

/**
 * 用 Zama SDK 向 relayer 申请「用户解密」。
 * 只有 ACL 上被 FHE.allow 授权的地址才能解出明文，否则 relayer 会拒绝（NotEntitled）。
 * 首次调用会弹钱包签名（EIP-712 permit），之后同一会话复用 permit。
 *
 * @param contractAddress 产生该密文句柄的合约地址（默认 ConfidentialPayroll；解密 cUSDCMock 余额时传 cUSDCMock 地址）
 */
export async function decryptHandle(sdk: ZamaSDK, handle: Hex, contractAddress: Hex = CONTRACT_ADDRESS): Promise<string> {
  const result = await sdk.decryption.decryptValues([
    { encryptedValue: handle, contractAddress },
  ]);
  const value = (result as Record<string, unknown>)[handle];
  if (value === undefined) throw new Error("解密结果中没有该句柄的明文");
  return String(value);
}

export function isTruthyBool(v: string): boolean {
  return v === "true" || v === "1" || v === "0x1";
}
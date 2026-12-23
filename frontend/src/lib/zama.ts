import { createPublicClient, createWalletClient, custom, http } from "viem";
import type { Address, EIP1193Provider, PublicClient, WalletClient } from "viem";
import { bscTestnet as bscTestnetViem } from "viem/chains";
import { createConfig } from "@zama-fhe/sdk/viem";
import { ZamaSDK, indexedDBStorage, memoryStorage } from "@zama-fhe/sdk";
import { web } from "@zama-fhe/sdk/web";
import { bscTestnet as bscTestnetZama } from "@zama-fhe/sdk/chains";
import { RPC_URL } from "./contract";

export interface ZamaContext {
  sdk: ZamaSDK;
  publicClient: PublicClient;
  walletClient: WalletClient;
}

/**
 * 用当前 EIP-1193 钱包 + 公共 RPC 构造 Zama SDK 上下文：
 * - encrypt：在 Web Worker 里本地生成密文 + ZK 证明（web() 默认 offloadEncrypt: "auto"）
 * - decryptValues：向 relayer 申请用户解密（钱包签 EIP-712 permit，ACL 授权才返回明文）
 * - storage：IndexedDB 持久化 ML-KEM 传输密钥；permit 放内存（刷新页面重新签名）
 */
export function createZamaContext(ethereum: EIP1193Provider, account: Address): ZamaContext {
  const publicClient = createPublicClient({ chain: bscTestnetViem, transport: http(RPC_URL) });
  const walletClient = createWalletClient({ account, chain: bscTestnetViem, transport: custom(ethereum) });
  const chain = { ...bscTestnetZama, network: RPC_URL };
  const sdk = new ZamaSDK(
    createConfig({
      chains: [chain],
      publicClient,
      walletClient,
      ethereum,
      storage: indexedDBStorage,
      permitStorage: memoryStorage,
      relayers: { [chain.id]: web() },
    })
  );
  return { sdk, publicClient, walletClient };
}

"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Address, EIP1193Provider } from "viem";
import { CHAIN_ID } from "./contract";

export type InjectedProvider = EIP1193Provider & {
  on?: (event: string, handler: (...args: any[]) => void) => void;
  removeListener?: (event: string, handler: (...args: any[]) => void) => void;
  isMetaMask?: boolean;
};

declare global {
  interface Window {
    ethereum?: InjectedProvider;
  }
}

export type ConnectStage = "idle" | "accounts" | "network";

export interface WalletState {
  available: boolean;
  ethereum: InjectedProvider | null;
  account: Address | null;
  chainId: number | null;
  connecting: boolean;
  stage: ConnectStage;
  error: string | null;
}

const BSC_TESTNET_HEX = "0x61";
const REQUEST_TIMEOUT_MS = 90_000;
const TIMEOUT_MSG =
  "连接超时：请在 MetaMask 弹窗中确认后重试 / Timed out — confirm in the MetaMask popup and retry";

function withTimeout<T>(p: Promise<T>, ms: number, msg: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(msg)), ms);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      }
    );
  });
}

/** 把钱包抛出的 EIP-1193 错误码翻译成人话 */
export function walletErrorMessage(e: unknown): string {
  const err = e as { code?: number; message?: string; data?: { originalError?: { code?: number } } };
  const code = err?.code ?? err?.data?.originalError?.code;
  if (code === 4001) return "已在钱包中取消 / Request rejected in wallet";
  if (code === -32002)
    return "MetaMask 里已有一个待处理的请求：请先打开 MetaMask 扩展完成或关闭它，再点一次 / A MetaMask request is already pending — open MetaMask to confirm or dismiss it, then retry";
  if (code === 4902) return "钱包里还没有 BSC 测试网 / BSC Testnet is not added to the wallet yet";
  return err?.message ?? String(e);
}

async function switchOrAddBscTestnet(eth: InjectedProvider): Promise<number> {
  const before = Number((await eth.request({ method: "eth_chainId" })) as string);
  if (before === CHAIN_ID) return before;
  try {
    await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: BSC_TESTNET_HEX }] });
  } catch (e) {
    const err = e as { code?: number; data?: { originalError?: { code?: number } } };
    if (err?.code === 4902 || err?.data?.originalError?.code === 4902) {
      await eth.request({
        method: "wallet_addEthereumChain",
        params: [
          {
            chainId: BSC_TESTNET_HEX,
            chainName: "BNB Smart Chain Testnet",
            nativeCurrency: { name: "tBNB", symbol: "tBNB", decimals: 18 },
            rpcUrls: ["https://bsc-testnet-rpc.publicnode.com"],
            blockExplorerUrls: ["https://testnet.bscscan.com"],
          },
        ],
      });
    } else {
      throw e;
    }
  }
  return Number((await eth.request({ method: "eth_chainId" })) as string);
}

export function useWallet() {
  const [state, setState] = useState<WalletState>({
    available: false,
    ethereum: null,
    account: null,
    chainId: null,
    connecting: false,
    stage: "idle",
    error: null,
  });
  const connectingRef = useRef(false);

  useEffect(() => {
    const eth = typeof window !== "undefined" ? window.ethereum : undefined;
    if (!eth) return;
    setState((s) => ({ ...s, available: true, ethereum: eth }));

    let cancelled = false;
    (async () => {
      try {
        const accounts = (await eth.request({ method: "eth_accounts" })) as Address[];
        const chainId = Number((await eth.request({ method: "eth_chainId" })) as string);
        if (!cancelled) setState((s) => ({ ...s, account: accounts[0] ?? null, chainId }));
      } catch {
        /* 未授权时忽略 */
      }
    })();

    const onAccounts = (...args: unknown[]) => {
      const accounts = (args[0] ?? []) as Address[];
      setState((s) => ({ ...s, account: accounts[0] ?? null, error: null }));
    };
    const onChain = (...args: unknown[]) => {
      setState((s) => ({ ...s, chainId: Number(args[0] as string) }));
    };
    eth.on?.("accountsChanged", onAccounts);
    eth.on?.("chainChanged", onChain);
    return () => {
      cancelled = true;
      eth.removeListener?.("accountsChanged", onAccounts);
      eth.removeListener?.("chainChanged", onChain);
    };
  }, []);

  const connect = useCallback(async () => {
    const eth = typeof window !== "undefined" ? window.ethereum : undefined;
    if (!eth) {
      setState((s) => ({ ...s, error: "未检测到浏览器钱包 (MetaMask) / No browser wallet detected — install one and refresh" }));
      return;
    }
    // 防止重复点击叠加多个待处理请求（MetaMask 会报 -32002 并一直转圈）
    if (connectingRef.current) return;
    connectingRef.current = true;
    setState((s) => ({ ...s, connecting: true, stage: "accounts", error: null }));
    try {
      const accounts = (await withTimeout(
        eth.request({ method: "eth_requestAccounts" }) as Promise<Address[]>,
        REQUEST_TIMEOUT_MS,
        TIMEOUT_MSG
      )) as Address[];
      if (!accounts[0]) throw new Error("钱包没有返回账户 / Wallet returned no account");
      const account = accounts[0];

      let chainId = Number((await eth.request({ method: "eth_chainId" })) as string);
      if (chainId !== CHAIN_ID) {
        // 这一步会弹 MetaMask 的「切换网络」确认框
        setState((s) => ({ ...s, stage: "network" }));
        chainId = await withTimeout(switchOrAddBscTestnet(eth), REQUEST_TIMEOUT_MS, TIMEOUT_MSG);
      }
      setState((s) => ({
        ...s,
        ethereum: eth,
        connecting: false,
        stage: "idle",
        account,
        chainId,
        error: null,
      }));
    } catch (e) {
      setState((s) => ({ ...s, connecting: false, stage: "idle", error: walletErrorMessage(e) }));
    } finally {
      connectingRef.current = false;
    }
  }, []);

  const switchNetwork = useCallback(async () => {
    const eth = window.ethereum;
    if (!eth) return;
    try {
      const chainId = await withTimeout(switchOrAddBscTestnet(eth), REQUEST_TIMEOUT_MS, TIMEOUT_MSG);
      setState((s) => ({ ...s, chainId, error: null }));
    } catch (e) {
      setState((s) => ({ ...s, error: walletErrorMessage(e) }));
    }
  }, []);

  return { ...state, connect, switchNetwork };
}

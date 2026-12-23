import { parseAbi } from "viem";

/** 已部署在 BSC 测试网（chainId 97）的 ConfidentialPayroll v1.1 地址（真实 ERC-7984 cUSDCMock 结算） */
export const CONTRACT_ADDRESS = (process.env.NEXT_PUBLIC_CONTRACT_ADDRESS ??
  "0xFE951C7f57f16425981be6E72872215ef5c50ca9") as `0x${string}`;

/** Zama 官方 BSC Testnet cUSDCMock（ERC-7984 机密 USDC 包装器） */
export const CUSDCMOCK_ADDRESS = (process.env.NEXT_PUBLIC_CUSDCMOCK_ADDRESS ??
  "0xbD875FBC6048461f703691793049Da082CeF9e78") as `0x${string}`;

/** cUSDCMock 的底层 ERC-20：USDCMock（公开 mint 的测试 USDC） */
export const USDCMOCK_ADDRESS = (process.env.NEXT_PUBLIC_USDCMOCK_ADDRESS ??
  "0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC") as `0x${string}`;

export const RPC_URL =
  process.env.NEXT_PUBLIC_BSC_TESTNET_RPC ?? "https://bsc-testnet-rpc.publicnode.com";

export const CHAIN_ID = 97;
export const EXPLORER_URL = "https://testnet.bscscan.com";

/** cUSDCMock / USDCMock 都是 6 位小数：1 cUSDC = 1_000_000 最小单位 */
export const TOKEN_DECIMALS = 6;
export const TOKEN_UNIT = 10n ** 6n;

export const ZERO_HANDLE =
  "0x0000000000000000000000000000000000000000000000000000000000000000" as const;
export const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000" as const;

export function isZeroHandle(h: string): boolean {
  return h.toLowerCase() === ZERO_HANDLE;
}

/** ConfidentialPayroll v1.1 最小 ABI（euint64 / ebool 在 ABI 里都是 bytes32） */
export const CONTRACT_ABI = parseAbi([
  // ---- 写 ----
  "function fund(bytes32 encAmount, bytes proof)",
  "function setEmployeeSalary(address employee, bytes32 encSalary, bytes proof)",
  "function paySalary(address employee)",
  "function paySalaryBatch(address[] employees)",
  "function claim()",
  "function setAuditor(address newAuditor)",
  "function discloseTo(address to)",
  "function disclosePoolToAuditor()",
  "function publishLastPayResult(address employee)",
  // ---- 读 ----
  "function employer() view returns (address)",
  "function auditor() view returns (address)",
  "function token() view returns (address)",
  "function employeesCount() view returns (uint256)",
  "function isEmployee(address) view returns (bool)",
  "function salaryOf(address employee) view returns (bytes32)",
  "function claimableOf(address employee) view returns (bytes32)",
  "function withdrawnOf(address employee) view returns (bytes32)",
  "function pool() view returns (bytes32)",
  "function tokenBalance() view returns (bytes32)",
  "function lastPaySuccessOf(address employee) view returns (bytes32)",
  "function isLastPayResultPublic(address employee) view returns (bool)",
  // ---- 自定义错误 ----
  "error NotEmployer()",
  "error NotEmployee()",
  "error ZeroAddress()",
  "error NoAuditor()",
  "error PoolNotFunded()",
  "error NothingToClaim()",
  "error NotTokenOperator()",
  "error EmptyBatch()",
  "error BatchTooLarge()",
  "error NoPayrollRecord()",
]);

/** ERC-7984 cUSDCMock 用到的接口 */
export const CUSDCMOCK_ABI = parseAbi([
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
  "function underlying() view returns (address)",
  "function rate() view returns (uint256)",
  "function isOperator(address holder, address spender) view returns (bool)",
  "function setOperator(address operator, uint48 until)",
  "function confidentialBalanceOf(address account) view returns (bytes32)",
  "function wrap(address to, uint256 amount) returns (bytes32)",
]);

/** 底层测试 USDC（ERC-20，公开 mint） */
export const USDCMOCK_ABI = parseAbi([
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
  "function mint(address to, uint256 amount)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function balanceOf(address account) view returns (uint256)",
]);
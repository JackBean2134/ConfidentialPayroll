#!/usr/bin/env node
/**
 * e2e/confidential-e2e.mjs — ConfidentialPayroll v1.1（真实 ERC-7984 cUSDCMock 结算）
 *
 * 对已部署在 BSC 测试网（chainId 97）的 ConfidentialPayroll 做端到端验证：
 *   0. 准备：USDCMock.mint → approve → cUSDCMock.wrap → 雇主持有 cUSDCMock；cUSDCMock.setOperator(payroll)
 *   1. fund(10000 cUSDC) → 池子 10000、雇主 cUSDC 余额 10000、合约托管 10000
 *   2. setEmployeeSalary(employee, 3000) → employee/employer 解密 3000；auditor 未授权被拒
 *   3. paySalary(employee) → 池子 7000、lastPaySuccess=true、claimable 3000（合约托管仍 10000，尚未转出）
 *   4. setAuditor + employee.discloseTo(auditor) + disclosePoolToAuditor → auditor 解密快照
 *   5. employee.claim() → 员工 cUSDC 余额 3000、withdrawn 3000、合约托管 7000
 *   6. 二次 claim → 被 NothingToClaim 拒绝
 *   7. 新增 bob(2000) → paySalaryBatch([employee, bob]) → 池子 2000；bob / employee 各自 claim 成功
 *
 * 金额单位：cUSDCMock / USDCMock 均为 6 位小数，脚本里 1 USDC = 1_000_000n。
 * 运行：NODE_USE_ENV_PROXY=1 node e2e/confidential-e2e.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createPublicClient, createWalletClient, http, parseAbi, getAddress, formatUnits } from "viem";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import { bscTestnet as bscTestnetViem } from "viem/chains";
import { createConfig } from "@zama-fhe/sdk/viem";
import { ZamaSDK, memoryStorage } from "@zama-fhe/sdk";
import { node } from "@zama-fhe/sdk/node";
import { bscTestnet } from "@zama-fhe/sdk/chains";

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, "..");

// ---------- 读取 .env ----------
const ENV = {};
for (const raw of fs.readFileSync(path.join(ROOT, ".env"), "utf8").split(/\r?\n/)) {
  const line = raw.trim();
  if (!line || line.startsWith("#")) continue;
  const i = line.indexOf("=");
  if (i > 0) ENV[line.slice(0, i).trim()] = line.slice(i + 1).trim();
}
for (const k of ["BSC_TESTNET_RPC", "CONTRACT_ADDRESS", "PRIVATE_KEY", "EMPLOYEE_PRIVATE_KEY", "AUDITOR_PRIVATE_KEY"]) {
  if (!ENV[k]) throw new Error(`.env 缺少 ${k}`);
}
const RPC = ENV.BSC_TESTNET_RPC;
const CONTRACT = getAddress(ENV.CONTRACT_ADDRESS);

// Zama 官方 BSC Testnet 地址（docs.zama.org）
const CUSDCMOCK = getAddress("0xbD875FBC6048461f703691793049Da082CeF9e78");
const USDCMOCK = getAddress("0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC");

const ONE = 1_000_000n; // 6 decimals

// ---------- ABI ----------
const PAYROLL_ABI = parseAbi([
  "function fund(bytes32 encAmount, bytes proof)",
  "function setEmployeeSalary(address employee, bytes32 encSalary, bytes proof)",
  "function paySalary(address employee)",
  "function paySalaryBatch(address[] employees)",
  "function claim()",
  "function setAuditor(address newAuditor)",
  "function discloseTo(address to)",
  "function disclosePoolToAuditor()",
  "function publishLastPayResult(address employee)",
  "function isLastPayResultPublic(address employee) view returns (bool)",
  "function salaryOf(address employee) view returns (bytes32)",
  "function claimableOf(address employee) view returns (bytes32)",
  "function withdrawnOf(address employee) view returns (bytes32)",
  "function pool() view returns (bytes32)",
  "function tokenBalance() view returns (bytes32)",
  "function lastPaySuccessOf(address employee) view returns (bytes32)",
  "function employer() view returns (address)",
  "function auditor() view returns (address)",
  "function token() view returns (address)",
  "function employeesCount() view returns (uint256)",
  "error NotEmployer()",
  "error NotEmployee()",
  "error NothingToClaim()",
  "error NotTokenOperator()",
  "error EmptyBatch()",
  "error BatchTooLarge()",
  "error NoPayrollRecord()",
]);

const TOKEN_ABI = parseAbi([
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

const USDCMOCK_ABI = parseAbi([
  "function mint(address to, uint256 amount)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function balanceOf(address account) view returns (uint256)",
  "function decimals() view returns (uint8)",
]);

const ZERO_HANDLE = `0x${"0".repeat(64)}`;

// ---------- 断言 / 工具 ----------
let passed = 0;
function assertEq(actual, expected, label) {
  if (String(actual).toLowerCase() !== String(expected).toLowerCase()) {
    throw new Error(`断言失败 [${label}]: 期望 ${expected}，实际 ${actual}`);
  }
  passed++;
  console.log(`  ✅ ${label} = ${String(actual)}`);
}
function assertTrue(cond, label) {
  if (!cond) throw new Error(`断言失败 [${label}]`);
  passed++;
  console.log(`  ✅ ${label}`);
}
function toBool(v) {
  return v === true || v === 1n || v === 1 || v === "1" || v === "true" || v === "0x1";
}
function usdc(v) {
  return `${formatUnits(BigInt(v), 6)} cUSDC`;
}
function isZeroHandle(h) {
  return String(h).toLowerCase() === ZERO_HANDLE;
}

function makeActor(name, pk) {
  const account = privateKeyToAccount(pk);
  const transport = http(RPC, { timeout: 120_000 });
  const publicClient = createPublicClient({ chain: bscTestnetViem, transport });
  const walletClient = createWalletClient({ account, chain: bscTestnetViem, transport });
  const chain = { ...bscTestnet, network: RPC };
  const config = createConfig({
    chains: [chain],
    publicClient,
    walletClient,
    storage: memoryStorage,
    relayers: { [chain.id]: node() },
  });
  const sdk = new ZamaSDK(config);
  return { name, account, address: account.address, sdk, publicClient, walletClient };
}

async function sendRaw(actor, address, abi, functionName, args = []) {
  const signer = actor.sdk.signer;
  if (!signer) throw new Error(`${actor.name}: sdk.signer 不存在（写操作需要 walletClient）`);
  const txHash = await signer.writeContract({ address, abi, functionName, args });
  const receipt = await actor.sdk.provider.waitForTransactionReceipt(txHash);
  const ok = receipt.status === "success" || receipt.status === 1 || receipt.status === "0x1";
  if (!ok) throw new Error(`${actor.name}.${functionName} 交易失败: ${txHash} status=${receipt.status}`);
  console.log(`  [${actor.name}] ${functionName} → tx ${txHash} @ block ${receipt.blockNumber}`);
  return receipt;
}
const send = (actor, functionName, args = []) => sendRaw(actor, CONTRACT, PAYROLL_ABI, functionName, args);

async function read(actor, functionName, args = []) {
  return await actor.sdk.provider.readContract({ address: CONTRACT, abi: PAYROLL_ABI, functionName, args });
}
async function readToken(actor, functionName, args = []) {
  return await actor.sdk.provider.readContract({ address: CUSDCMOCK, abi: TOKEN_ABI, functionName, args });
}

async function decryptHandle(actor, handle, label, contractAddress = CONTRACT) {
  if (isZeroHandle(handle)) {
    console.log(`  🔓 ${actor.name} 解密 ${label} = (未初始化句柄 0x0，视为无余额/未产生)`);
    return 0n;
  }
  // relayer 的 ACL 校验依赖网关对新句柄的同步，刚上链的句柄偶尔会瞬时失败：重试 4 次
  let lastErr;
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const out = await actor.sdk.decryption.decryptValues([{ encryptedValue: handle, contractAddress }]);
      const v = out[handle];
      console.log(`  🔓 ${actor.name} 解密 ${label} = ${String(v)}`);
      return v;
    } catch (e) {
      lastErr = e;
      const msg = String(e?.shortMessage ?? e?.message ?? e).replace(/\s+/g, " ").slice(0, 110);
      console.log(`  ⏳ ${actor.name} 解密 ${label} 第 ${attempt} 次失败（重试中）: ${msg}`);
      await new Promise((r) => setTimeout(r, 4000));
    }
  }
  throw lastErr;
}
async function decryptU64(actor, handle, label, contractAddress = CONTRACT) {
  const v = await decryptHandle(actor, handle, label, contractAddress);
  return BigInt(v);
}
async function decryptTokenBal(actor, who, label) {
  const handle = await readToken(actor, "confidentialBalanceOf", [who]);
  const v = await decryptU64(actor, handle, `${label} cUSDCMock 余额`, CUSDCMOCK);
  return v;
}

async function encryptUint64(actor, value) {
  const { encryptedValues, inputProof } = await actor.sdk.encrypt({
    values: [{ value: BigInt(value), type: "euint64" }],
    contractAddress: CONTRACT,
    userAddress: actor.address,
  });
  return { enc: encryptedValues[0], proof: inputProof };
}

async function main() {
  console.log("========================================================");
  console.log("ConfidentialPayroll v1.1 链上真实加密交互验证（BSC Testnet 97）");
  console.log("Contract :", CONTRACT);
  console.log("cUSDCMock:", CUSDCMOCK);
  console.log("USDCMock :", USDCMOCK);
  console.log("========================================================");

  const employer = makeActor("employer", ENV.PRIVATE_KEY);
  const employee = makeActor("employee", ENV.EMPLOYEE_PRIVATE_KEY);
  const auditor = makeActor("auditor", ENV.AUDITOR_PRIVATE_KEY);
  console.log("employer:", employer.address);
  console.log("employee:", employee.address);
  console.log("auditor :", auditor.address);

  // ---------- 0. 检查合约 & 代币元数据，把雇主手里的 USDCMock 包装成 cUSDCMock ----------
  console.log("\n[步骤 0] 准备 cUSDCMock：USDCMock.mint → approve → cUSDCMock.wrap → cUSDCMock.setOperator");
  let cUsdcBase = 0n; // 雇主 cUSDCMock 历史基线余额（链上状态可能留有以前测试的余额）
  let employeeCusdcBase = 0n; // 员工 cUSDCMock 历史基线余额
  {
    assertEq(await read(employer, "employer"), employer.address, "合约 employer()");
    assertEq(await read(employer, "token"), CUSDCMOCK, "合约 token() = cUSDCMock");
    employeeCusdcBase = await decryptTokenBal(employee, employee.address, "employee(基线)");

    const name = await readToken(employer, "name");
    const symbol = await readToken(employer, "symbol");
    const decimals = await readToken(employer, "decimals");
    const underlying = await readToken(employer, "underlying");
    const rate = await readToken(employer, "rate");
    console.log(`  cUSDCMock: name="${name}" symbol=${symbol} decimals=${decimals} underlying=${underlying} rate=${rate}`);
    assertEq(symbol, "cUSDCMock", "代币 symbol");
    assertEq(underlying, USDCMOCK, "wrapper underlying() = USDCMock");
    assertEq(rate, 1n, "wrapper rate() = 1");

    const usdcRead = (fn, args = []) => employer.sdk.provider.readContract({ address: USDCMOCK, abi: USDCMOCK_ABI, functionName: fn, args });
    const wantWrap = 20_000n * ONE; // 20000 USDC
    let usdcBal = await usdcRead("balanceOf", [employer.address]);
    console.log(`  雇主 USDCMock(ERC20) 余额 = ${formatUnits(usdcBal, 6)}`);
    if (usdcBal < wantWrap) {
      const need = wantWrap - usdcBal;
      await sendRaw(employer, USDCMOCK, USDCMOCK_ABI, "mint", [employer.address, need]);
      usdcBal = await usdcRead("balanceOf", [employer.address]);
      console.log(`  雇主 USDCMock(ERC20) 余额（mint 后）= ${formatUnits(usdcBal, 6)}`);
    }
    assertTrue(usdcBal >= wantWrap, "雇主 USDCMock 余额 ≥ 20000");

    // approve + wrap（ERC20 明文步骤）
    // 注意：cUSDCMock 余额是「雇主地址级」的，可能已有历史测试留下的余额，所以先记基线再断言增量
    const empBase = await decryptTokenBal(employer, employer.address, "employer(基线)");
    cUsdcBase = empBase;
    await sendRaw(employer, USDCMOCK, USDCMOCK_ABI, "approve", [CUSDCMOCK, wantWrap]);
    await sendRaw(employer, CUSDCMOCK, TOKEN_ABI, "wrap", [employer.address, wantWrap]);
    const empUsdcAfterWrap = await decryptTokenBal(employer, employer.address, "employer");
    assertEq(empUsdcAfterWrap, cUsdcBase + wantWrap, `wrap 后雇主 cUSDCMock 余额 (${usdc(empUsdcAfterWrap)} = 基线 ${usdc(cUsdcBase)} + 20000)`);

    // operator 授权：payroll 合约可以 confidentialTransferFrom(employer → payroll)
    const isOp = await readToken(employer, "isOperator", [employer.address, CONTRACT]);
    console.log(`  cUSDCMock.isOperator(employer, payroll) = ${isOp}`);
    if (!isOp) {
      const until = (1n << 48n) - 1n; // uint48 max
      await sendRaw(employer, CUSDCMOCK, TOKEN_ABI, "setOperator", [CONTRACT, until]);
      assertTrue(await readToken(employer, "isOperator", [employer.address, CONTRACT]), "setOperator 生效");
    }
  }

  // ---------- 1. fund：真实 cUSDCMock 从雇主转入 payroll ----------
  console.log("\n[步骤 1] employer 加密 10000 cUSDC → fund()（ERC-7984 confidentialTransferFrom）");
  {
    const amount = 10_000n * ONE;
    const { enc, proof } = await encryptUint64(employer, amount);
    await send(employer, "fund", [enc, proof]);

    const pool = await decryptU64(employer, await read(employer, "pool"), "pool");
    assertEq(pool, amount, `池子余额 (${usdc(pool)})`);

    // 链上真余额：合约托管 10000、雇主剩 10000（都从 cUSDCMock.confidentialBalanceOf 解密）
    const contractBal = await decryptTokenBal(employer, CONTRACT, "contract");
    assertEq(contractBal, amount, `payroll 合约 cUSDCMock 托管余额 (${usdc(contractBal)})`);
    const tokenBalView = await decryptU64(employer, await read(employer, "tokenBalance"), "tokenBalance()");
    assertEq(tokenBalView, amount, `tokenBalance() 视图 (${usdc(tokenBalView)})`);
    const empBal = await decryptTokenBal(employer, employer.address, "employer");
    assertEq(empBal, cUsdcBase + 10_000n * ONE, `雇主剩余 cUSDCMock 余额 (${usdc(empBal)} = 基线 + 10000)`);
  }

  // ---------- 2. 加密设薪 ----------
  console.log("\n[步骤 2] employer 加密 3000 cUSDC → setEmployeeSalary(employee)");
  let salaryHandle;
  {
    const salary = 3000n * ONE;
    const { enc, proof } = await encryptUint64(employer, salary);
    await send(employer, "setEmployeeSalary", [employee.address, enc, proof]);

    salaryHandle = await read(employee, "salaryOf", [employee.address]);
    assertEq(await decryptU64(employee, salaryHandle, "自己的 salary"), salary, "employee 解出自己的月薪");
    assertEq(await decryptU64(employer, salaryHandle, "salary (employer)"), salary, "employer 解出月薪");

    try {
      await auditor.sdk.decryption.decryptValues([{ encryptedValue: salaryHandle, contractAddress: CONTRACT }]);
      console.log("  ⚠️ auditor 在未授权情况下居然解密成功（异常）");
      throw new Error("auditor 未授权解密应该被拒绝");
    } catch (e) {
      if (String(e?.message ?? e).includes("应该被拒绝")) throw e;
      console.log("  ✅ auditor 未授权解密被拒绝（预期）:", String(e?.message ?? e).slice(0, 140));
      passed++;
    }
  }

  // ---------- 3. 发薪（只预留，不出金） ----------
  console.log("\n[步骤 3] employer paySalary(employee) → 从池子预留到 claimable");
  let claimableHandle;
  {
    const salary = 3000n * ONE;
    await send(employer, "paySalary", [employee.address]);

    const pool = await decryptU64(employer, await read(employer, "pool"), "pool");
    assertEq(pool, 7000n * ONE, `发薪后池子 (${usdc(pool)})`);
    assertTrue(toBool(await decryptHandle(employer, await read(employer, "lastPaySuccessOf", [employee.address]), "lastPaySuccess")), "lastPaySuccess = true");

    claimableHandle = await read(employee, "claimableOf", [employee.address]);
    assertEq(await decryptU64(employee, claimableHandle, "claimable"), salary, "employee 待领余额 claimable");

    // 还未 claim：合约仍托管 10000，员工 cUSDCMock 余额仍等于基线（paySalary 只是预留，不出金）
    const contractBal = await decryptTokenBal(employer, CONTRACT, "contract");
    assertEq(contractBal, 10_000n * ONE, `paySalary 后合约托管仍为 ${usdc(contractBal)}（预留未出金）`);
    const empBalNow = await decryptTokenBal(employee, employee.address, "employee");
    assertEq(empBalNow, employeeCusdcBase, `claim 前员工 cUSDCMock 余额仍为基线 ${usdc(employeeCusdcBase)}（未出金）`);
  }

  // ---------- 4. 选择性披露（快照） ----------
  console.log("\n[步骤 4] employer setAuditor(auditor) → employee discloseTo(auditor) → disclosePoolToAuditor");
  {
    await send(employer, "setAuditor", [auditor.address]);
    assertEq(await read(employer, "auditor"), auditor.address, "合约 auditor()");

    await send(employee, "discloseTo", [auditor.address]);
    assertEq(await decryptU64(auditor, salaryHandle, "salary(披露后)"), 3000n * ONE, "auditor 解密月薪快照");
    assertEq(await decryptU64(auditor, claimableHandle, "claimable(披露后)"), 3000n * ONE, "auditor 解密待领快照");

    await send(employer, "disclosePoolToAuditor");
    assertEq(await decryptU64(auditor, await read(employer, "pool"), "pool(披露后)"), 7000n * ONE, "auditor 解密池子快照");
  }

  // ---------- 5. 员工领取：真实 ERC-7984 出金 ----------
  console.log("\n[步骤 5] employee claim() → ERC-7984 confidentialTransfer(payroll → employee)");
  {
    await send(employee, "claim");

    const withdrawn = await decryptU64(employee, await read(employee, "withdrawnOf", [employee.address]), "withdrawn");
    assertEq(withdrawn, 3000n * ONE, `employee 已领累计 (${usdc(withdrawn)})`);
    assertEq(await read(employee, "claimableOf", [employee.address]), ZERO_HANDLE, "领取后 claimable 句柄归零");

    const empBal = await decryptTokenBal(employee, employee.address, "employee");
    assertEq(empBal, employeeCusdcBase + 3000n * ONE, `employee cUSDCMock 余额 (${usdc(empBal)} = 基线 + 3000)`);
    const contractBal = await decryptTokenBal(employer, CONTRACT, "contract");
    assertEq(contractBal, 7000n * ONE, `payroll 合约 cUSDCMock 托管余额 (${usdc(contractBal)})`);
    // claim 不动 _pool（发薪时已扣）：池子仍是 7000
    assertEq(await decryptU64(employer, await read(employer, "pool"), "pool"), 7000n * ONE, "claim 后池子仍为 7000（不重复扣）");
  }

  // ---------- 6. 二次 claim 必须被 NothingToClaim 拒绝 ----------
  console.log("\n[步骤 6] employee 再次 claim() → 预期 NothingToClaim");
  {
    let reverted = false;
    let errText = "";
    try {
      await employee.publicClient.simulateContract({
        address: CONTRACT,
        abi: PAYROLL_ABI,
        functionName: "claim",
        account: employee.account,
      });
    } catch (e) {
      reverted = true;
      errText = JSON.stringify({
        name: e?.name,
        short: e?.shortMessage,
        errorName: e?.cause?.data?.errorName ?? e?.data?.errorName ?? e?.cause?.errorName,
        reason: e?.cause?.reason ?? e?.reason,
        msg: String(e?.message ?? e).slice(0, 400),
      });
    }
    assertTrue(reverted, "二次 claim 被拒绝（未发出交易）");
    assertTrue(errText.includes("NothingToClaim"), `拒绝原因是 NothingToClaim（实际: ${errText.slice(0, 400)}）`);
    // 余额没有被重复打款
    assertEq(await decryptTokenBal(employee, employee.address, "employee"), employeeCusdcBase + 3000n * ONE, "employee 余额仍为 基线+3000（没有多领一倍）");
  }

  // ---------- 7. 批量发薪：新增 bob(2000) + paySalaryBatch([employee, bob]) ----------
  console.log("\n[步骤 7] 新增 bob(2000) → paySalaryBatch([employee, bob]) → 两人各自 claim");
  {
    const bob = makeActor("bob", generatePrivateKey());
    console.log("  bob (新测试员工):", bob.address);

    // bob 是全新随机地址：先从雇主转 0.005 tBNB 给他付 gas（领薪 claim 是 bob 自己发起的交易）
    const gasTx = await employer.walletClient.sendTransaction({ to: bob.address, value: 5_000_000_000_000_000n });
    await employer.publicClient.waitForTransactionReceipt({ hash: gasTx });
    console.log(`  [employer] 给 bob 转 0.005 tBNB 付 gas → tx ${gasTx}`);

    {
      const { enc, proof } = await encryptUint64(employer, 2000n * ONE);
      await send(employer, "setEmployeeSalary", [bob.address, enc, proof]);
    }
    assertEq(await read(employer, "employeesCount"), 2n, "employeesCount = 2");

    await send(employer, "paySalaryBatch", [[employee.address, bob.address]]);

    const pool = await decryptU64(employer, await read(employer, "pool"), "pool");
    assertEq(pool, 2000n * ONE, `批量发薪后池子 (${usdc(pool)})`);
    const empClaimable = await decryptU64(employee, await read(employee, "claimableOf", [employee.address]), "employee claimable");
    assertEq(empClaimable, 3000n * ONE, `employee 新一轮待领 (${usdc(empClaimable)})`);
    const bobClaimable = await decryptU64(bob, await read(bob, "claimableOf", [bob.address]), "bob claimable");
    assertEq(bobClaimable, 2000n * ONE, `bob 待领 (${usdc(bobClaimable)})`);
    assertEq(await decryptTokenBal(employer, CONTRACT, "contract"), 7000n * ONE, "批量发薪后合约托管仍 7000（未出金）");

    await send(bob, "claim");
    const bobBal = await decryptTokenBal(bob, bob.address, "bob");
    assertEq(bobBal, 2000n * ONE, `bob cUSDCMock 余额 (${usdc(bobBal)})`);

    await send(employee, "claim");
    const empBal = await decryptTokenBal(employee, employee.address, "employee");
    assertEq(empBal, employeeCusdcBase + 6000n * ONE, `employee cUSDCMock 累计余额 (${usdc(empBal)} = 基线 + 6000)`);

    // 最终对账：合约托管 = 池子 = 2000；托管+已发 = 2000 + 6000 + 2000 = 10000 = 初始 fund
    const contractBal = await decryptTokenBal(employer, CONTRACT, "contract");
    assertEq(contractBal, 2000n * ONE, `最终合约托管 (${usdc(contractBal)}) = 最终池子 2000`);
  }

  console.log(`\n🎉 端到端验证全部通过（${passed} 条断言）：BSC 测试网上 cUSDCMock（ERC-7984）真实托管、密文比较发薪、批量发薪、选择性披露、真实出金全部跑通`);
  for (const a of [employer, employee, auditor]) {
    try { a.sdk.terminate(); } catch {}
  }
  process.exit(0);
}

main().catch((e) => {
  console.error("\n❌ 失败:", e?.shortMessage ?? e?.message ?? e);
  if (e?.cause) {
    const c = e.cause;
    console.error("  cause:", c?.reason ?? c?.data?.errorName ?? c?.errorName ?? String(c?.message ?? c).slice(0, 400));
  }
  process.exit(1);
});
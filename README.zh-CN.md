# 🔐 ConfidentialPayroll — 机密薪资单（Zama FHEVM · BNB Chain）

> **BNB Chain Privacy Hackathon · Zama 赛道（Confidential Onchain Finance）** 参赛项目
>
> **在线体验（公网 demo）：** <https://confidential-payroll.jackbean2134.workers.dev>（Cloudflare Workers，托管 `frontend/` 的静态导出）
>
> 用全同态加密（FHE）把「工资 / 资金池 / 待领余额 / 已领累计」全部加密上链，**用真实 ERC-7984 机密代币 cUSDCMock 结算**：链上只存密文句柄，只有被 ACL 授权的人才能解密明文；员工还能把当前薪资快照「选择性披露」给审计员或放贷方。

## ✨ 功能亮点（合约 v1.1）

| 功能 | 说明 |
|---|---|
| 准备 cUSDC（`USDCMock.mint → approve → cUSDCMock.wrap → cUSDCMock.setOperator`） | Zama 官方 BSC 测试网 **ERC-7984 机密 USDC** `cUSDCMock` 与底层 `USDCMock` 1:1 包装；雇主授权 payroll 合约作为 operator 后，合约才能拉取 cUSDC |
| 加密充值 `fund` | 合约调用 `cUSDCMock.confidentialTransferFrom(employer → payroll)` 真实转入 cUSDC，`_pool` 只记账「实际到账」的密文金额；池子是真实代币托管，不是计数器 |
| 加密设薪 `setEmployeeSalary` | 雇主在浏览器本地把月薪加密成 `euint64` + ZK 证明，链上只保存句柄；雇主和该员工可解密 |
| 密文发薪 `paySalary` | 合约内 `FHE.ge(_pool, salary)` + `FHE.select` 密文比较：够则 `_pool -= paid` 并累加到员工 `claimable`（预留），不够则发加密 0 并把结果记到加密布尔 `lastPaySuccess`（仅雇主可解密），避免 `FHE.sub` 下溢 |
| 批量发薪 `paySalaryBatch` | 一笔交易给多名员工发薪（每人独立 `ge + select`，`MAX_BATCH_SIZE = 10`） |
| 员工领取 `claim` | 合约用 `cUSDCMock.confidentialTransfer(employee, amount)` **真实把 cUSDC 转给员工**，`withdrawn += sent`、`claimable` 句柄归零；无待领（句柄未初始化）时以 `NothingToClaim()` 拒绝，杜绝重复领取 |
| 选择性披露 `discloseTo` | 员工把自己的 salary / claimable / withdrawn **当前句柄快照**授权给审计员、放贷方、税务等 |
| 审计员披露 `disclosePoolToAuditor` | 雇主把未分配资金池快照披露给公司指定的 `auditor` |
| 公开合规标志 `publishLastPayResult` | 可选：雇主把某员工「最近一次发薪是否成功」的 ebool 设为 `FHE.makePubliclyDecryptable`，任何人无需 ACL 即可验证（`isLastPayResultPublic` 可查状态） |
| 托管对账 `tokenBalance` | 合约真实 cUSDCMock 余额句柄（雇主可解密）；不变式：`cUSDCMock.balanceOf(payroll) == _pool + Σ claimable` |
| 合规审计员 `setAuditor` | 只改角色，不等于授权解密（最小权限） |

## 🏗 架构

```
用户钱包 (MetaMask, BSC Testnet 97)
  └─ Next.js 前端 frontend/
       ├─ @zama-fhe/sdk：encrypt（Web Worker 生成密文 + ZK 证明）
       │                 decryptValues（向 relayer 申请用户解密，EIP-712 permit）
       │                 viem 读写合约 / cUSDCMock / USDCMock
       ├─ ConfidentialPayroll.sol（继承 ZamaBscConfig，protocolId 10001）
       ├─ cUSDCMock（Zama 官方 ERC-7984 机密 USDC，0xbD87…9e78）
       └─ Zama relayer / coprocessor / KMS / ACL（BSC 测试网）
```

| 目录 | 内容 |
|---|---|
| `src/ConfidentialPayroll.sol` | 合约 v1.1（ERC-7984 真实结算 + 密文比较发薪 + 批量发薪 + 选择性披露 + 公开合规标志） |
| `src/IConfidentialToken.sol` | 最小 ERC-7984 接口（confidentialBalanceOf / confidentialTransfer / confidentialTransferFrom / isOperator / setOperator） |
| `test/ConfidentialPayroll.t.sol` | 23 个 Foundry 测试（加 `Counter.t.sol` 共 `forge test` 24 passed） |
| `test/mocks/MockConfidentialToken.sol` | 单测用的最小 ERC-7984 模拟代币（镜像 OZ ERC7984 的转账/ACL 语义） |
| `script/Deploy.s.sol` | 部署脚本（构造函数传入 cUSDCMock 地址，可用 `CUSDCMOCK_ADDRESS` 覆盖） |
| `e2e/confidential-e2e.mjs` | 链上真实加密交互端到端脚本（mint→wrap→operator→充值→设薪→发薪→披露→领取→二次领取被拒→批量发薪） |
| `frontend/` | Next.js 15 App Router + TypeScript + viem + `@zama-fhe/sdk` 前端；静态导出（`output: "export"`）通过 `frontend/wrangler.jsonc` 部署在 Cloudflare Workers |
| `DEPLOYMENTS.md` | BSC 测试网部署记录 + e2e 交易哈希表 |

## 📡 已部署（BSC 测试网 chainId 97）

| 项 | 值 |
|---|---|
| 合约 ConfidentialPayroll v1.1 | `0xFE951C7f57f16425981be6E72872215ef5c50ca9` |
| 部署 tx | `0xab4f516528e93aec60105bcfa4e327b7b8898517c1c32034161494813d2e7fd6`（区块 150110245） |
| 结算代币 cUSDCMock（ERC-7984） | `0xbD875FBC6048461f703691793049Da082CeF9e78` |
| 底层 USDCMock（ERC-20，6 位小数，公开 mint） | `0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC` |
| employer / 部署者 | `0x53e5029aB31A67FbBB9EF025b09C6288e9C1b746` |
| 演示员工 employee | `0xeddab3AfB159F7dCFC8eCAa949Aa8E5784CD5d44` |
| 演示审计员 auditor | `0x227a462F0ed0e5DcD3e546bfDc5C315d493AB67b` |

完整链上交易记录（部署 + e2e）见 [`DEPLOYMENTS.md`](./DEPLOYMENTS.md)。

## 🚀 本地运行

### 0) 前置
- WSL2 Ubuntu-24.04 + Foundry（`forge` / `cast`）
- Node.js 22+（nvm）
- 浏览器钱包 MetaMask，网络 **BNB Smart Chain Testnet（chainId 97）**，测试币 tBNB：<https://www.bnbchain.org/en/testnet-faucet>

### 1) 合约测试
```bash
cd ~/zama-payroll
forge test
# ConfidentialPayrollTest: 23 passed；CounterTest: 1 passed
```

### 2) 部署（可选，已部署过）
```bash
# .env 里配置 PRIVATE_KEY / BSC_TESTNET_RPC；可选 CUSDCMOCK_ADDRESS（默认 Zama 官方 BSC 测试网 cUSDCMock）
forge script script/Deploy.s.sol:Deploy \
  --rpc-url $BSC_TESTNET_RPC --broadcast --legacy --gas-price 1000000000
```

### 3) 链上真实加密交互 e2e（可选）
```bash
cd ~/zama-payroll
NODE_USE_ENV_PROXY=1 npm run e2e
```
> Node 原生 fetch 不读 `HTTP_PROXY`，必须加 `NODE_USE_ENV_PROXY=1` 才会走代理（本机 WSL mirrored 网络下为宿主机 `127.0.0.1:7890`）。
> 脚本按「全新合约初始状态」编写；当前线上合约已经有数据，直接重跑会在第 1 步断言失败，需要重新部署一份新合约（`CONTRACT_ADDRESS` 改到 `.env`）或调整断言。

### 4) 前端（静态导出）
```bash
cd ~/zama-payroll/frontend
npm install
npm run build                            # 静态导出到 frontend/out/
python3 -m http.server 3080 -d out       # 或 npx serve out -l 3080
```
打开 <http://localhost:3080>。（`next.config.ts` 设置了 `output: "export"`，因为所有页面都是客户端组件；不再使用 `next start`。）

### 5) 部署到 Cloudflare Workers（静态资源）
```bash
cd ~/zama-payroll/frontend
npx wrangler login                       # 只需一次
npm run build
npx wrangler deploy                      # 读取 wrangler.jsonc，把 ./out 作为 Workers 静态资源上传
# → https://confidential-payroll.jackbean2134.workers.dev
```
`wrangler.jsonc` 定义了名为 `confidential-payroll` 的 worker，`assets.directory = ./out`、`html_handling = auto-trailing-slash`（因此 `/employer` 直接命中 `employer.html`）。换到自己的 Cloudflare 账号部署时改 `name` 即可（也可绑定自定义域名）。

> 国内访问提示：`*.workers.dev` 在国内通常需要代理才能打开；如果面向国内观众，建议在 Cloudflare 绑定自定义域名。

## 🧪 演示流程（3 个钱包轮流切换）

1. **雇主**（`.env` 的 `PRIVATE_KEY` → `0x53e5…b746`）：连接钱包并切到 BSC Testnet → 第 1 步「① 准备 20000 cUSDC 并授权 payroll」（自动按需执行 USDCMock.mint → approve → cUSDCMock.wrap → cUSDCMock.setOperator）→ 可点「解密我的 cUSDC 余额」→ 第 2 步「加密并充值 10000」→ 可点「解密未分配资金池 / 解密合约实际托管余额 tokenBalance()」→ 第 3 步加密设薪 3000 →「发薪 paySalary」→ 可点「公开本次发薪标志」→ 第 4 步「设置审计员」→「把资金池披露给审计员」。
2. **员工**（`EMPLOYEE_PRIVATE_KEY` → `0xedda…5d44`）：解密查看月薪 / 待领 / 已领累计 / 钱包 cUSDC 余额 →「把当前薪资快照披露给对方」→「领取全部待领工资」（合约真实转入 cUSDC，可再点「解密钱包余额」验证）→ 再点一次 claim 会被合约以 `NothingToClaim()` 拒绝。
3. **审计员**（`AUDITOR_PRIVATE_KEY` → `0x227a…B67b`）：披露前解密员工薪资会被 relayer 以 ACL 未授权拒绝（`NotEntitled`）；披露后可解密月薪快照与资金池。

## 🔒 隐私模型

- **链上存储**：`euint64` / `ebool` 句柄（bytes32），没有明文；cUSDCMock 的余额、转账金额同样只有密文。
- **ACL（`FHE.allow`）**：
  - `salary` → 合约、雇主、员工
  - `claimable` → 合约、员工、雇主
  - `withdrawn` → 合约、员工
  - `_pool` → 合约、雇主
  - `lastPaySuccess` → 合约、雇主（`publishLastPayResult` 后才变为公开可解密）
  - `tokenBalance()`（合约 cUSDCMock 余额句柄）→ 合约、雇主
- **用户解密**：前端向 Zama relayer 发送 EIP-712 permit + 句柄，relayer 校验 ACL 通过后返回明文（链下操作，不发交易）。
- **披露是快照式**：`discloseTo` / `disclosePoolToAuditor` 只授权「当时的句柄」；之后再发薪、领取、充值产生的新句柄需要重新披露。
- **测试身份私钥**仅用于测试网演示，放在 `.env`（已 gitignore，勿提交）。

## 📄 License

MIT

## ❓ FAQ / 常见疑问

**Q：金额是怎么表示的？为什么输入 3000 显示成 3000 cUSDC？**
A：cUSDCMock / USDCMock 都是 6 位小数。链上 `euint64` 存的是最小单位（3000 cUSDC = `3000 * 10^6 = 3_000_000_000`）。前端输入框填人类可读的 cUSDC 金额（最多 6 位小数），由 `parseTokenAmount` 乘 `10^6` 后加密；解密后用 `formatTokenAmount` 还原显示。

**Q：为什么充值前要先点「准备 20000 cUSDC 并授权 payroll」？**
A：`fund()` 内部调用 `cUSDCMock.confidentialTransferFrom(employer → payroll)`，需要两件事：① 雇主手里有 cUSDCMock（用测试 USDC `USDCMock.mint` → `approve` → `cUSDCMock.wrap` 得到）；② 雇主调用过 `cUSDCMock.setOperator(payroll, uint48.max)`。否则合约会以 `NotTokenOperator()` 拒绝充值。这个按钮会按当前链上状态自动跳过已完成/额度足够的步骤。

**Q：发薪后员工钱包为什么还没收到 cUSDC？**
A：`paySalary` 只是把金额从 `_pool` **预留**到员工的 `claimable`（链上 `lastPaySuccess=true`、`claimable` 增加），合约仍托管这些 cUSDC；员工自己调用 `claim()` 时合约才用 `cUSDCMock.confidentialTransfer` 把 cUSDC 真实转给员工。这样员工不领时资金仍在合约账上，且能保证「池子不足不发薪」。

**Q：员工 claim 之后「已领累计」怎么是 6000，明明月薪只有 3000？**
A：`withdrawn`（已领累计）是**历次 `claim()` 的累加值**，不是单次领取额。「待领 `claimable`」才是本次可领金额，`claim()` 之后归零。前端会先解密「本次待领」并明确显示「本次领取 = X；已领累计 = Y（历次累加）」。

**Q：重复调用 claim 会怎样？**
A：合约 v1.1 在 `claim()` 开头检查 `claimable` 句柄是否已初始化，未初始化（从未发薪或已经领过，句柄归零）时直接 `revert NothingToClaim()`。e2e 第 6 步已验证第二次 claim 被拒且余额没有多一分钱。

**Q：想从头干净地演示一遍？**
A：合约没有 reset 函数，重新 `forge script script/Deploy.s.sol:Deploy --broadcast --legacy --gas-price 1000000000` 部署一份新合约，并在 `frontend/.env.local` 写 `NEXT_PUBLIC_CONTRACT_ADDRESS=<新地址>` 后重新 build + 重启前端即可。
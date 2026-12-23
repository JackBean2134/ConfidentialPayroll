# 🔐 ConfidentialPayroll — 机密薪资单 + AI Agent 层（Zama FHEVM · BNB Chain）

> **BNB Chain Privacy Hackathon · Zama 赛道（Confidential Onchain Finance）** 参赛项目
>
> **在线体验（公网 demo）：** <https://confidential-payroll.jackbean2134.workers.dev>（Cloudflare Workers，托管 `frontend/` 的静态导出）
>
> **3 分钟演示视频：** <https://youtu.be/FUwoWsgkK90> · **X 线程：** <https://x.com/JackLyst40970/status/2135685457388384574>
>
> **HackQuest 提交：** BNB Privacy Hackathon — Zama 赛道（Confidential Onchain Finance），已于 2026-12-23 提交。
> **评审 3 分钟验收路径：** [`JUDGES.md`](./JUDGES.md)（点击链接、命令与链上证据清单）
>
> 用全同态加密（FHE）把「工资 / 资金池 / 待领余额 / 已领累计」全部加密上链，**用真实 ERC-7984 机密代币 cUSDCMock 结算**：链上只存密文句柄，只有被 ACL 授权的人才能解密明文；员工还能把当前薪资快照「选择性披露」给审计员或放贷方。
>
> **v1.2（当前线上版本）新增 AI Agent 层：** 链上策略网关 `PayrollAgent` + 自然语言 Agent（`agent/`）与页面内 Agent 面板 —— **自动读取公开合规标志、用自然语言触发批量发薪、生成自然语言审计报告（哈希锚定上链）、员工用自然语言查询自己的密文薪资**。

## ✨ 功能亮点（合约 v1.2 + PayrollAgent）

| 功能 | 说明 |
|---|---|
| 准备 cUSDC（`USDCMock.mint → approve → cUSDCMock.wrap → cUSDCMock.setOperator`） | Zama 官方 BSC 测试网 **ERC-7984 机密 USDC** `cUSDCMock` 与底层 `USDCMock` 1:1 包装；雇主授权 payroll 合约作为 operator 后，合约才能拉取 cUSDC |
| 加密充值 `fund` | 合约调用 `cUSDCMock.confidentialTransferFrom(employer → payroll)` 真实转入 cUSDC，`_pool` 只记账「实际到账」的密文金额；池子是真实代币托管，不是计数器 |
| 加密设薪 `setEmployeeSalary` | 雇主在浏览器本地把**每期薪资**（一次发薪支付的金额，周薪 / 双周 / 月薪均可，见下文「发薪周期」）加密成 `euint64` + ZK 证明，链上只保存句柄；雇主和该员工可解密 |
| 密文发薪 `paySalary` | 合约内 `FHE.ge(_pool, salary)` + `FHE.select` 密文比较：够则 `_pool -= paid` 并累加到员工 `claimable`（预留），不够则发加密 0 并把结果记到加密布尔 `lastPaySuccess`（仅雇主可解密），避免 `FHE.sub` 下溢 |
| 批量发薪 `paySalaryBatch` | 一笔交易给多名员工发薪（每人独立 `ge + select`，`MAX_BATCH_SIZE = 10`） |
| 员工领取 `claim` | 合约用 `cUSDCMock.confidentialTransfer(employee, amount)` **真实把 cUSDC 转给员工**，`withdrawn += sent`、`claimable` 句柄归零；无待领（句柄未初始化）时以 `NothingToClaim()` 拒绝，杜绝重复领取 |
| 选择性披露 `discloseTo` | 员工把自己的 salary / claimable / withdrawn **当前句柄快照**授权给审计员、放贷方、税务等 |
| 审计员披露 `disclosePoolToAuditor` | 雇主把未分配资金池快照披露给公司指定的 `auditor` |
| 公开合规标志 `publishLastPayResult` | 可选：雇主把某员工「最近一次发薪是否成功」的 ebool 设为 `FHE.makePubliclyDecryptable`，任何人无需 ACL 即可验证（`isLastPayResultPublic` 可查状态） |
| 托管对账 `tokenBalance` | 合约真实 cUSDCMock 余额句柄（雇主可解密）；不变式：`cUSDCMock.balanceOf(payroll) == _pool + Σ claimable` |
| 合规审计员 `setAuditor` | 只改角色，不等于授权解密（最小权限） |
| **`setAgent(agent, bool)` / `isAgent`**（v1.2） | 雇主把 `PayrollAgent` 注册为薪资 Agent，允许它调用 `paySalaryBatch`；随时可撤销 |
| **`employees()` / `employeeAt(i)` / `employeesCount`**（v1.2） | 可枚举的员工名册，Agent 无需链下索引即可知道该扫描 / 发薪给谁 |
| **`PayrollAgent.executePayroll(employees, memo)`** | 策略门控的批量发薪网关：校验 `paused` / `maxBatch` / `cooldown` / `useAllowlist` 后调用 `ConfidentialPayroll.paySalaryBatch`，并记录不可篡改的 `Settlement {executor, timestamp, employeeCount, memoHash, memo}` |
| **`PayrollAgent.recordAuditReport(hash, uri)`** | 把自然语言审计报告的 `keccak256(markdown)` 锚定上链（`Report {publisher, timestamp, reportHash, uri}`）；重复哈希以 `AlreadyRecorded` 拒绝 |
| **`PayrollAgent.complianceFlags(address[])` / `canRun(batchSize)`** | Agent 读取用视图：哪些员工公开了可解密的发薪结果标志；N 人批量是否满足策略（不满足时返回 revert selector） |

## 🤖 AI Agent 层（v1.2）

赛题要求 **AI Agents + On-Chain Settlement**。本项目把它做成一条可审计的小流水线：*自然语言 → 确定性计划 → 策略门控的链上结算 → 不可篡改的链上记录*。

| Agent 能力 | 位置 | 链上实际发生了什么 |
|---|---|---|
| ① 自动读取公开合规标志 | `agent/src/chain.mjs#compliance` → `PayrollAgent.complianceFlags` | 读取 `isLastPayResultPublic(e)`（只读雇主明确公开过的标志）；对已公开的句柄通过 Zama relayer 做 public decrypt 拿到布尔值（`FHE.makePubliclyDecryptable`，无需许可） |
| ② 自然语言触发批量发薪 | `agent/src/{intents,planner}.mjs` → `chain.mjs#runPayroll` | `PayrollAgent.executePayroll(employees, "NL: …")` → 策略校验 → `ConfidentialPayroll.paySalaryBatch`（FHE `ge + select` 预留）→ `SettlementExecuted` |
| ③ 生成自然语言审计报告 | `agent/src/audit.mjs#buildAuditReport` → `chain.mjs#anchorReport` | 依据结算记录、报告锚点、合规扫描、资金对账生成中/英文 Markdown；`--anchor` 调 `PayrollAgent.recordAuditReport(keccak256(markdown), uri)`，任何人都能验证链下文件 |
| ④ 员工自然语言查询密文薪资 | `agent/run-agent.mjs --as employee` / 员工门户 Agent 面板 | 用**员工自己的钱包密钥**向 Zama relayer 申请解密（EIP-712 permit）`salary / claimable / withdrawn`；Agent 运行时只负责整理回答 |
| ⑤ 模块 + 测试 | `agent/`（37 条 `node --test`）、`test/PayrollAgent.t.sol`（16 条 Foundry 测试）、`e2e/agent-e2e.mjs`（70 条链上断言） | — |
| ⑥ 链上自动结算 | BSC 测试网 | `agent-e2e.mjs` 中 5 笔自动结算 + CLI 2 笔（`settlementCount = 7`），哈希见 [压测指标](#-压测指标) / [`DEPLOYMENTS.zh-CN.md`](./DEPLOYMENTS.zh-CN.md) |
| ⑦ Live Demo | `/employer`、`/employee` 的 **AI 薪资 Agent 面板**（`components/AgentPanel.tsx`） | 点示例 chip 或直接输入一句话：面板展示意图、置信度、工具步骤、合规表、结算交易列表、报告预览 +「锚定上链」 |
| ⑧ 架构图 & 压测 | 本 README | 下面的架构图 + [压测指标](#-压测指标)（Agent 响应延迟、Gas 消耗） |

### Agent 架构图

```mermaid
flowchart LR
  U["雇主 / 员工<br/>自然语言（中 / 英）"] --> FE["Agent 面板（Next.js）<br/>lib/agent.ts · agentRuntime.ts"]
  U --> CLI["agent/run-agent.mjs CLI"]
  FE --> RT["lib/agentRuntime.ts<br/>（浏览器：用户钱包 + @zama-fhe/sdk）"]
  CLI --> I["agent/src/intents.mjs<br/>规则式 NLU（中 / 英）"]
  I --> P["agent/src/planner.mjs<br/>意图 → 工具计划"]
  P --> C["agent/src/chain.mjs<br/>viem + @zama-fhe/sdk（Node relayer）"]
  RT --> A
  C -->|"complianceFlags · canRun · settlement · report"| A["PayrollAgent.sol<br/>策略网关 + 结算/报告登记"]
  C -->|"executePayroll(employees, 'NL: …')"| A
  C -->|"recordAuditReport(keccak256(md), uri)"| A
  A -->|"onlyExecutor + paused / maxBatch / cooldown / allowlist"| A
  A -->|"paySalaryBatch(employees)"| CP["ConfidentialPayroll.sol v1.2<br/>ERC-7984 cUSDCMock"]
  CP -->|"FHE.ge + FHE.select（euint64）"| CP
  C -->|"decryptValues / decryptPublicValues（EIP-712 permit）"| R["Zama relayer · KMS · ACL"]
  CP --> R
  C --> AU["agent/src/audit.mjs<br/>自然语言审计报告（中 / 英）"]
  AU --> C
```

### 信任边界 —— AI 密钥能做什么、不能做什么

- `executor`（`AGENT_PRIVATE_KEY`，`0x53F0…A8C6`）是**只有两个权限的热钱包**：`executePayroll` 与 `recordAuditReport`。它不能设薪、不能改策略、不能领取、也不能解密任何密文（不在任何 FHE ACL 里）。
- **owner**（雇主 `0x53e5…b746`）可随时暂停（`setPolicy(maxBatch, cooldown, paused=true)`）、轮换密钥（`setExecutor`）、限制可发薪名单（`setAllowlist` / `setUseAllowlist`），或在薪资合约上撤销 Agent（`setAgent(agent, false)`）。
- 合约硬上限：`HARD_MAX_BATCH = 10`、`MAX_COOLDOWN = 7 days`。当前线上策略：`maxBatch = 3`、`cooldown = 15 s`、`paused = false`、`useAllowlist = false`。
- 每次自动发薪记录为 `Settlement {executor, timestamp, employeeCount, memoHash, memo}`，其中 `memo` 就是原始自然语言指令（`"NL: …"`，截断到 140 字符）。
- 每份锚定报告记录为 `Report {publisher, timestamp, reportHash, uri}`；同一哈希不能锚定两次（`AlreadyRecorded`），且 `reportHash == keccak256(文件字节)`（报告 #1、#2 已核对一致）。
- 运行 Demo **不需要 LLM API Key**：意图解析是确定性的中英文规则引擎（`agent/src/intents.mjs`），结果可复现、离线可用。

### 命令行体验 Agent

```bash
cd ~/zama-payroll
export PATH="$HOME/.nvm/versions/node/v22.24.0/bin:$PATH"
npm run test:agent                  # 37 条 node --test

node agent/run-agent.mjs --summary
node agent/run-agent.mjs "查看公开合规标志"
node agent/run-agent.mjs "我的每期薪资是多少" --as employee
node agent/run-agent.mjs "我待领多少" --as employee
node agent/run-agent.mjs "pay the December salary for 0xB50E0D0f894dB6B20c535E745D49B3e377966930"   # → executePayroll
node agent/run-agent.mjs "生成审计报告" --anchor        # → recordAuditReport(keccak256(markdown))

NODE_USE_ENV_PROXY=1 npm run e2e:agent   # 链上 Agent e2e：70 条断言、5 笔自动结算、7 个策略负向用例
npm run bench:agent                      # 本地压测（加 `-- --onchain` 测 RPC + relayer 耗时）
```

- `--anchor` 会把报告原文存到 `agent/bench/audit-report-anchored-<reportId>.md`，其 `keccak256` 等于链上 `PayrollAgent.report(reportId).reportHash`。
- 本机 WSL 下 Node 原生 fetch 需 `NODE_USE_ENV_PROXY=1` 才走宿主机代理（relayer + RPC）。

### 在线上页面里体验 Agent

连接钱包并切到 BSC Testnet，打开 `/employer`（或 `/employee`），**AI 薪资 Agent** 卡片在手动面板上方：

- 雇主示例 chip：`为所有员工发工资` / `查看公开合规标志` / `生成审计报告`（英文：`Run payroll for all employees` / `Check compliance flags` / `Generate audit report`）；也可以直接输入带地址的一句话，例如 `pay 0xB50E0D0f894dB6B20c535E745D49B3e377966930`，整句指令会作为结算 `memo`（`NL: …`）上链。
- 员工示例 chip：`我的每期薪资是多少` / `我待领多少钱` / `我的工资条`（英文：`What is my salary per period?` / `How much can I claim?` / `Show my payslip`）。
- 对话流会显示：识别到的意图 + 置信度 + 语言、可折叠的**工具步骤**、合规表（是否已公开 / 最近发薪结果）、带 BscScan 链接的结算交易、报告预览与**锚定上链**按钮。
- 超过 `maxBatch` 的批量会自动分批；每批之间读取 `nextAvailableAt()` 等待冷却，并在发送前校验每个地址都是已登记员工。
- 员工门户的查询用**当前连接的钱包**向 relayer 申请解密（EIP-712 permit），Agent 只看得到调用者有权看的内容。

## 💱 发薪周期 Pay cadence（salary = 每期薪资，不一定是月薪）

`ConfidentialPayroll` 给每位员工只存一个加密的 `euint64`（`_salary[employee]`），它的含义是 **一次发薪（一个发薪周期）支付的金额，即「每期薪资」**。合约本身**没有任何日历逻辑**，也没有「本期是否已发过」的锁：每次 `paySalary` / `paySalaryBatch` 只做 `FHE.ge(_pool, salary)` + `FHE.select`，资金池足够就把 `salary` 从 `_pool` 预留进员工的 `claimable`。**发薪周期由链下触发方（雇主或 AI Agent）决定**：

| 周期 | 怎么做 |
|---|---|
| **月薪** | 把 `salary` 设为月薪金额，每月触发一次（雇主点「发薪 paySalary」/ Agent「为所有员工发工资」，或用 cron 每月调用 Agent CLI）。3 分钟演示视频采用的就是这个口径（每期 3,000 cUSDC）。 |
| **周薪** | 把 `salary` 设为周薪金额，每周触发一次（例如 cron 每周一调 `executePayroll`）。合约无需任何改动。 |
| **双周薪 / 半月薪** | 同理：设好每期金额，每月触发两次。 |
| **混合 cadence**（同一合约里月薪正式员工 + 周薪外包） | 按周期分批调用：每月 1 日 `paySalaryBatch(monthlyList)`，每周一 `paySalaryBatch(weeklyList)`（Agent 的 `executePayroll(employees, memo)` 同样支持分批）。 |

**Agent 策略是唯一与时间相关的护栏。** `PayrollAgent` 有一个**全局** `cooldown`（任意两次 Agent 自动结算之间的最小间隔；`MAX_COOLDOWN = 7 days`，线上当前 15 秒），以及 `maxBatch` 和可选的 allowlist。它是安全节流阀，不是发薪日程：
- cooldown 上限只有 7 天，而月薪的触发间隔约 30 天，所以即使把 cooldown 调到上限也不会挡住下一次月薪；线上维持 15 秒是为了给周薪 / 手动多批留出余地。
- 同一合约存在多个 cadence 时，cooldown 要设小（如 15 秒 ~ 1 小时），避免月薪批次的时间锁挡住周薪批次；真正的日期由链下 cron 调度。
- cooldown 是**全局**的（`lastRunAt`），不是每员工一份；`lastPaidAt[employee]` 只在 `executePayroll` 里记录备查，**未参与校验**。

**当前链上刻意没有强制的东西（如实说明）：**
- `ConfidentialPayroll` 里没有 per-employee 的 `payPeriod` /「本期已发」校验：雇主可以在同一周期内重复触发（Agent 路径受全局 cooldown 约束）。周期是运营约定，不是合约不变量。
- `publishLastPayResult(employee)` 只反映**最近一次**发薪结果。
- 审计报告里该字段只叫 `salary` / 每期薪资 —— 恒为每期口径。

> Roadmap（未部署）：给合约加 `setPayPeriod(employee, seconds)` + `lastPaidAt` / `payPeriod` 校验即可把周期变成链上可强制执行；本次黑客松提交为了零风险保持 v1.2 合约不动，前端 / Agent / 文档统一改称 **「每期薪资 / Salary per period」**。

## 🏗 架构

```
雇主 / 员工（自然语言）
  ├─ agent/run-agent.mjs（Node 22 CLI）                     ─┐
  └─ Next.js Agent 面板（frontend/src/components/AgentPanel.tsx）
         │                                                   │
         ▼                                                   ▼
   intents.mjs → planner.mjs → chain.mjs  ◄────────►  PayrollAgent.sol（策略网关 + 结算/报告登记）
         │                                                   │ onlyExecutor + paused / maxBatch / cooldown / allowlist
         │                                                   ▼
         │                                         ConfidentialPayroll.sol v1.2（FHE 薪资，protocolId 10001）
         │                                                   │
         │                                                   ├─ cUSDCMock（ERC-7984 机密 USDC，0xbD87…9e78）
         │                                                   └─ Zama relayer / coprocessor / KMS / ACL（BSC 测试网）
         └─ audit.mjs（自然语言审计报告）→ recordAuditReport(keccak256(md), uri)
```

```
用户钱包 (MetaMask, BSC Testnet 97)
  └─ Next.js 前端 frontend/
       ├─ @zama-fhe/sdk：encrypt（Web Worker 生成密文 + ZK 证明）
       │                 decryptValues（向 relayer 申请用户解密，EIP-712 permit）
       │                 viem 读写合约 / PayrollAgent / cUSDCMock / USDCMock
       ├─ ConfidentialPayroll.sol（继承 ZamaBscConfig，protocolId 10001）
       ├─ PayrollAgent.sol（策略网关 + 结算/审计报告登记）
       ├─ cUSDCMock（Zama 官方 ERC-7984 机密 USDC，0xbD87…9e78）
       └─ Zama relayer / coprocessor / KMS / ACL（BSC 测试网）
```

| 目录 | 内容 |
|---|---|
| `src/ConfidentialPayroll.sol` | 合约 **v1.2**（ERC-7984 真实结算 + 密文比较发薪 + 批量发薪 + 选择性披露 + 公开合规标志 + Agent 名册 `setAgent` / `isAgent` + 可枚举 `employees()`） |
| `src/PayrollAgent.sol` | Agent 策略网关：`executePayroll`、`recordAuditReport`、`complianceFlags`、`canRun`、`nextAvailableAt`、`settlement(id)` / `report(id)`；仅 owner 可 `setExecutor` / `setPolicy` / `setAllowlist` / `setUseAllowlist` |
| `src/IConfidentialToken.sol` | 最小 ERC-7984 接口（confidentialBalanceOf / confidentialTransfer / confidentialTransferFrom / isOperator / setOperator） |
| `agent/` | Node 22 自然语言 Agent：`src/intents.mjs`（中英文规则 NLU）、`src/planner.mjs`、`src/chain.mjs`（viem + `@zama-fhe/sdk`）、`src/audit.mjs`、`src/format.mjs`、CLI `run-agent.mjs`、`test/*.test.mjs`（37 条）、`bench/bench.mjs` |
| `test/ConfidentialPayroll.t.sol` | 31 个 Foundry 测试（ERC-7984 模拟结算、FHE 比较/选择、领取防重、披露、合规标志、Agent 角色） |
| `test/PayrollAgent.t.sol` | 16 个 Foundry 测试（策略上限、冷却、白名单、所有权、结算/报告记录）——`forge test` 合计 **48 passed** |
| `test/mocks/MockConfidentialToken.sol` | 单测用的最小 ERC-7984 模拟代币（镜像 OZ ERC7984 的转账/ACL 语义） |
| `script/Deploy.s.sol` | 部署脚本：部署 `ConfidentialPayroll(cUSDCMock)` + `PayrollAgent(payroll, executor, maxBatch, cooldown)` 并调用 `payroll.setAgent(agent, true)` |
| `e2e/confidential-e2e.mjs` | 链上真实加密交互端到端脚本（mint→wrap→operator→充值→设薪→发薪→披露→领取→二次领取被拒→批量发薪） |
| `e2e/agent-e2e.mjs` | 链上 Agent e2e（70 条断言）：合规标志 + public decrypt、7 个负向策略用例、5 笔自动结算、资金池不足路径、充值后重试、领取、`recordAuditReport` |
| `frontend/` | Next.js 15 App Router + TypeScript + viem + `@zama-fhe/sdk` 前端；静态导出（`output: "export"`）通过 `frontend/wrangler.jsonc` 部署在 Cloudflare Workers；`lib/agent.ts`、`lib/agentRuntime.ts`、`components/AgentPanel.tsx` 提供页面内 Agent |
| `DEPLOYMENTS.zh-CN.md` | BSC 测试网部署记录 + e2e 交易哈希表（中文）/ [`DEPLOYMENTS.md`](./DEPLOYMENTS.md)（EN） |

## 📡 已部署（BSC 测试网 chainId 97）

| 项 | 值 |
|---|---|
| **ConfidentialPayroll v1.2**（当前有效） | `0xe0387af326B30204e280f8EAc35337E0878E491d` |
| 部署 tx（ConfidentialPayroll） | `0x73578cceecc7bfc608f7bebf09d5356e76b7d34c7ab3c4045398c99232c86554`（区块 150116510） |
| **PayrollAgent**（当前有效） | `0x5345e8082E50081D023661212fA24f2142e71cAd` |
| 部署 tx（PayrollAgent） | `0x86a3b6f7c9da505e230384a2ccbf2710dc317a99244fb7e8083d09e10632f20a`（区块 150116510） |
| `payroll.setAgent(agent, true)` tx | `0x23faa4cb1814fd8cf97b3459e5b6c18b3117c9fe749b226836d046c037660436`（区块 150116510） |
| Agent executor（热钱包） | `0x53F036C270BeaD1A95A0abdFE352963Af6E1A8C6` |
| Agent 策略 | `paused=false`、`maxBatch=3`、`cooldown=15 s`、`useAllowlist=false` |
| 结算代币 cUSDCMock（ERC-7984） | `0xbD875FBC6048461f703691793049Da082CeF9e78` |
| 底层 USDCMock（ERC-20，6 位小数，公开 mint） | `0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC` |
| employer / 部署者 / Agent owner | `0x53e5029aB31A67FbBB9EF025b09C6288e9C1b746` |
| 演示员工 employee | `0xeddab3AfB159F7dCFC8eCAa949Aa8E5784CD5d44` |
| 演示审计员 auditor | `0x227a462F0ed0e5DcD3e546bfDc5C315d493AB67b` |
| 已弃用（勿用） | v1.1 `0xFE951C7f57f16425981be6E72872215ef5c50ca9`、v1 `0xD4bFde8c0a086239760328548dD41E4bA9D5C7fB` |

完整链上交易记录（部署 + e2e + Agent 结算 + 报告锚定）见 [`DEPLOYMENTS.zh-CN.md`](./DEPLOYMENTS.zh-CN.md)。

## 📊 压测指标

测量时间 2026-12-23（Node v22.24.0，WSL2，BSC 测试网公共 RPC + Zama relayer）。原始数据：[`agent/bench/bench-result.json`](./agent/bench/bench-result.json)、[`agent/bench/agent-e2e-result.json`](./agent/bench/agent-e2e-result.json)。

**本地（无网络）—— `npm run bench:agent`**

| 阶段 | 次数 | avg | p50 | p95 | max |
|---|---:|---:|---:|---:|---:|
| 意图解析，中/英（`parseIntent`） | 2000 | 0.006 ms | 0.004 ms | 0.008 ms | 0.95 ms |
| 计划构建（`planFromMessage`） | 20 | 0.014 ms | 0.003 ms | 0.197 ms | 0.197 ms |
| 自然语言审计报告（20 员工 × 10 结算） | 500 | 0.036 ms | 0.026 ms | 0.070 ms | 0.82 ms |

**链上读取（BSC 测试网 RPC + Zama relayer）—— `npm run bench:agent -- --onchain`**

| 调用 | n | avg | p50 | p95 |
|---|---:|---:|---:|---:|
| `ConfidentialPayroll.employees()` RPC 读取 | 5 | 403 ms | 307 ms | 572 ms |
| 合规扫描（4 名员工：读标志 + public decrypt） | 3 | 6.91 s | 2.52 s | 16.32 s |
| 资金池解密（pool + `tokenBalance`） | 3 | 3.89 s | 0.95 s | 9.79 s |

> relayer 调用首轮含冷启动（所以 max ≈ 16 s）；稳态 p50 下 4 人合规扫描约 2.5 s、资金池解密约 0.95 s。

**自动结算（Agent → `PayrollAgent.executePayroll` → `paySalaryBatch`）**

| 指标 | n | avg | p50 | p95 | max |
|---|---:|---:|---:|---:|---:|
| Agent 响应延迟（提交 → 上链），ms | 5 | 2283 | 2261 | 2567 | 2567 |
| 单笔 `gasUsed`（1–2 名员工） | 5 | 664,211 | 572,810 | 889,647 | 889,647 |
| 单笔成本 @0.12 gwei（tBNB） | 5 | 0.0000797 | 0.0000687 | 0.0001068 | 0.0001068 |

5 笔 e2e 结算总成本 **0.00039852684 tBNB**。CLI 两笔：settlement #5（资金池不足路径）`0x79c62f5696b5b735face203b96b5f3deaab1a1ac2f7610248148e3c1df14638e`（gas 570,359，延迟 2221 ms）；settlement #6（成功）`0xd4d1cb00c3e2722943c52a2be1b32d851094e558649aa1dedda4ce895bff4cda`（gas 570,431，延迟 2164 ms，区块 150118806）。

| 结算 | 员工数 | 交易哈希 | 区块 | gasUsed | 延迟 |
|---:|---:|---|---:|---:|---:|
| #0 | 1（employee） | `0xf904dcd1ac5ccda3d077a6ac8ea18a13ee336307fed424c49b0f79d3ec9fac0c` | 150117595 | 572,810 | 1872 ms |
| #1 | 2（bob、carol） | `0xda3b8756164a4f903498743c7bfcd450fa6e2380ac2e078bda12aa7d13e86bc3` | 150117641 | 845,220 | 2261 ms |
| #2 | 1（dave —— 资金池不足，发 0） | `0x06f7711c573d8d9dc1b16560501355f1d828df73f7ca7570afc0fd9620b43049` | 150117706 | 511,011 | 2154 ms |
| #3 | 2（充值后 employee、bob） | `0xded8e4746fb5eccc16f7b5424330b6bdbb2e7779600fee84c6ca8591389bfbe6` | 150117759 | 889,647 | 2567 ms |
| #4 | 1（employee —— 重试） | `0x4a6c9a19a42dd8012c59461ded77d1d12bccdf4584e579044dc7b5a8cfa1e825` | 150117842 | 502,369 | 2562 ms |

审计报告锚定交易：报告 #0 `0x9e9f5a2ed3ad0ea6eb9e7e137edaac00e755873374592d785d7236910be2b3ff`；报告 #1 `0x73f0bf890811923209deabf68f91f9216c5c86c6258dcbf14c7eaf9e05032c1e`（哈希 `0x20c2bc12…fe16`）；报告 #2 `0xb736b3a68972768f23b0d2882128944d40ca29b0111ed0b30e1a8dcd9dd7989a`（哈希 `0x6c3fb7ee…39eb`）。#1、#2 的本地 markdown `keccak256` 与链上 `reportHash` 一致。

## 🚀 本地运行

### 0) 前置
- WSL2 Ubuntu-24.04 + Foundry（`forge` / `cast`）
- Node.js 22+（nvm）
- 浏览器钱包 MetaMask，网络 **BNB Smart Chain Testnet（chainId 97）**，测试币 tBNB：<https://www.bnbchain.org/en/testnet-faucet>

### 1) 合约测试
```bash
cd ~/zama-payroll
forge test
# ConfidentialPayrollTest: 31 passed；PayrollAgentTest: 16 passed；CounterTest: 1 passed
# → 48 tests passed, 0 failed
```

### 2) 部署（可选，已部署过）
```bash
# .env 配置 PRIVATE_KEY / BSC_TESTNET_RPC / AGENT_PRIVATE_KEY（executor 地址用 AGENT_EXECUTOR_ADDRESS）；可选 AGENT_MAX_BATCH、AGENT_COOLDOWN、CUSDCMOCK_ADDRESS
forge script script/Deploy.s.sol:Deploy \
  --rpc-url $BSC_TESTNET_RPC --broadcast --legacy --gas-price 1000000000
```
脚本会部署 `ConfidentialPayroll(cUSDCMock)` + `PayrollAgent(payroll, executor, maxBatch, cooldown)` 并调用 `payroll.setAgent(agent, true)`。默认：`AGENT_EXECUTOR_ADDRESS = 部署者`、`AGENT_MAX_BATCH = 5`、`AGENT_COOLDOWN = 60`（当前线上部署是部署后用 `setPolicy` 改成 `maxBatch = 3`、`cooldown = 15`）。

### 3) Agent 测试与压测（可选）
```bash
cd ~/zama-payroll
npm run test:agent                  # 37 条 node --test
npm run bench:agent                 # 本地耗时 → agent/bench/bench-result.json
NODE_USE_ENV_PROXY=1 npm run bench:agent -- --onchain   # 追加 RPC / relayer 耗时
```

### 4) 链上真实加密交互 e2e（可选）
```bash
cd ~/zama-payroll
NODE_USE_ENV_PROXY=1 npm run e2e        # 经典薪资 e2e（40 条断言）
NODE_USE_ENV_PROXY=1 npm run e2e:agent  # Agent e2e（70 条断言、5 笔自动结算）
```
> Node 原生 fetch 不读 `HTTP_PROXY`，必须加 `NODE_USE_ENV_PROXY=1` 才会走代理（本机 WSL mirrored 网络下为宿主机 `127.0.0.1:7890`）。
> 脚本按「全新合约初始状态」编写；当前线上合约已经有数据，直接重跑会在第 1 步断言失败，需要重新部署一份新合约（`.env` 改 `CONTRACT_ADDRESS` / `AGENT_ADDRESS`）或调整断言。

### 5) 前端（静态导出）
```bash
cd ~/zama-payroll/frontend
npm install
npm run build                            # 静态导出到 frontend/out/
python3 -m http.server 3080 -d out       # 或 npx serve out -l 3080
```
打开 <http://localhost:3080>。（`next.config.ts` 设置了 `output: "export"`，因为所有页面都是客户端组件；不再使用 `next start`。）
`frontend/.env.local` 可选覆盖（默认已指向 v1.2）：`NEXT_PUBLIC_CONTRACT_ADDRESS`、`NEXT_PUBLIC_AGENT_ADDRESS`、`NEXT_PUBLIC_CUSDCMOCK_ADDRESS`、`NEXT_PUBLIC_USDCMOCK_ADDRESS`、`NEXT_PUBLIC_BSC_TESTNET_RPC`，见 `frontend/.env.example`。

### 6) 部署到 Cloudflare Workers（静态资源）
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

0. **AI Agent（任意钱包，或 CLI）**：`/employer` 上的 **AI 薪资 Agent** 卡片接受自然语言 —— 「查看公开合规标志」→ 来自 `PayrollAgent.complianceFlags` 的合规表；「为所有员工发工资」或 `pay 0xB50E…6930 …` → `executePayroll` → 一条带 BscScan 链接的结算记录；「生成审计报告」→ Markdown 报告 +「锚定上链」→ `recordAuditReport`。`/employee` 的同一张卡片用员工钱包的解密许可回答「我的每期薪资是多少 / 我待领多少钱」。
1. **雇主**（`.env` 的 `PRIVATE_KEY` → `0x53e5…b746`）：连接钱包并切到 BSC Testnet → 第 1 步「① 准备 20000 cUSDC 并授权 payroll」（自动按需执行 USDCMock.mint → approve → cUSDCMock.wrap → cUSDCMock.setOperator）→ 可点「解密我的 cUSDC 余额」→ 第 2 步「加密并充值 10000」→ 可点「解密未分配资金池 / 解密合约实际托管余额 tokenBalance()」→ 第 3 步加密设薪 3000 →「发薪 paySalary」→ 可点「公开本次发薪标志」（**这就是 Agent 能读到的合规标志**）→ 第 4 步「设置审计员」→「把资金池披露给审计员」。
2. **员工**（`EMPLOYEE_PRIVATE_KEY` → `0xedda…5d44`）：解密查看每期薪资 / 待领 / 已领累计 / 钱包 cUSDC 余额 →「把当前薪资快照披露给对方」→「领取全部待领工资」（合约真实转入 cUSDC，可再点「解密钱包余额」验证）→ 再点一次 claim 会被合约以 `NothingToClaim()` 拒绝。
3. **审计员**（`AUDITOR_PRIVATE_KEY` → `0x227a…B67b`）：披露前解密员工薪资会被 relayer 以 ACL 未授权拒绝（`NotEntitled`）；披露后可解密每期薪资快照与资金池。

## 🔒 隐私模型

- **链上存储**：`euint64` / `ebool` 句柄（bytes32），没有明文；cUSDCMock 的余额、转账金额同样只有密文。
- **ACL（`FHE.allow`）**：
  - `salary` → 合约、雇主、员工
  - `claimable` → 合约、员工、雇主
  - `withdrawn` → 合约、员工
  - `_pool` → 合约、雇主
  - `lastPaySuccess` → 合约、雇主（`publishLastPayResult` 后才变为公开可解密）
  - `tokenBalance()`（合约 cUSDCMock 余额句柄）→ 合约、雇主
  - **Agent executor 不在任何 ACL 中。** AI Agent 只能读公开数据（员工名册、策略、结算记录、报告、`isLastPayResultPublic` 标志），以及雇主明确公开过的布尔发薪结果。
- **用户解密**：前端向 Zama relayer 发送 EIP-712 permit + 句柄，relayer 校验 ACL 通过后返回明文（链下操作，不发交易）。
- **披露是快照式**：`discloseTo` / `disclosePoolToAuditor` 只授权「当时的句柄」；之后再发薪、领取、充值产生的新句柄需要重新披露。
- **测试身份私钥**仅用于测试网演示，放在 `.env`（已 gitignore，勿提交）。

### 隐私矩阵 —— 哪些数据加密、谁能解密

| 数据 | 链上形式 | 是否加密 | 谁可以解密 |
|---|---|---|---|
| 每期薪资 `_salary[employee]` | `euint64` 句柄 | **是** | 合约逻辑、雇主、员工 |
| 资金池 `_pool` | `euint64` 句柄 | **是** | 合约、雇主；审计员仅在 `disclosePoolToAuditor` 后可解密 |
| 待领 `_claimable[employee]` | `euint64` 句柄 | **是** | 合约、员工、雇主；对方仅在员工调用 `discloseTo` 后可解密 |
| 已领累计 `_withdrawn[employee]` | `euint64` 句柄 | **是** | 合约、员工；对方仅在 `discloseTo` 后可解密 |
| 最近发薪结果 `_lastPaySuccess[employee]` | `ebool` 句柄 | 默认**是** | 合约、雇主；只有雇主调用 `publishLastPayResult` 后才对公众可见 |
| cUSDC 钱包/合约余额与转账金额 | ERC-7984 加密状态 | **是** | 代币持有人通过 Zama relayer 的 ACL 解密；仅 ACL 授权方可解密 |
| 员工名册 / 钱包地址 | `address[]` | 否（公开） | 任何人 |
| Agent 策略、结算记录、报告哈希/URI、executor 地址 | 明文 event / getter | 否（设计上公开） | 任何人 |
| 已披露的薪资/已领快照 | 同一密文句柄 + 扩展 ACL | 仍是密文，只是访问权限扩大 | 指定的审计员/放贷方及其他已授权方；**链上无法撤回已披露的旧快照** |
| 充值 / 授权 / 发薪 / 领取交易 | 交易元数据 | 否（公开） | 任何人（发送者、gas 支付者、时间戳、调用类型） |

### 威胁模型与已知限制（如实版）

- **外部观察者 / 链上分析者**：能看到钱包地址、员工名册、时间戳、批次大小和调用类型，但无法解密薪资、资金池、待领和已领金额。
- **AI Agent executor 热钱包**：不在任何 FHE ACL 中。即使密钥泄露，攻击者也只能在策略范围内调用 `executePayroll`（已登记员工、`maxBatch`、冷却时间、且资金池有钱）或锚定报告哈希；不能改薪资、不能领取、不能解除 Agent 暂停、不能解密。雇主可用 `setPolicy(maxBatch, cooldown, true)` 暂停 Agent 结算，并用 `setExecutor` / `setAgent(agent, false)` 撤销。
- **员工**：只能解密自己的数据，并可选择把快照披露给他人；领取金额不能超过 `claimable`，重复领取会以 `NothingToClaim()` 回滚。
- **审计员 / 放贷方**：只能解密明确披露给自己的快照；之后的发薪/领取/充值会产生新句柄，需要重新披露。旧快照无法在链上撤销授权。
- **雇主（管理员）**：负责设薪、充值、发薪、设置审计员和 Agent 策略，是需要信任的 admin。合约目前是单一雇主管理员，**没有全局暂停，也没有升级机制**（已列为主网缺口）。
- **Relayer / Zama 门限 KMS**：用户解密依赖 Zama Protocol 的解密服务；应用后端不保存任何明文薪资。本演示信任 Zama relayer 与 BSC 测试网。
- **元数据泄露**：即使金额加密，交易时间/频率、员工名册和公开合规标志仍可能暴露人数和发薪节奏；生产设计应固定批次、定时发薪并尽量减少链上元数据。

### 主网就绪度（Mainnet readiness）

**已具备：** BSC 测试网真实部署、真实 ERC-7984 `cUSDCMock` 转账、Cloudflare 静态前端、48 个 Foundry 测试（31 薪资 + 16 Agent + 1 脚手架）、37 个 Agent 测试、已压测的 Agent 结算（7 笔自动结算、3 份链上锚定审计报告、单笔约 570k gas / 约 2.1s 延迟）、中英文文档、3 分钟演示视频和 X 线程。

**上真钱之前还缺（Roadmap）：**
1. **审计与加固** —— 对 FHEVM 合约与 Agent 策略做外部审计；正式威胁模型评审；为批量/大额场景补 fuzz 与不变量测试。
2. **生产代币** —— 把 `USDCMock` / `cUSDCMock` 测试币换成生产级 ERC-7984 机密稳定币，并确认主网地址与流动性/出入金通道。
3. **密钥管理与治理** —— 雇主与 Agent 私钥迁到多签 / HSM / KMS；增加角色分离、两步管理员转移和核心合约的应急暂停方案。
4. **隐私加固** —— 降低元数据泄露（固定批次大小、定时发薪、减少不必要的公开标志），并明确合规边界与披露策略。
5. **运维与体验** —— 发薪事件索引、监控告警、员工入离职流程、法币报表、更清晰的错误提示和移动端流程。

**主网上线路径：** 审计修复 → 在生产代币的 BSC 测试网做 staging → 白名单雇主限额试点 → 多签 + 监控下的主网 beta → 放量。

## ✅ 验证与证据（点击可查）

**评委快速路径：** [`JUDGES.md`](./JUDGES.md) 提供 3 分钟点击验收流程、BscScan 链接、本地命令和逐项证据。

| 验证项 | 证据 | 链接 / 命令 |
|---|---|---|
| 线上部署 | BSC 测试网（chainId 97）上的 `ConfidentialPayroll v1.2`、`PayrollAgent` 与 `cUSDCMock` | [Payroll](https://testnet.bscscan.com/address/0xe0387af326B30204e280f8EAc35337E0878E491d) · [Agent](https://testnet.bscscan.com/address/0x5345e8082E50081D023661212fA24f2142e71cAd) · [cUSDCMock](https://testnet.bscscan.com/address/0xbD875FBC6048461f703691793049Da082CeF9e78) |
| 真实 ERC-7984 结算 | Agent 自动结算 #6 —— 区块 150118806、gas 570,431（`executePayroll` → `paySalaryBatch`，memo 以 `NL:` 开头） | [交易](https://testnet.bscscan.com/tx/0xd4d1cb00c3e2722943c52a2be1b32d851094e558649aa1dedda4ce895bff4cda) |
| 真实机密领取 | v1.2 e2e 中的 `claim()` → `cUSDCMock.confidentialTransfer`（9,000 cUSDC，区块 150117893） | [交易](https://testnet.bscscan.com/tx/0x973eecd05acaf966b2da3035eec70886a576ebe7f09a6aa5424812b9bfcc0dec) |
| 链上锚定 AI 审计报告 #2 | `recordAuditReport` 交易；`reportHash = 0x6c3fb7eec7fda97a053b3fd705e59519f4c05d21ce6df061488b8487c5a539eb`，等于本地 Markdown 的 `keccak256` | [交易](https://testnet.bscscan.com/tx/0xb736b3a68972768f23b0d2882128944d40ca29b0111ed0b30e1a8dcd9dd7989a) · [报告文件](./agent/bench/audit-report-anchored-2.md) |
| 测试与 Agent e2e | `forge test` → **48 passed**（31 薪资 + 16 Agent + 1 脚手架）；`npm run test:agent` → **37 passed**；已录 e2e → **70 条断言**、5 笔结算、7 个负向策略用例 | `forge test` · `npm run test:agent` · [`agent-e2e-result.json`](./agent/bench/agent-e2e-result.json) |
| 隐私模型 | `euint64` 句柄 + `FHE.ge` / `FHE.select` + ACL；Agent executor 不在任何 FHE ACL 中 | [`ConfidentialPayroll.sol`](./src/ConfidentialPayroll.sol) · 见上文「隐私矩阵」 |

本地核对锚定报告哈希（无需 RPC）：

```bash
cat agent/bench/audit-report-anchored-2.md | cast keccak
# 0x6c3fb7eec7fda97a053b3fd705e59519f4c05d21ce6df061488b8487c5a539eb
```

完整交易记录：[`DEPLOYMENTS.zh-CN.md`](./DEPLOYMENTS.zh-CN.md)。已知限制与主网缺口见上文对应章节。

## ❓ FAQ / 常见疑问

**Q：金额是怎么表示的？为什么输入 3000 显示成 3000 cUSDC？**
A：cUSDCMock / USDCMock 都是 6 位小数。链上 `euint64` 存的是最小单位（3000 cUSDC = `3000 * 10^6 = 3_000_000_000`）。前端输入框填人类可读的 cUSDC 金额（最多 6 位小数），由 `parseTokenAmount` 乘 `10^6` 后加密；解密后用 `formatTokenAmount` 还原显示。

**Q：为什么充值前要先点「准备 20000 cUSDC 并授权 payroll」？**
A：`fund()` 内部调用 `cUSDCMock.confidentialTransferFrom(employer → payroll)`，需要两件事：① 雇主手里有 cUSDCMock（用测试 USDC `USDCMock.mint` → `approve` → `cUSDCMock.wrap` 得到）；② 雇主调用过 `cUSDCMock.setOperator(payroll, uint48.max)`。否则合约会以 `NotTokenOperator()` 拒绝充值。这个按钮会按当前链上状态自动跳过已完成/额度足够的步骤。

**Q：发薪后员工钱包为什么还没收到 cUSDC？**
A：`paySalary` 只是把金额从 `_pool` **预留**到员工的 `claimable`（链上 `lastPaySuccess=true`、`claimable` 增加），合约仍托管这些 cUSDC；员工自己调用 `claim()` 时合约才用 `cUSDCMock.confidentialTransfer` 把 cUSDC 真实转给员工。这样员工不领时资金仍在合约账上，且能保证「池子不足不发薪」。

**Q：合约只支持月薪吗？每周发薪的公司怎么用？**
A：不是。`salary` 是**每期薪资**（一次发薪支付的金额），合约没有任何日历 / 月份逻辑。周薪、双周薪、半月薪、月薪都用同一套 `setEmployeeSalary` + 发薪流程，区别只是金额和由谁触发（雇主手动或 Agent 自动结算）；混合周期按周期分批调用即可。完整说明（含 Agent cooldown 语义与链上未强制项的如实说明）见上文「发薪周期」。

**Q：员工 claim 之后「已领累计」怎么是 6000，明明每期薪资只有 3000？**
A：`withdrawn`（已领累计）是**历次 `claim()` 的累加值**，不是单次领取额（例如两次发薪周期各 3,000）。「待领 `claimable`」才是本次可领金额，`claim()` 之后归零。前端会先解密「本次待领」并明确显示「本次领取 = X；已领累计 = Y（历次累加）」。

**Q：重复调用 claim 会怎样？**
A：合约 v1.2 在 `claim()` 开头检查 `claimable` 句柄是否已初始化，未初始化（从未发薪或已经领过，句柄归零）时直接 `revert NothingToClaim()`。e2e 第 6 步已验证第二次 claim 被拒且余额没有多一分钱。

**Q：AI Agent 需要雇主的私钥或 LLM API Key 吗？**
A：都不需要。Agent 用它自己的热钱包（`AGENT_PRIVATE_KEY` = `executor`），只有 `executePayroll` 和 `recordAuditReport` 两个权限；雇主私钥不会离开 `.env` / 浏览器。意图解析是确定性的中英文规则引擎（`agent/src/intents.mjs`），不需要 LLM API Key，离线可复现。

**Q：Agent 能读到工资或资金池吗？**
A：不能。executor 不在任何 FHE ACL 中。它能读的只有：员工名册、Agent 策略、结算记录、报告锚点，以及**公开的**合规标志（`isLastPayResultPublic` → 公开布尔值）。员工的工资条查询用**员工自己的钱包**解密（CLI `--as employee` 或员工门户），不用 Agent 密钥。

**Q：如果 Agent 密钥泄露，最坏会怎样？**
A：攻击者只能在策略范围内调用 `executePayroll`（仅已登记员工、单次 ≤ `maxBatch`、受冷却限制、且资金池里有钱）或锚定一个报告哈希；不能改薪资、不能领取、不能解除暂停、不能解密任何密文。雇主可用 `setPolicy(maxBatch, cooldown, true)` 一键暂停，并用 `setExecutor(新密钥)` / `payroll.setAgent(agent, false)` 撤销。

**Q：怎么验证一份锚定的审计报告？**
A：`PayrollAgent.report(id)` 返回 `{publisher, timestamp, reportHash, uri}`。对保存下来的 markdown 原文件算 `keccak256`（例如 `cast keccak "$(cat agent/bench/audit-report-anchored-2.md)"`，或 Node 里对文件字节做 keccak256），与链上 `reportHash` 比对即可；CLI `--anchor` 的 `uri` 形如 `agent://audit-report/<时间戳>`（报告 #2 为 `agent://audit-report/1798014061583`），e2e 脚本里是 `agent://report/agent-e2e-001`。

**Q：想从头干净地演示一遍？**
A：合约没有 reset 函数，重新 `forge script script/Deploy.s.sol:Deploy --broadcast --legacy --gas-price 1000000000` 部署一套新合约 + 新 Agent，在 `frontend/.env.local` 写 `NEXT_PUBLIC_CONTRACT_ADDRESS=<新地址>` 和 `NEXT_PUBLIC_AGENT_ADDRESS=<新 Agent>`，`.env` 同步更新 `CONTRACT_ADDRESS` / `AGENT_ADDRESS`，然后重新 build + 重启前端即可。

## 📄 License

MIT
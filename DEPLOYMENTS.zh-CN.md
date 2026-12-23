# 部署记录（BSC 测试网）

## ConfidentialPayroll v1.2 + PayrollAgent（当前线上版 —— AI Agent 层）

| 项目 | 值 |
|---|---|
| 网络 | BNB Smart Chain Testnet（chainId 97） |
| ConfidentialPayroll v1.2 | `0xe0387af326B30204e280f8EAc35337E0878E491d` |
| 部署 tx（ConfidentialPayroll） | `0x73578cceecc7bfc608f7bebf09d5356e76b7d34c7ab3c4045398c99232c86554` |
| PayrollAgent | `0x5345e8082E50081D023661212fA24f2142e71cAd` |
| 部署 tx（PayrollAgent） | `0x86a3b6f7c9da505e230384a2ccbf2710dc317a99244fb7e8083d09e10632f20a` |
| `payroll.setAgent(agent, true)` tx | `0x23faa4cb1814fd8cf97b3459e5b6c18b3117c9fe749b226836d046c037660436` |
| 区块（三笔同一区块） | 150116510 |
| 部署者 / employer / Agent owner | `0x53e5029aB31A67FbBB9EF025b09C6288e9C1b746` |
| Agent executor（热钱包，`AGENT_PRIVATE_KEY`） | `0x53F036C270BeaD1A95A0abdFE352963Af6E1A8C6` |
| Agent 策略（当前） | `paused=false`、`maxBatch=3`、`cooldown=15 s`、`useAllowlist=false` |
| 结算代币 | cUSDCMock（ERC-7984）`0xbD875FBC6048461f703691793049Da082CeF9e78` |
| 底层代币 | USDCMock（ERC-20，公开 mint，6 位小数）`0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC` |
| Zama protocolId | 10001（BSC 测试网） |
| 区块链浏览器 | https://testnet.bscscan.com/address/0xe0387af326B30204e280f8EAc35337E0878E491d · https://testnet.bscscan.com/address/0x5345e8082E50081D023661212fA24f2142e71cAd |

> 历史版本（已弃用，仅存档）：
> - v1.1（真实 ERC-7984 cUSDCMock 结算、无 Agent 层）`0xFE951C7f57f16425981be6E72872215ef5c50ca9`（部署 tx `0xab4f5165…7fd6`，区块 150110245）—— 下方保留其记录作历史
> - v1（资金池只是计数器，未接真实代币）`0xD4bFde8c0a086239760328548dD41E4bA9D5C7fB`（部署 tx `0x4c37712b…5adef`，区块 150070721）
> - v1.1 调试过程中的三个中间合约 `0xB42013Ef…3FD5`、`0xbC6DbFda…dF7A`、`0xB5E171A5…3b07`（仅用于调试 e2e 脚本）
> - v1.2 最终版之前的一个中间部署 —— 请始终以 `0xe038…491d` + `0x5345…1cAd` 为准

### v1.2 变更

1. `setAgent(address agent, bool allowed)` / `isAgent(address)`：雇主把 `PayrollAgent` 合约注册为薪资 Agent；`paySalaryBatch` 改为 `onlyEmployerOrAgent`（雇主或已注册 Agent 可调），随时可撤销。
2. `employees()` / `employeeAt(uint256)` / `employeesCount`：可枚举员工名册，Agent 无需链下索引即可知道该扫描 / 发薪给谁。
3. 新增 `src/PayrollAgent.sol` —— AI Agent 策略网关 + 结算/报告登记：
   - owner（`immutable`，= 雇主）管理 `executor`、`maxBatch`、`cooldown`、`paused`、`useAllowlist` / `allowlist`；
   - `executePayroll(address[] employees, string memo)`（`onlyExecutor`）：按序校验 `AgentPaused` / `EmptyBatch` / `BatchTooLarge`（maxBatch，硬上限 `HARD_MAX_BATCH = 10`）/ `CooldownActive(availableAt)` / `EmployeeNotAllowed(e)`；CEI：先写 `Settlement {executor, timestamp, employeeCount, memoHash, memo}`、`lastPaidAt[e]`，再调用 `ConfidentialPayroll.paySalaryBatch(employees)`；发 `SettlementExecuted`；
   - `recordAuditReport(bytes32 reportHash, string uri)`（`onlyExecutor`）：拒绝零哈希（`EmptyReportHash`）与重复（`AlreadyRecorded`），存 `Report {publisher, timestamp, reportHash, uri}`，发 `AuditReportAnchored`；
   - 给 Agent 读的视图：`canRun(batchSize) → (ok, reasonSelector)`、`nextAvailableAt()`、`complianceFlags(address[])`、`settlement(id)`、`report(id)`；`MAX_COOLDOWN = 7 days`。
4. 测试：`forge test` → **48 passed**（31 `ConfidentialPayrollTest` + 16 `PayrollAgentTest` + 1 `CounterTest`）；`npm run test:agent` → **35 passed**（`node --test agent/test/*.test.mjs`）。
5. 前端（静态导出）升级到 v1.2 + Agent：`lib/contract.ts`（新地址、`AGENT_ABI`、v1.2 函数）、`lib/agent.ts`（intents/planner/audit 的 TS 版）、`lib/agentRuntime.ts`（读策略、合规扫描、结算/报告列表、资金池解密、经 Agent 发薪并自动分批 + 等冷却、员工快照）、`components/AgentPanel.tsx`（雇主 / 员工门户的对话式面板）、`globals.css`（Agent 样式），重新 build 并部署到 Cloudflare Workers（版本 ID `a2d081df-3a40-49ca-b59c-181046265df9`）。

### 链上 Agent e2e（`e2e/agent-e2e.mjs` —— 70 条断言）

- 运行：`NODE_USE_ENV_PROXY=1 npm run e2e:agent`（结果 JSON：`agent/bench/agent-e2e-result.json`）
- 身份：employer `0x53e5…b746` · employee `0xedda…5d44` · auditor `0x227a…B67b` · Agent executor `0x53F0…A8C6`
- 脚本新建的员工：carol `0xB50E0D0f894dB6B20c535E745D49B3e377966930`（月薪 1000）、dave `0x70e3b2BE44490AD489467047f06FE9eF77090517`（月薪 1,000,000 → 永远资金不足）
- 准备交易：executor gas 0.08 tBNB `0x65e7794d104d3a78dfee4e9b0e1ee9936f127379499bddbb21f9484ddbe9a91f`、充值 9000 cUSDC `0x9a25415ef2e6029cae52edea80fc0687c1eb72ec7dca0c65617203364da504be`、setEmployeeSalary(carol) `0x5687b47956fffee049a7e169edb7dd503f2cba67fe70dd0f18b5be7c22c96edd`、setEmployeeSalary(dave) `0x933a8d1499d3858f6a462aedf60651bd0c97bdd5bd393ac1242a5385b18ce0af`、publishLastPayResult(employee) `0xcbfc68dcbf88a29a937a6a8aa11ee5478b97be8584a4071938f3da3179f0ad76`、publishLastPayResult(bob) `0xba24a1a90eb545bf4ca050ca4ef8c69704a1c4551b8b17335c092b763ceb4c24`、setPolicy(3, 15, paused=true/false) `0xbcc9ddd1…e6e0` / `0x37456ab3…bbdd`、白名单开关 `0xd51fdb3a…955f`、`0x3ba8faee…43cc`、`0xb7079269…54f9`
- 7 个负向策略用例（全部以预期自定义错误 revert，`ok: true`）：

| 用例 | 预期 revert |
|---|---|
| 非 executor 调用 `executePayroll` | `NotExecutor` |
| 批量 4 > `maxBatch` 3 | `BatchTooLarge` |
| 空批量 | `EmptyBatch` |
| `paused = true` | `AgentPaused` |
| 白名单模式，carol 不在白名单 | `EmployeeNotAllowed` |
| 冷却期内再次调用 | `CooldownActive` |
| 重复锚定同一报告哈希 | `AlreadyRecorded` |

- 5 笔自动结算（`executePayroll`）：

| id | 员工 | 交易哈希 | 区块 | gasUsed | 延迟 | 结果 |
|---:|---:|---|---:|---:|---:|---|
| 0 | 1（employee） | `0xf904dcd1ac5ccda3d077a6ac8ea18a13ee336307fed424c49b0f79d3ec9fac0c` | 150117595 | 572,810 | 1872 ms | 已发，标志 true |
| 1 | 2（bob、carol） | `0xda3b8756164a4f903498743c7bfcd450fa6e2380ac2e078bda12aa7d13e86bc3` | 150117641 | 845,220 | 2261 ms | 已发，标志 true |
| 2 | 1（dave） | `0x06f7711c573d8d9dc1b16560501355f1d828df73f7ca7570afc0fd9620b43049` | 150117706 | 511,011 | 2154 ms | 资金池不足 → 发 0，标志 false |
| 3 | 2（employee、bob） | `0xded8e4746fb5eccc16f7b5424330b6bdbb2e7779600fee84c6ca8591389bfbe6` | 150117759 | 889,647 | 2567 ms | 已发，标志 true |
| 4 | 1（充值后 employee） | `0x4a6c9a19a42dd8012c59461ded77d1d12bccdf4584e579044dc7b5a8cfa1e825` | 150117842 | 502,369 | 2562 ms | 已发，标志 true |

- 同一轮其他交易：充值 3000 cUSDC `0x77330b2dc4d648d7b160b1630fcf4234fcece592875f77d0b688eb86ea37e3e6`、员工领取 9000 cUSDC `0x973eecd05acaf966b2da3035eec70886a576ebe7f09a6aa5424812b9bfcc0dec`（区块 150117893，withdrawn = 15000）、`recordAuditReport` #0 `0x9e9f5a2ed3ad0ea6eb9e7e137edaac00e755873374592d785d7236910be2b3ff`（哈希 `0x1a50383bd86d1df39e3651622bbaf14fa57cf7c66f95b586878c7cd9f8cd091f`，uri `agent://report/agent-e2e-001`），以及每轮发薪后的 `publishLastPayResult(e)` 重新发布（全部 26 笔见 `agent/bench/agent-e2e-result.json`）。
- e2e 结束状态：`settlementCount = 5`、`reportCount = 1`，pool = 2000 cUSDC，custody = 8000 cUSDC（2000 池子 + 4000 bob 待领 + 2000 carol 待领），employee `withdrawn = 15000`；标志：employee/bob/carol `true`、dave `false`。

### CLI 实测（自然语言 → 链上结算 / 报告锚定）

| 动作 | 命令 | 交易哈希 | 详情 |
|---|---|---|---|
| settlement #5（失败路径：当时池子为 0） | `node agent/run-agent.mjs "pay 0xB50E… retry December salary via agent"` | `0x79c62f5696b5b735face203b96b5f3deaab1a1ac2f7610248148e3c1df14638e` | gas 570,359 · 延迟 2221 ms · carol 实发 0（之后标志 false） |
| 报告 #1 | `node agent/run-agent.mjs "生成审计报告" --anchor` | `0x73f0bf890811923209deabf68f91f9216c5c86c6258dcbf14c7eaf9e05032c1e` | reportHash `0x20c2bc1232209dc46db62cf9d65bebc9d510f92571f9500dc9ec1d8518eefe16` · uri `agent://audit-report/1798013868613` |
| 充值 3000 cUSDC（一次性充值脚本，未入库） | — | `0xfed679e590ebc830aaffa3f9b43ff00ae702913925848f10280234ec88322c35` | 把池子补回 2000 后重试 |
| publishLastPayResult(carol) | `cast send publishLastPayResult(carol)` | `0xb851c7585a8ac38f2052ad6dbf73769baa75c7df9c257f9441ef7f119d49fd18` | carol 标志恢复 true |
| settlement #6（成功） | `node agent/run-agent.mjs "pay 0xB50E… retry December salary via agent"` | `0xd4d1cb00c3e2722943c52a2be1b32d851094e558649aa1dedda4ce895bff4cda` | 区块 150118806 · gas 570,431 · 延迟 2164 ms · carol 发 1000 |
| 报告 #2（最终锚定） | `node agent/run-agent.mjs "生成审计报告" --anchor` | `0xb736b3a68972768f23b0d2882128944d40ca29b0111ed0b30e1a8dcd9dd7989a` | reportHash `0x6c3fb7eec7fda97a053b3fd705e59519f4c05d21ce6df061488b8487c5a539eb` · uri `agent://audit-report/1798014061583` |

- 校验：`keccak256(agent/bench/audit-report-anchored-1.md)` = `0x20c2bc12…fe16` = `report(1).reportHash`；`keccak256(agent/bench/audit-report-anchored-2.md)` = `0x6c3fb7ee…39eb` = `report(2).reportHash`（按文件原始字节计算）。
- CLI 实测后的最终状态：`settlementCount = 7`、`reportCount = 3`，pool = 2000 cUSDC，custody = 8000 cUSDC，employee `withdrawn = 15000`；标志：employee/bob/carol `true`、dave `false`。

## ConfidentialPayroll v1.1（历史版本，已被 v1.2 取代；真实 ERC-7984 cUSDCMock 结算）

| 项目 | 值 |
|---|---|
| 网络 | BNB Smart Chain Testnet（chainId 97） |
| 合约地址 | `0xFE951C7f57f16425981be6E72872215ef5c50ca9` |
| 部署交易 | `0xab4f516528e93aec60105bcfa4e327b7b8898517c1c32034161494813d2e7fd6` |
| 区块 | 150110245 |
| 部署者 / employer | `0x53e5029aB31A67FbBB9EF025b09C6288e9C1b746` |
| 结算代币 | cUSDCMock（ERC-7984）`0xbD875FBC6048461f703691793049Da082CeF9e78` |
| 底层代币 | USDCMock（ERC-20，公开 mint，6 位小数）`0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC` |
| Zama protocolId | 10001（BSC 测试网） |
| 区块链浏览器 | https://testnet.bscscan.com/address/0xFE951C7f57f16425981be6E72872215ef5c50ca9 |

> 历史版本（已弃用，仅存档）：
> - v1（资金池只是计数器，未接真实代币）`0xD4bFde8c0a086239760328548dD41E4bA9D5C7fB`（部署 tx `0x4c37712b…5adef`，区块 150070721）
> - v1.1 部署调试过程中的三个中间合约 `0xB42013Ef…3FD5`、`0xbC6DbFda…dF7A`、`0xB5E171A5…3b07`（仅用于调试 e2e 脚本，请以 `0xFE95…0ca9` 为准）

### v1.1 合约变更

1. 构造函数 `constructor(address token_)`：绑定 Zama 官方 BSC Testnet cUSDCMock；`token` 为 immutable。
2. `fund()`：真实 `cUSDCMock.confidentialTransferFrom(employer → payroll)`（需雇主先 `cUSDCMock.setOperator(payroll, uint48.max)`）；`_pool` 只记账「实际到账」的密文金额（ERC-7984 余额不足时转 0 而非 revert）。
3. `paySalary()`：`FHE.ge(_pool, salary)` + `FHE.select` 密文比较；足够则 `_pool -= paid`、`claimable[employee] += paid`（预留），不足则 paid = 加密 0，`lastPaySuccess` 记录结果（仅雇主可解密）。
4. `claim()`：先检查 `claimable` 句柄是否已初始化，未初始化 → `NothingToClaim()`（防止重复领取/对零句柄做 FHE 运算）；随后 `cUSDCMock.confidentialTransfer(employee, amount)` 真实出金，`withdrawn += sent`，`claimable` 句柄归零。
5. `paySalaryBatch(address[])`：一笔交易批量发薪（`MAX_BATCH_SIZE = 10`，空数组 `EmptyBatch`，超限 `BatchTooLarge`）。
6. `publishLastPayResult(address)` + `isLastPayResultPublic(address)`：可选合规标志——雇主把某员工「最近一次发薪是否成功」的 ebool 设为公开可解密（`FHE.makePubliclyDecryptable`），任何人可验证，无需 ACL。
7. `tokenBalance()`：返回合约真实 cUSDCMock 余额句柄（雇主可解密），与内部 `_pool` 记账对照。
8. 不变式：`cUSDCMock.balanceOf(payroll) == _pool + Σ claimable[employee]`（全程密文）。
9. 单测：`forge test` 24 passed（`ConfidentialPayrollTest` 23 个 + `CounterTest` 1 个）；链上 e2e 40 条断言全部通过。

## 链上真实加密交互验证（e2e v1.1）

- 脚本：`e2e/confidential-e2e.mjs`（Node 22 + `@zama-fhe/sdk` 3.10.0 + viem 2.58.15）
- 运行：`NODE_USE_ENV_PROXY=1 npm run e2e`（Node 原生 fetch 默认不走 `HTTP_PROXY`，必须开 `NODE_USE_ENV_PROXY=1`）
- 测试身份（私钥在 `.env`，`chmod 600`）：
  - employer：`0x53e5029aB31A67FbBB9EF025b09C6288e9C1b746`
  - employee：`0xeddab3AfB159F7dCFC8eCAa949Aa8E5784CD5d44`
  - auditor：`0x227a462F0ed0e5DcD3e546bfDc5C315d493AB67b`
  - bob（脚本内随机生成的新员工）：`0x9D72EB6c89773274cEEcB958d60eC7ee3C92fa28`
- 金额单位：cUSDCMock 6 位小数，1 cUSDC = 1_000_000 最小单位

| 步骤 | 操作 | 交易哈希 | 区块 | 解密校验结果 |
|---|---|---|---|---|
| 0a | employer `USDCMock.mint(employer, 20000e6)` | `0xc60c2423416907fb33e6e421432dfa0a36ab6c8a2f39e53fc624a46b77c76eea` | 150110278 | USDCMock 余额 20000 |
| 0b | employer `USDCMock.approve(cUSDCMock, 20000e6)` | `0x75424ccf08040e2e8c8967f8f8cd29b971497d869f02f9ca94e1aa6081e3453f` | 150110294 | — |
| 0c | employer `cUSDCMock.wrap(employer, 20000e6)` | `0xdf07ac75f839a02374cd896941ce7f9c3c0555538970ec03d25fbc8cb7139940` | 150110300 | employer 解密 cUSDC 余额 70000（基线 50000 + 20000） |
| 0d | employer `cUSDCMock.setOperator(payroll, uint48.max)` | `0x3d1dad1f61dcb113632e5d21910d0bbf774edabf586285008f28313cf22ee76b` | 150110320 | isOperator = true |
| 1 | employer 加密 10000 → `fund` | `0x699f477f6de352db521f2c128cff9d180d387b842b66cbf788858b0d7d4f2254` | 150110362 | pool = 10000；合约托管 cUSDC = 10000；雇主 cUSDC 余额 60000（基线 + 10000） |
| 2 | employer 加密 3000 → `setEmployeeSalary(employee)` | `0x95027a17ad53cb1330bfa2e60dbc6ccea86d85a7453bd37fed8b16d19ed2e920` | 150110427 | employee = 3000e6、employer = 3000e6；auditor 未授权被 ACL 拒绝 |
| 3 | employer `paySalary(employee)` | `0xfb4303803ef5492957d5141e63707bd838c0c642de7c12494390fed2fa7bb93d` | 150110450 | pool = 7000；lastPaySuccess = true；claimable = 3000；合约托管仍 10000（预留未出金），员工 cUSDC 余额仍为基线 |
| 4a | employer `setAuditor(auditor)` | `0xd57c7f72b160fa28588a97493b66b387c15d93a255ad740916348270c1dbc20a` | 150110487 | auditor() = 0x227a…B67b |
| 4b | employee `discloseTo(auditor)` | `0x4959cf4a559aa4b06a16a6ec687a5e5f9d83992d433248232bef132610641371` | 150110493 | auditor 解密 salary = 3000、claimable = 3000 |
| 4c | employer `disclosePoolToAuditor()` | `0x775b45e1d2d2bfdab943510c9b9acdb0009f40bc76c247292add0db251e5fab0` | 150110517 | auditor 解密 pool = 7000 |
| 5 | employee `claim()` | `0xe0e493c18cbda9856706f6ba68af1f71e346689e2ddb17413b5ceb600f40bb85` | 150110532 | withdrawn = 3000；claimable 句柄归零；员工 cUSDC 余额 = 基线 + 3000（合约真实转出）；合约托管 7000；pool 仍 7000 |
| 6 | employee 再次 `claim()`（`eth_call` 模拟） | （未发交易） | — | 被 `NothingToClaim()` 拒绝；余额仍为基线 + 3000 |
| 7a | employer 转 0.005 tBNB 给 bob（gas） | `0x158c29e247bc32720a05715b63040a75e1e03c710233869b42ad432fc667f28d` | — | — |
| 7b | employer 加密 2000 → `setEmployeeSalary(bob)` | `0xc49d52753606b8e2b12b37dab66ce163e19e0ecb070eb9b5916c51669fa9e338` | 150110591 | employeesCount = 2 |
| 7c | employer `paySalaryBatch([employee, bob])` | `0xbf47f8c48ef8cba02cc6c063eb7428a1b310926ec63e7ff8434074a7892b9aa1` | 150110597 | pool = 2000；employee claimable = 3000；bob claimable = 2000；合约托管仍 7000 |
| 7d | bob `claim()` | `0x1348d93ce997fd06159553244e4732c4db4ca592d27df7aa836b9d69a5419aeb` | 150110640 | bob cUSDC 余额 = 2000 |
| 7e | employee `claim()` | `0x6dcc4d42ea03d5ad186279c38b58b3a30b45baf237d97a73886a0b2fb5f4714f` | 150110659 | employee cUSDC 累计余额 = 基线 + 6000；合约托管/池子 = 2000（2000 + 6000 + 2000 = 10000 对账成立） |

结论：v1.1 在 BSC 测试网完成真实 ERC-7984 结算——`USDCMock → cUSDCMock → payroll 合约托管 → 密文比较发薪（预留）→ claim 真实 confidentialTransfer 出金`，并验证批量发薪、快照式选择性披露、`NothingToClaim` 守卫与托管对账不变式。

## 前端（Next.js 15）

- 位置：`frontend/`（Next.js 15.5.31 + React 19 + viem 2.58.15 + `@zama-fhe/sdk` 3.10.0）
- 默认合约地址：`0xe0387af326B30204e280f8EAc35337E0878E491d`、默认 Agent 地址：`0x5345e8082E50081D023661212fA24f2142e71cAd`（可用 `NEXT_PUBLIC_CONTRACT_ADDRESS` / `NEXT_PUBLIC_AGENT_ADDRESS` 覆盖；`NEXT_PUBLIC_CUSDCMOCK_ADDRESS` / `NEXT_PUBLIC_USDCMOCK_ADDRESS` 可覆盖代币地址）—— 见 `frontend/.env.example`
- 构建：`npm run build` ✅（静态预渲染，每个路由首屏 JS 392 kB，共享 103 kB）
- 本地启动：`npm run start -- -p 3080 -H 0.0.0.0` → http://localhost:3080
  - 注意：3000 / 3010 端口在本机被占用（`EADDRINUSE`），用 3080 正常；WSL mirrored 网络下 Windows 宿主可直接访问 localhost:3080 ✅
- 雇主面板：①「准备 20000 cUSDC 并授权 payroll」（USDCMock.mint → approve → cUSDCMock.wrap → cUSDCMock.setOperator 自动按需执行）+ 解密我的 cUSDC 余额 / operator 状态；② 加密充值 fund（真实 confidentialTransferFrom）+ 解密未分配池子 / `tokenBalance()` 合约实际托管；③ 加密设薪、发薪、批量发薪 paySalaryBatch、公开本次发薪标志 publishLastPayResult；④ 设审计员 / 披露池子
- 员工面板：解密月薪 / 待领 / 已领累计 / 钱包 cUSDC 余额（cUSDCMock.confidentialBalanceOf）；claim（真实 ERC-7984 转入）；discloseTo
- 审计员面板：解密被披露的员工快照与资金池快照（金额按 cUSDC 6 位小数格式化）
- **Agent 面板**（`components/AgentPanel.tsx`，渲染在 `/employer` 与 `/employee` 手动面板上方）：自然语言对话 + 示例 chip、意图/置信度/工具步骤折叠、合规表（`complianceFlags` + public decrypt）、结算交易列表、审计报告预览 +「锚定上链」（`recordAuditReport`）、员工工资条卡片。雇主批量超过 `maxBatch` 会自动分批并在批间等待 `nextAvailableAt()`；发送前校验每个目标都是已登记员工。
- 金额输入统一用人类可读 cUSDC（最多 6 位小数），前端 `parseTokenAmount` × 10^6 后加密；解密结果显示 `formatTokenAmount` 格式化
- 钱包：`window.ethereum`（EIP-1193）+ viem `custom` transport；自动提示切换/添加 BSC 测试网（chainId 97）
- 页面路由：`/`（落地页）、`/employer`、`/employee`、`/auditor`（链上角色校验 + personal_sign 签名门禁，不符显示 403 不渲染面板）
## 公网托管 —— Cloudflare Workers（静态资源）

| 项目 | 值 |
|---|---|
| 公网地址 | https://confidential-payroll.jackbean2134.workers.dev |
| Worker 名称 | `confidential-payroll`（`frontend/wrangler.jsonc`） |
| 账号 | Lystjack@gmail.com's Account（`2f29bc1c3b4b71fe4587b69efc0f3ffb`） |
| 版本 ID（v1.2 + Agent 面板） | `a2d081df-3a40-49ca-b59c-181046265df9` |
| 构建 | `next build` 开启 `output: "export"` → `frontend/out/`（44 个文件；`/`、`/employer`、`/employee`、`/auditor` 预渲染，首屏 JS 392 kB） |
| 部署命令 | `cd frontend && npm run build && npx wrangler deploy`（wrangler 4.177.0，OAuth 登录） |
| 路由验证 | `/` 200 · `/employer` 200 · `/employee` 200 · `/auditor` 200 · `/nope` 404 · `/_next/static/chunks/*.js` 200 |

- `wrangler.jsonc`：`assets.directory = ./out`、`html_handling = auto-trailing-slash`（`/employer` 直接命中 `employer.html`）、`not_found_handling = 404-page`。
- `next.config.ts`：`output: "export"`、`images.unoptimized = true`（所有页面都是客户端组件，不需要服务端运行时）。
- 提示：`*.workers.dev` 在中国大陆通常需要代理才能访问；面向国内可绑定自定义域名。

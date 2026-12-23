# 🔐 ConfidentialPayroll — Confidential Payroll on BNB Chain with Zama FHEVM + AI Agent Layer

> **BNB Chain Privacy Hackathon · Zama Track (Confidential Onchain Finance)**
>
> A privacy-preserving payroll dApp on BNB Smart Chain Testnet. Salaries, the funding pool, claimable balances and cumulative withdrawals are all stored **encrypted on-chain** as FHE ciphertext handles (`euint64` / `ebool`), settled in the **real ERC-7984 confidential token `cUSDCMock`**. Only parties authorized through the FHE ACL can decrypt a value, and an employee can **selectively disclose** a snapshot of their salary to an auditor or lender.
>
> **v1.2 (current live version) adds the AI Agent layer:** a `PayrollAgent` policy gateway on-chain + a natural-language agent (`agent/`) and in-app Agent panel that **read public compliance flags, trigger batch payroll, generate a natural-language audit report (anchored on-chain), and let employees query their encrypted payslip in plain language**.

**Live demo:** <https://confidential-payroll.jackbean2134.workers.dev> (Cloudflare Workers, static export of `frontend/`)

**3-min demo video:** <https://youtu.be/FUwoWsgkK90> · **X thread:** <https://x.com/JackLyst40970/status/2135685457388384574>
**HackQuest submission:** BNB Privacy Hackathon — Zama track (Confidential Onchain Finance), submitted 2026-12-23.
**Judges' 3-minute verification path:** [`JUDGES.md`](./JUDGES.md) — exact click-through links, commands and on-chain evidence.

**Live contracts (BSC Testnet, chainId 97):**
[`ConfidentialPayroll v1.2 · 0xe0387af326B30204e280f8EAc35337E0878E491d`](https://testnet.bscscan.com/address/0xe0387af326B30204e280f8EAc35337E0878E491d) ·
[`PayrollAgent · 0x5345e8082E50081D023661212fA24f2142e71cAd`](https://testnet.bscscan.com/address/0x5345e8082E50081D023661212fA24f2142e71cAd)
**Settlement token:** Zama's official `cUSDCMock` (ERC-7984) [`0xbD875FBC6048461f703691793049Da082CeF9e78`](https://testnet.bscscan.com/address/0xbD875FBC6048461f703691793049Da082CeF9e78)

> 中文版见 [`README.zh-CN.md`](./README.zh-CN.md)

---

## ✨ Highlights (Contract v1.2 + PayrollAgent)

| Feature | Description |
|---|---|
| Prepare cUSDC (`USDCMock.mint → approve → cUSDCMock.wrap → cUSDCMock.setOperator`) | 1:1 wrap of mock USDC into confidential cUSDC; the employer authorizes the payroll contract as an ERC-7984 operator so the contract can pull cUSDC |
| `fund(extInput)` — encrypted funding | Contract calls `cUSDCMock.confidentialTransferFrom(employer → payroll)` for a **real** token transfer, and credits `_pool` with the encrypted amount actually received |
| `setEmployeeSalary(employee, extInput)` | Employer encrypts the **per-period salary** (the amount paid in one payroll run — weekly, bi-weekly or monthly; the cadence is chosen by the employer or agent, see **Pay cadence** below) client-side into `euint64` + ZK proof; only a handle is stored on-chain; employer and employee can decrypt |
| `paySalary(employee)` — encrypted comparison | On-chain `FHE.ge(_pool, salary)` + `FHE.select`; if the pool is sufficient, `_pool -= paid` and `claimable += paid` (reserved); otherwise the paid amount is an encrypted 0 and the outcome is stored in encrypted `lastPaySuccess` (decryptable by employer only). No underflow on `FHE.sub` |
| `paySalaryBatch(address[])` | Pay up to `MAX_BATCH_SIZE = 10` employees in one transaction (each with its own `ge + select`) |
| `claim()` — real confidential payout | Calls `cUSDCMock.confidentialTransfer(employee, amount)`, adds `sent` to `withdrawn`, resets `claimable` to a fresh zero handle. Reverts with `NothingToClaim()` when there is nothing to claim (uninitialized handle) — no double claiming |
| `discloseTo(party)` — selective disclosure | Employee grants `party` (auditor / lender / tax authority) access to a **snapshot** of the current `salary / claimable / withdrawn` handles |
| `disclosePoolToAuditor()` | Employer discloses the unallocated pool snapshot to the company's designated `auditor` |
| `publishLastPayResult(employee)` | Optional compliance flag: employer makes an employee's latest pay-success boolean publicly decryptable via `FHE.makePubliclyDecryptable`; `isLastPayResultPublic(employee)` exposes the state |
| `tokenBalance()` | Handle of the contract's real cUSDCMock balance (decryptable by employer) for reconciliation. Invariant: `cUSDCMock.balanceOf(payroll) == _pool + Σ claimable` (all encrypted) |
| `setAuditor(auditor)` | Assigns the auditor role; the role alone grants no decryption rights (least privilege) |
| **`setAgent(agent, bool)` / `isAgent`** (v1.2) | Employer registers the `PayrollAgent` contract as a payroll agent so it may call `paySalaryBatch`; revocable at any time |
| **`employees()` / `employeeAt(i)` / `employeesCount`** (v1.2) | Enumerable employee registry so the agent can discover who to scan / pay without an off-chain index |
| **`PayrollAgent.executePayroll(employees, memo)`** | Policy-gated batch payout gateway: `paused` / `maxBatch` / `cooldown` / `useAllowlist` checks, then `ConfidentialPayroll.paySalaryBatch`; records an immutable `Settlement {executor, timestamp, employeeCount, memoHash, memo}` |
| **`PayrollAgent.recordAuditReport(hash, uri)`** | Anchors `keccak256(markdown)` of a natural-language audit report on-chain (`Report {publisher, timestamp, reportHash, uri}`); duplicate hashes rejected with `AlreadyRecorded` |
| **`PayrollAgent.complianceFlags(address[])` / `canRun(batchSize)`** | Read helpers for the agent: which employees have a publicly decryptable pay-result flag; whether a run of N employees would pass policy (and the revert selector if not) |

## 🤖 AI Agent Layer (v1.2)

The hackathon brief asks for **AI Agents + On-Chain Settlement**. This repo ships it as a small, auditable pipeline: *natural language → deterministic plan → policy-gated on-chain settlement → immutable on-chain records*.

| Agent capability | Where it lives | What actually happens on-chain |
|---|---|---|
| ① Read public compliance flags | `agent/src/chain.mjs#compliance` → `PayrollAgent.complianceFlags` | Reads `isLastPayResultPublic(e)` (only flags the employer explicitly published) and, for public ones, the decrypted boolean via the Zama relayer (no permit needed — `FHE.makePubliclyDecryptable`) |
| ② Trigger batch payroll | `agent/src/{intents,planner}.mjs` → `chain.mjs#runPayroll` | `PayrollAgent.executePayroll(employees, "NL: …")` → policy checks → `ConfidentialPayroll.paySalaryBatch` (FHE `ge + select` reservation) → `SettlementExecuted` |
| ③ Natural-language audit report | `agent/src/audit.mjs#buildAuditReport` → `chain.mjs#anchorReport` | Report is composed from settlements, report anchors, compliance scan and treasury reconciliation (zh/en). `--anchor` calls `PayrollAgent.recordAuditReport(keccak256(markdown), uri)` so anyone can verify the off-chain file |
| ④ Employee NL query of encrypted salary | `agent/run-agent.mjs --as employee` / employee portal Agent panel | The **employee's own wallet key** asks the Zama relayer (EIP-712 permit) for `salary / claimable / withdrawn`; the agent runtime only formats the answer |
| ⑤ Module + tests | `agent/` (37 `node --test` cases), `test/PayrollAgent.t.sol` (16 Foundry tests), `e2e/agent-e2e.mjs` (70 on-chain assertions) | — |
| ⑥ On-chain settlements | BSC Testnet | 5 automated settlements in `agent-e2e.mjs` + 2 via the CLI (`settlementCount = 7`) — hashes in [Benchmarks](#-benchmarks) / [`DEPLOYMENTS.md`](./DEPLOYMENTS.md) |
| ⑦ Live demo | `/employer` & `/employee` → **Agent panel** (`components/AgentPanel.tsx`) | Click a sample chip or type a sentence: the panel shows intent, confidence, tool steps, compliance table, settlement tx list, report preview + "Anchor on-chain" |
| ⑧ Architecture & benchmarks | this README | diagram below + [Benchmarks](#-benchmarks) (agent latency, gas) |

### Agent architecture

```mermaid
flowchart LR
  U["Employer / Employee<br/>natural language (zh / en)"] --> FE["Agent panel (Next.js)<br/>lib/agent.ts · agentRuntime.ts"]
  U --> CLI["agent/run-agent.mjs CLI"]
  FE --> RT["lib/agentRuntime.ts<br/>(browser: user wallet + @zama-fhe/sdk)"]
  CLI --> I["agent/src/intents.mjs<br/>rule-based NLU (zh / en)"]
  I --> P["agent/src/planner.mjs<br/>intent → tool plan"]
  P --> C["agent/src/chain.mjs<br/>viem + @zama-fhe/sdk (Node relayer)"]
  RT --> A
  C -->|"complianceFlags · canRun · settlement · report"| A["PayrollAgent.sol<br/>policy gateway + registry"]
  C -->|"executePayroll(employees, 'NL: …')"| A
  C -->|"recordAuditReport(keccak256(md), uri)"| A
  A -->|"onlyExecutor + paused / maxBatch / cooldown / allowlist"| A
  A -->|"paySalaryBatch(employees)"| CP["ConfidentialPayroll.sol v1.2<br/>ERC-7984 cUSDCMock"]
  CP -->|"FHE.ge + FHE.select (euint64)"| CP
  C -->|"decryptValues / decryptPublicValues (EIP-712 permit)"| R["Zama relayer · KMS · ACL"]
  CP --> R
  C --> AU["agent/src/audit.mjs<br/>NL audit report (zh / en)"]
  AU --> C
```

### Trust boundary — what the AI key can and cannot do

- The `executor` (`AGENT_PRIVATE_KEY`, `0x53F0…A8C6`) is a **hot key with two capabilities only**: `executePayroll` and `recordAuditReport`. It cannot set salaries, change policy, claim, or decrypt any ciphertext (it is not in any FHE ACL).
- The **owner** (employer, `0x53e5…b746`) can pause instantly (`setPolicy(maxBatch, cooldown, paused=true)`), rotate the key (`setExecutor`), restrict who may be paid (`setAllowlist` / `setUseAllowlist`) or revoke the agent on the payroll (`setAgent(agent,false)`).
- Hard ceilings in the contract: `HARD_MAX_BATCH = 10`, `MAX_COOLDOWN = 7 days`. Live policy: `maxBatch = 3`, `cooldown = 15 s`, `paused = false`, `useAllowlist = false`.
- Every automated run is recorded as `Settlement {executor, timestamp, employeeCount, memoHash, memo}` where `memo` is the original natural-language instruction (`"NL: …"`, truncated to 140 chars).
- Every anchored report is recorded as `Report {publisher, timestamp, reportHash, uri}`; the same hash cannot be anchored twice (`AlreadyRecorded`), and `reportHash == keccak256(file bytes)` (verified for report #1 and #2).
- No LLM API key is needed to run the demo: intent parsing is a deterministic zh/en rule engine (`agent/src/intents.mjs`), so results are reproducible and work offline.

### Try the agent (CLI)

```bash
cd ~/zama-payroll
export PATH="$HOME/.nvm/versions/node/v22.24.0/bin:$PATH"
npm run test:agent                  # 37 node --test cases

node agent/run-agent.mjs --summary
node agent/run-agent.mjs "查看公开合规标志"
node agent/run-agent.mjs "我的每期薪资是多少" --as employee
node agent/run-agent.mjs "我待领多少" --as employee
node agent/run-agent.mjs "pay the December salary for 0xB50E0D0f894dB6B20c535E745D49B3e377966930"   # → executePayroll
node agent/run-agent.mjs "生成审计报告" --anchor        # → recordAuditReport(keccak256(markdown))

NODE_USE_ENV_PROXY=1 npm run e2e:agent   # full on-chain agent e2e: 70 assertions, 5 settlements, 7 negative policy cases
npm run bench:agent                      # local benchmark (add `-- --onchain` for RPC + relayer timings)
```

- `--anchor` saves the anchored markdown to `agent/bench/audit-report-anchored-<reportId>.md`; its `keccak256` equals `PayrollAgent.report(reportId).reportHash`.
- `NODE_USE_ENV_PROXY=1` is required on this WSL for Node's built-in fetch to use the host proxy (relayer + RPC).

### Try the agent (in the live app)

Connect the wallet on BSC Testnet and open `/employer` (or `/employee`). The **AI Payroll Agent** card sits above the manual panel:

- Employer sample chips: `为所有员工发工资` / `查看公开合规标志` / `生成审计报告` (EN: `Run payroll for all employees` / `Check compliance flags` / `Generate audit report`) — or type a sentence containing addresses, e.g. `pay 0xB50E0D0f894dB6B20c535E745D49B3e377966930`, and the whole instruction is stored on-chain as the settlement `memo` (`NL: …`).
- Employee sample chips: `我的每期薪资是多少` / `我待领多少钱` / `我的工资条` (EN: `What is my salary per period?` / `How much can I claim?` / `Show my payslip`).
- Batches larger than `maxBatch` are split automatically; the runtime waits out `nextAvailableAt()` (cooldown) between batches and validates every address is a registered employee before sending.
- Employee portal: ask "我的每期薪资是多少 / 我待领多少 / 我累计领了多少 / 我的钱包余额" — decryption is done with the connected **employee** wallet (EIP-712 permit to the relayer), so the agent only ever sees what the caller is entitled to.

## 💱 Pay cadence (salary = amount per payroll run)

`ConfidentialPayroll` stores one encrypted `euint64` per employee (`_salary[employee]`), and that value means **how much is paid in one payroll run — the per-period salary**. The contract itself has **no calendar logic** and no per-period lock: every `paySalary` / `paySalaryBatch` call simply runs `FHE.ge(_pool, salary)` + `FHE.select` and, if the pool covers it, reserves `salary` from `_pool` into the employee's `claimable`. **The pay cadence is decided off-chain by whoever triggers the run** — the employer or the AI agent:

| Cadence | How to run it |
|---|---|
| **Monthly** | Set `salary` = monthly pay and trigger one run per month (employer clicks "Pay salary" / agent "Run payroll for all employees", or a monthly cron job calls the agent CLI). This is the cadence used in the 3-minute demo (3,000 cUSDC per period). |
| **Weekly** | Set `salary` = weekly pay and trigger one run per week (e.g. cron `executePayroll` every Monday). Nothing in the contract changes. |
| **Bi-weekly / semi-monthly** | Same: set the per-period amount and trigger twice a month. |
| **Mixed cadences** (e.g. monthly staff + weekly contractors in one contract) | Run separate batches per cadence — `paySalaryBatch(monthlyList)` on the 1st and `paySalaryBatch(weeklyList)` every Monday (the agent's `executePayroll(employees, memo)` works the same way). |

**Agent policy is the only time-related guard.** `PayrollAgent` has a **global** `cooldown` (minimum interval between any two agent-driven settlements; `MAX_COOLDOWN = 7 days`, live deployment 15 s), plus `maxBatch` and an optional allowlist. It is a safety throttle, not a pay schedule:
- Even at the maximum allowed cooldown (7 days), a monthly run (≈30 days apart) is never blocked. Keeping the live value at 15 s leaves room for weekly / manual batches.
- When several cadences share one contract, keep `cooldown` small (e.g. 15 s – 1 h) so a weekly agent batch is not blocked by the monthly batch's timer; schedule the actual dates off-chain (cron).
- The cooldown is **global** (`lastRunAt`), not per employee. `lastPaidAt[employee]` is written in `executePayroll` for reference only and is **not enforced**.

**What is intentionally NOT enforced on-chain today (honest limitations):**
- There is no per-employee `payPeriod` / "already paid this period" check in `ConfidentialPayroll`: the employer can trigger two runs in the same period (the agent path is bounded by the global cooldown). The period is an operational convention, not a contract invariant.
- `publishLastPayResult(employee)` publishes only the outcome of the **most recent** run.
- Audit reports label the value simply as `salary` / 每期薪资 — it is always per period.

> Roadmap (not deployed): adding `setPayPeriod(employee, seconds)` + a `lastPaidAt` / `payPeriod` gate in the contract would make cadence enforceable on-chain. v1.2 intentionally stays unchanged for this hackathon submission; the frontend, agent and docs now consistently say **"Salary per period / 每期薪资"**.

## 🏗 Architecture

```
Employer / Employee (natural language)
  ├─ agent/run-agent.mjs  (Node 22 CLI)                    ─┐
  └─ Next.js Agent panel  (frontend/src/components/AgentPanel.tsx)
         │                                                  │
         ▼                                                  ▼
   intents.mjs → planner.mjs → chain.mjs  ◄────────►  PayrollAgent.sol  (policy gateway + settlement/report registry)
         │                                                  │ onlyExecutor + paused / maxBatch / cooldown / allowlist
         │                                                  ▼
         │                                        ConfidentialPayroll.sol v1.2  (FHE payroll, protocolId 10001)
         │                                                  │
         │                                                  ├─ cUSDCMock (ERC-7984 confidential USDC, 0xbD87…9e78)
         │                                                  └─ Zama relayer / coprocessor / KMS / ACL (BSC Testnet)
         └─ audit.mjs (NL audit report) → recordAuditReport(keccak256(md), uri)
```

```
User wallet (MetaMask, BSC Testnet 97)
  └─ Next.js frontend  frontend/
       ├─ @zama-fhe/sdk : encrypt (ciphertext + ZK proof in a Web Worker)
       │                   decryptValues (user decryption with relayer & EIP-712 permit)
       │                   viem reads/writes to Payroll / PayrollAgent / cUSDCMock / USDCMock
       ├─ ConfidentialPayroll.sol (extends ZamaBscConfig, protocolId 10001)
       ├─ PayrollAgent.sol (policy gateway + settlement & audit-report registry)
       ├─ cUSDCMock (Zama official ERC-7984 confidential USDC, 0xbD87…9e78)
       └─ Zama relayer / coprocessor / KMS / ACL (BSC Testnet)
```

| Path | Description |
|---|---|
| `src/ConfidentialPayroll.sol` | Contract **v1.2**: real ERC-7984 settlement, encrypted comparison payroll, batch payroll, selective disclosure, public compliance flag, agent registry (`setAgent` / `isAgent`), enumerable `employees()` |
| `src/PayrollAgent.sol` | Agent policy gateway: `executePayroll`, `recordAuditReport`, `complianceFlags`, `canRun`, `nextAvailableAt`, `settlement(id)` / `report(id)`; owner-only `setExecutor` / `setPolicy` / `setAllowlist` / `setUseAllowlist` |
| `src/IConfidentialToken.sol` | Minimal ERC-7984 interface (`confidentialBalanceOf`, `confidentialTransfer`, `confidentialTransferFrom`, `isOperator`, `setOperator`) |
| `agent/` | Node 22 natural-language agent: `src/intents.mjs` (zh/en rule NLU), `src/planner.mjs`, `src/chain.mjs` (viem + `@zama-fhe/sdk`), `src/audit.mjs`, `src/format.mjs`, CLI `run-agent.mjs`, `test/*.test.mjs` (37 tests), `bench/bench.mjs` |
| `test/ConfidentialPayroll.t.sol` | 31 Foundry tests (real ERC-7984 mock settlement, FHE compare/select, claim guard, disclosure, compliance flag, agent role) |
| `test/PayrollAgent.t.sol` | 16 Foundry tests (policy limits, cooldown, allowlist, ownership, settlement/report records) — `forge test` total **48 passed** |
| `test/mocks/MockConfidentialToken.sol` | Minimal ERC-7984 mock token for unit tests (mirrors OZ ERC7984 transfer/ACL semantics) |
| `script/Deploy.s.sol` | Deploy script — deploys `ConfidentialPayroll(cUSDCMock)` + `PayrollAgent(payroll, executor, maxBatch, cooldown)` and calls `payroll.setAgent(agent, true)` |
| `e2e/confidential-e2e.mjs` | Live on-chain encrypted end-to-end run (mint → wrap → operator → fund → set salary → pay → disclose → claim → second claim rejected → batch pay) |
| `e2e/agent-e2e.mjs` | Live on-chain agent e2e (70 assertions): compliance flags + public decrypt, 7 negative policy cases, 5 automated settlements, insufficient-pool path, top-up, claim, `recordAuditReport` |
| `frontend/` | Next.js 15 App Router + TypeScript + viem + `@zama-fhe/sdk`; static export (`output: "export"`) deployed to Cloudflare Workers via `frontend/wrangler.jsonc`; `lib/agent.ts`, `lib/agentRuntime.ts`, `components/AgentPanel.tsx` power the in-app agent |
| `DEPLOYMENTS.md` | Deployment record on BSC Testnet + e2e transaction hash tables (EN) / [`DEPLOYMENTS.zh-CN.md`](./DEPLOYMENTS.zh-CN.md) (中文) |

## 📡 Deployment (BSC Testnet, chainId 97)

| Item | Value |
|---|---|
| **ConfidentialPayroll v1.2** (current) | `0xe0387af326B30204e280f8EAc35337E0878E491d` |
| Deploy tx (ConfidentialPayroll) | `0x73578cceecc7bfc608f7bebf09d5356e76b7d34c7ab3c4045398c99232c86554` (block 150116510) |
| **PayrollAgent** (current) | `0x5345e8082E50081D023661212fA24f2142e71cAd` |
| Deploy tx (PayrollAgent) | `0x86a3b6f7c9da505e230384a2ccbf2710dc317a99244fb7e8083d09e10632f20a` (block 150116510) |
| `payroll.setAgent(agent, true)` tx | `0x23faa4cb1814fd8cf97b3459e5b6c18b3117c9fe749b226836d046c037660436` (block 150116510) |
| Agent executor (hot key) | `0x53F036C270BeaD1A95A0abdFE352963Af6E1A8C6` |
| Agent policy | `paused=false`, `maxBatch=3`, `cooldown=15 s`, `useAllowlist=false` |
| Settlement token cUSDCMock (ERC-7984) | `0xbD875FBC6048461f703691793049Da082CeF9e78` |
| Underlying USDCMock (ERC-20, 6 decimals, public mint) | `0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC` |
| Employer / deployer / agent owner | `0x53e5029aB31A67FbBB9EF025b09C6288e9C1b746` |
| Demo employee | `0xeddab3AfB159F7dCFC8eCAa949Aa8E5784CD5d44` |
| Demo auditor | `0x227a462F0ed0e5DcD3e546bfDc5C315d493AB67b` |
| Deprecated (do not use) | v1.1 `0xFE951C7f57f16425981be6E72872215ef5c50ca9`, v1 `0xD4bFde8c0a086239760328548dD41E4bA9D5C7fB` |

Full list of transactions (deployments + e2e + agent settlements + report anchors) is in [`DEPLOYMENTS.md`](./DEPLOYMENTS.md).

## 📊 Benchmarks

Measured on 2026-12-23 (Node v22.24.0, WSL2, BSC Testnet public RPC + Zama relayer). Raw data: [`agent/bench/bench-result.json`](./agent/bench/bench-result.json), [`agent/bench/agent-e2e-result.json`](./agent/bench/agent-e2e-result.json).

**Local (no network) — `npm run bench:agent`**

| Stage | Iterations | avg | p50 | p95 | max |
|---|---:|---:|---:|---:|---:|
| Intent parsing, zh/en (`parseIntent`) | 2000 | 0.006 ms | 0.004 ms | 0.008 ms | 0.95 ms |
| Plan build (`planFromMessage`) | 20 | 0.014 ms | 0.003 ms | 0.197 ms | 0.197 ms |
| NL audit report (20 employees × 10 settlements) | 500 | 0.036 ms | 0.026 ms | 0.070 ms | 0.82 ms |

**On-chain reads (BSC Testnet RPC + Zama relayer) — `npm run bench:agent -- --onchain`**

| Call | n | avg | p50 | p95 |
|---|---:|---:|---:|---:|
| `ConfidentialPayroll.employees()` RPC read | 5 | 403 ms | 307 ms | 572 ms |
| Compliance scan (4 employees: flag read + public decrypt) | 3 | 6.91 s | 2.52 s | 16.32 s |
| Treasury decrypt (pool + `tokenBalance`) | 3 | 3.89 s | 0.95 s | 9.79 s |

> The first round of each relayer call includes a cold start (hence max ≈ 16 s); steady-state p50 is ~2.5 s for a 4-employee compliance scan and ~0.95 s for a treasury decrypt.

**Automated settlements (agent → `PayrollAgent.executePayroll` → `paySalaryBatch`)**

| Metric | n | avg | p50 | p95 | max |
|---|---:|---:|---:|---:|---:|
| Agent latency (submit → mined), ms | 5 | 2283 | 2261 | 2567 | 2567 |
| `gasUsed` per settlement (1–2 employees) | 5 | 664,211 | 572,810 | 889,647 | 889,647 |
| Cost per settlement @ 0.12 gwei (tBNB) | 5 | 0.0000797 | 0.0000687 | 0.0001068 | 0.0001068 |

Total cost of the 5 e2e settlements: **0.00039852684 tBNB**. CLI runs: settlement #5 failed path (insufficient pool) `0x79c62f5696b5b735face203b96b5f3deaab1a1ac2f7610248148e3c1df14638e` (gas 570,359, latency 2221 ms) and settlement #6 success (`0xd4d1cb00c3e2722943c52a2be1b32d851094e558649aa1dedda4ce895bff4cda`, gas 570,431, latency 2164 ms, block 150118806).

| Settlement | Employees | Tx hash | Block | gasUsed | Latency |
|---:|---:|---|---:|---:|---:|
| #0 | 1 (employee) | `0xf904dcd1ac5ccda3d077a6ac8ea18a13ee336307fed424c49b0f79d3ec9fac0c` | 150117595 | 572,810 | 1872 ms |
| #1 | 2 (bob, carol) | `0xda3b8756164a4f903498743c7bfcd450fa6e2380ac2e078bda12aa7d13e86bc3` | 150117641 | 845,220 | 2261 ms |
| #2 | 1 (dave — pool insufficient → paid 0) | `0x06f7711c573d8d9dc1b16560501355f1d828df73f7ca7570afc0fd9620b43049` | 150117706 | 511,011 | 2154 ms |
| #3 | 2 (employee, bob — after top-up) | `0xded8e4746fb5eccc16f7b5424330b6bdbb2e7779600fee84c6ca8591389bfbe6` | 150117759 | 889,647 | 2567 ms |
| #4 | 1 (employee — retry) | `0x4a6c9a19a42dd8012c59461ded77d1d12bccdf4584e579044dc7b5a8cfa1e825` | 150117842 | 502,369 | 2562 ms |

Audit reports anchored on-chain: report #0 `0x9e9f5a2ed3ad0ea6eb9e7e137edaac00e755873374592d785d7236910be2b3ff`, report #1 `0x73f0bf890811923209deabf68f91f9216c5c86c6258dcbf14c7eaf9e05032c1e` (hash `0x20c2bc12…fe16`), report #2 `0xb736b3a68972768f23b0d2882128944d40ca29b0111ed0b30e1a8dcd9dd7989a` (hash `0x6c3fb7ee…39eb`); for #1 and #2 the local markdown's `keccak256` equals the on-chain `reportHash`.

## 🚀 Run Locally

### 0) Prerequisites
- WSL2 Ubuntu + Foundry (`forge` / `cast`)
- Node.js 22+
- MetaMask with **BNB Smart Chain Testnet (chainId 97)** and test tBNB: <https://www.bnbchain.org/en/testnet-faucet>

### 1) Contract tests
```bash
cd zama-payroll
forge test
# ConfidentialPayrollTest: 31 passed ; PayrollAgentTest: 16 passed ; CounterTest: 1 passed
# → 48 tests passed, 0 failed
```

### 2) Deploy (optional — already deployed)
```bash
# .env: PRIVATE_KEY, BSC_TESTNET_RPC, AGENT_PRIVATE_KEY / AGENT_EXECUTOR_ADDRESS; optional AGENT_MAX_BATCH, AGENT_COOLDOWN, CUSDCMOCK_ADDRESS
forge script script/Deploy.s.sol:Deploy \
  --rpc-url $BSC_TESTNET_RPC --broadcast --legacy --gas-price 1000000000
```
The script deploys `ConfidentialPayroll(cUSDCMock)` + `PayrollAgent(payroll, executor, maxBatch, cooldown)` and then registers the agent with `payroll.setAgent(agent, true)`. Defaults: `AGENT_EXECUTOR_ADDRESS = deployer`, `AGENT_MAX_BATCH = 5`, `AGENT_COOLDOWN = 60` (the live deployment was set to `maxBatch = 3`, `cooldown = 15` afterwards via `setPolicy`).

### 3) Agent tests & benchmarks (optional)
```bash
cd zama-payroll
npm run test:agent                  # 37 node --test cases
npm run bench:agent                 # local timings → agent/bench/bench-result.json
NODE_USE_ENV_PROXY=1 npm run bench:agent -- --onchain   # + RPC / relayer timings
```

### 4) Live encrypted e2e (optional)
```bash
cd zama-payroll
NODE_USE_ENV_PROXY=1 npm run e2e        # classic payroll e2e (40 assertions)
NODE_USE_ENV_PROXY=1 npm run e2e:agent  # agent e2e (70 assertions, 5 automated settlements)
```
> Node's built-in fetch ignores `HTTP_PROXY`; set `NODE_USE_ENV_PROXY=1` (this machine's WSL mirrored networking reaches the host proxy at `127.0.0.1:7890`).
> The scripts assume a **fresh** contract. The deployed contract already holds state, so rerunning them against it fails the first assertion — deploy a new contract (update `CONTRACT_ADDRESS` / `AGENT_ADDRESS` in `.env`) or adjust the assertions.

### 5) Frontend (static export)
```bash
cd zama-payroll/frontend
npm install
npm run build                           # static export → frontend/out/
python3 -m http.server 3080 -d out      # or: npx serve out -l 3080
```
Open <http://localhost:3080>. (`next start` is not used: `next.config.ts` sets `output: "export"`, since every page is a client component.)
Optional overrides in `frontend/.env.local` (defaults already point at v1.2): `NEXT_PUBLIC_CONTRACT_ADDRESS`, `NEXT_PUBLIC_AGENT_ADDRESS`, `NEXT_PUBLIC_CUSDCMOCK_ADDRESS`, `NEXT_PUBLIC_USDCMOCK_ADDRESS`, `NEXT_PUBLIC_BSC_TESTNET_RPC` — see `frontend/.env.example`.

### 6) Deploy to Cloudflare Workers (static assets)
```bash
cd zama-payroll/frontend
npx wrangler login                      # once
npm run build
npx wrangler deploy                     # uses wrangler.jsonc, uploads ./out as Workers static assets
# → https://confidential-payroll.jackbean2134.workers.dev
```
`wrangler.jsonc` defines the worker `confidential-payroll` with `assets.directory = ./out` and `html_handling = auto-trailing-slash` (so `/employer` serves `employer.html`). If you deploy under your own Cloudflare account, change `name` (and optionally add a custom domain route).

> Mainland China note: `*.workers.dev` is often unreachable without a proxy; bind a custom domain in Cloudflare if you need direct access from there.

## 🧪 Walkthrough (switch between 3 wallets)

0. **AI Agent (any wallet, or CLI)**: on `/employer` the **AI Payroll Agent** card accepts natural language — e.g. "查看公开合规标志" → compliance table from `PayrollAgent.complianceFlags`; "Run December payroll for 0xB50E…6930" → `executePayroll` → one settlement row with a BscScan link; "生成审计报告" → markdown report + **Anchor on-chain** → `recordAuditReport`. On `/employee` the same card answers "我的每期薪资是多少 / 我待领多少" using the employee wallet's decryption permit.
1. **Employer** (`PRIVATE_KEY` → `0x53e5…b746`): connect wallet on BSC Testnet → Step 1 "Prepare 20000 cUSDC & approve payroll" (runs USDCMock.mint → approve → cUSDCMock.wrap → cUSDCMock.setOperator as needed; each step is skipped if already satisfied) → optionally "Decrypt my cUSDC balance" → Step 2 "Encrypt & fund 10000" → optionally decrypt the unallocated pool / `tokenBalance()` (contract's actual custody) → Step 3 set per-period salary (encrypted, e.g. 3000) → "Pay salary" → optionally "Publish last pay result" (**this is the flag the agent can read**) → Step 4 "Set auditor" → "Disclose pool to auditor".
2. **Employee** (`EMPLOYEE_PRIVATE_KEY` → `0xedda…5d44`): decrypt salary / claimable / cumulative withdrawn / wallet cUSDC balance → "Disclose current salary snapshot to party" → "Claim all claimable salary" (the contract transfers real cUSDC; click "Decrypt wallet balance" to verify) → clicking claim again is rejected by `NothingToClaim()`.
3. **Auditor** (`AUDITOR_PRIVATE_KEY` → `0x227a…B67b`): before disclosure, decrypting employee salary is rejected by the relayer with `NotEntitled` (ACL); after disclosure, the salary snapshot and the funded pool snapshot can be decrypted.

## 🔒 Privacy Model

- **On-chain storage:** only `euint64` / `ebool` handles (bytes32). No plaintext amounts; cUSDCMock balances and transfer amounts are encrypted as well.
- **ACL (`FHE.allow`):**
  - `salary` → contract, employer, employee
  - `claimable` → contract, employee, employer
  - `withdrawn` → contract, employee
  - `_pool` → contract, employer
  - `lastPaySuccess` → contract, employer (publicly decryptable only after `publishLastPayResult`)
  - `tokenBalance()` (contract's cUSDCMock balance handle) → contract, employer
  - **Nothing is granted to the agent executor.** The AI agent can only read public data (employee list, policy, settlements, reports, `isLastPayResultPublic` flags) and boolean pay outcomes that the employer explicitly published.
- **User decryption:** the frontend sends an EIP-712 permit + handle to the Zama relayer; the relayer checks the ACL and returns the plaintext (off-chain, no transaction).
- **Snapshots, not subscriptions:** `discloseTo` / `disclosePoolToAuditor` grant access only to the handles that exist at that moment; new handles created by later pay / claim / fund operations must be disclosed again.
- **Test keys** are only used for testnet demos and live in `.env` (gitignored — never commit it).

### Privacy matrix — what stays encrypted & who can decrypt

| Data | On-chain form | Encrypted? | Who can decrypt |
|---|---|---|---|
| Per-period salary `_salary[employee]` | `euint64` handle | **Yes** | contract logic, employer, employee |
| Payroll pool `_pool` | `euint64` handle | **Yes** | contract, employer; auditor only after `disclosePoolToAuditor` |
| Claimable `_claimable[employee]` | `euint64` handle | **Yes** | contract, employee, employer; a counterparty only after the employee calls `discloseTo` |
| Cumulative withdrawn `_withdrawn[employee]` | `euint64` handle | **Yes** | contract, employee; a counterparty only after `discloseTo` |
| Last pay success `_lastPaySuccess[employee]` | `ebool` handle | **Yes** by default | contract, employer; **public** only after `publishLastPayResult` |
| cUSDC wallet/contract balances & transfer amounts | ERC-7984 encrypted state | **Yes** | token holder via Zama relayer ACL; ACL-authorized parties only |
| Employee roster / wallet addresses | `address[]` | No (public) | anyone |
| Agent policy, settlements, report hashes/URIs, executor address | plaintext events/getters | No (public by design) | anyone |
| Disclosed salary/withdrawn snapshot | same ciphertext handles + ACL to counterparty | Still ciphertext; access expanded | designated auditor/lender + previously authorized parties; **cannot be un-disclosed later** |
| Funding / approve / payroll / claim transactions | tx metadata | No (public) | anyone (sender, gas payer, timestamp, call type) |

### Threat model & known limitations (honest version)

- **Outsider / chain analyst:** sees wallet addresses, roster, timestamps, batch sizes and call types, but cannot decrypt salary, pool, claimable or withdrawn amounts.
- **AI agent executor (hot key):** not in any FHE ACL. Even if the key leaks, the attacker can only call `executePayroll` within policy (registered employees, `maxBatch`, cooldown, funded pool) or anchor a report hash — cannot change salaries, claim, unpause the agent or decrypt. The employer can pause agent settlements via `setPolicy(maxBatch, cooldown, true)` and revoke with `setExecutor` / `setAgent(agent, false)`.
- **Employee:** can decrypt only their own values and choose to disclose a snapshot; cannot claim more than `claimable`, and a second claim reverts `NothingToClaim()`.
- **Auditor / lender:** can decrypt only the snapshots explicitly disclosed to them; later pay/claim/fund operations create new handles that must be disclosed again. Existing snapshots cannot be revoked on-chain.
- **Employer (admin):** trusted for salary setup, funding, paying, setting auditor and agent policy. The contract has a single employer admin, **no global pause and no upgrade mechanism** (documented as a mainnet gap).
- **Relayer / Zama threshold KMS:** user decryption relies on Zama Protocol's decryption service; the app stores no plaintext salary on any backend. This demo trusts the Zama relayer and BSC testnet.
- **Metadata leakage:** transaction timing/frequency, employee roster and public compliance flags can reveal headcount and payroll schedule even though amounts are encrypted. Production design should batch runs and minimise on-chain metadata.

### Mainnet readiness

**Already in place:** live BSC Testnet deployment, real ERC-7984 `cUSDCMock` transfers, Cloudflare-hosted static frontend, 48 Foundry tests (31 payroll + 16 agent + 1 scaffold), 37 Agent tests, benchmarked Agent settlements (7 automated settlements, 3 anchored audit reports, ~570k gas / ~2.1s latency per settlement), bilingual docs, 3-minute demo video and X thread.

**Gaps before real money (roadmap):**
1. **Audit & hardening** — external audit of FHEVM contracts and agent policy; formal threat model review; fuzz/invariant tests for batch and large-value cases.
2. **Production token** — replace `USDCMock` / `cUSDCMock` test token with a production ERC-7984 confidential stablecoin; verify mainnet addresses and liquidity/off-ramp.
3. **Key management & governance** — move employer and agent keys into multisig / HSM / KMS; add role separation, two-step admin transfer and an emergency pause plan for the core contract.
4. **Privacy hardening** — reduce metadata leakage (fixed batch sizes, scheduled runs, avoid unnecessary public flags), document compliance boundaries and disclosure policy.
5. **Ops & UX** — payroll event indexer, monitoring/alerts, employee onboarding/offboarding, fiat reporting, clearer errors and mobile flows.

**Mainnet path:** audit fixes → staging on BSC Testnet with production token → capped pilot with allowlisted employers → mainnet beta behind multisig + monitoring → scale.

## ✅ Verification — click-through evidence

**For reviewers:** [`JUDGES.md`](./JUDGES.md) is a 3-minute click-through path with BscScan links, local commands and the exact evidence for each claim.

| What to verify | Evidence | Link / command |
|---|---|---|
| Live deployment | `ConfidentialPayroll v1.2`, `PayrollAgent` and `cUSDCMock` on BSC Testnet (chainId 97) | [Payroll](https://testnet.bscscan.com/address/0xe0387af326B30204e280f8EAc35337E0878E491d) · [Agent](https://testnet.bscscan.com/address/0x5345e8082E50081D023661212fA24f2142e71cAd) · [cUSDCMock](https://testnet.bscscan.com/address/0xbD875FBC6048461f703691793049Da082CeF9e78) |
| Real ERC-7984 settlement | Agent-triggered settlement #6 — block 150118806, gas 570,431 (`executePayroll` → `paySalaryBatch`, memo starts `NL:`) | [tx](https://testnet.bscscan.com/tx/0xd4d1cb00c3e2722943c52a2be1b32d851094e558649aa1dedda4ce895bff4cda) |
| Real confidential claim | `claim()` → `cUSDCMock.confidentialTransfer` in the v1.2 e2e run (9,000 cUSDC, block 150117893) | [tx](https://testnet.bscscan.com/tx/0x973eecd05acaf966b2da3035eec70886a576ebe7f09a6aa5424812b9bfcc0dec) |
| Anchored AI audit report #2 | `recordAuditReport` tx; `reportHash = 0x6c3fb7eec7fda97a053b3fd705e59519f4c05d21ce6df061488b8487c5a539eb` equals `keccak256` of the saved markdown | [tx](https://testnet.bscscan.com/tx/0xb736b3a68972768f23b0d2882128944d40ca29b0111ed0b30e1a8dcd9dd7989a) · [report file](./agent/bench/audit-report-anchored-2.md) |
| Tests & agent e2e | `forge test` → **48 passed** (31 payroll + 16 agent + 1 scaffold); `npm run test:agent` → **37 passed**; recorded e2e → **70 assertions**, 5 settlements, 7 negative policy checks | `forge test` · `npm run test:agent` · [`agent-e2e-result.json`](./agent/bench/agent-e2e-result.json) |
| Privacy model | `euint64` handles + `FHE.ge` / `FHE.select` + ACL; the agent executor is not in any FHE ACL | [`ConfidentialPayroll.sol`](./src/ConfidentialPayroll.sol) · [Privacy matrix](#privacy-matrix--what-stays-encrypted--who-can-decrypt) |

Verify the anchored report hash locally (no RPC needed):

```bash
cat agent/bench/audit-report-anchored-2.md | cast keccak
# 0x6c3fb7eec7fda97a053b3fd705e59519f4c05d21ce6df061488b8487c5a539eb
```

Full transaction history: [`DEPLOYMENTS.md`](./DEPLOYMENTS.md). Intentional limitations and known gaps are documented in the sections above.

## ❓ FAQ

**Q: How are amounts represented?**
cUSDCMock / USDCMock have 6 decimals. On-chain `euint64` stores base units (3000 cUSDC = `3000 * 10^6`). The UI accepts human-readable cUSDC (up to 6 decimals), encrypts `parseTokenAmount(value)` (× 10⁶), and renders decrypted values with `formatTokenAmount`.

**Q: Why do I need "Prepare 20000 cUSDC & approve payroll" before funding?**
`fund()` calls `cUSDCMock.confidentialTransferFrom(employer → payroll)`, which requires (1) the employer actually holds cUSDC (mint test `USDCMock` → `approve` → `cUSDCMock.wrap`) and (2) the employer has called `cUSDCMock.setOperator(payroll, uint48.max)`. Otherwise the contract reverts with `NotTokenOperator()`. The button skips steps already satisfied on-chain.

**Q: Why doesn't the employee's wallet receive cUSDC immediately after payday?**
`paySalary` only **reserves** the amount: it moves the encrypted salary from `_pool` to the employee's `claimable` (and sets `lastPaySuccess`), while the contract keeps custody of the cUSDC. When the employee calls `claim()`, the contract executes a real `cUSDCMock.confidentialTransfer` to the employee. This guarantees the pool can never pay out more than it holds.

**Q: Does the contract only support monthly salaries? What about a company that pays weekly?**
No. `salary` is the **amount paid per payroll run** (the per-period salary); the contract has no calendar logic at all. Weekly, bi-weekly, semi-monthly and monthly payroll all use the same `setEmployeeSalary` + pay flow — only the amount and who triggers the run (employer or agent) differ. Mixed cadences (e.g. monthly staff + weekly contractors in one contract) are handled with separate batches. Full details, the agent cooldown semantics and the honest limitations are in **Pay cadence** above.

**Q: After claiming, "cumulative withdrawn" shows 6000 although the per-period salary is 3000?**
`withdrawn` (已领累计) is the running total of all `claim()` calls, not the amount of a single claim (e.g. two payroll runs of 3,000 each). The "claimable" figure is what this claim pays out and is reset to zero by `claim()`. The UI first decrypts the amount being claimed and shows "This claim = X; cumulative withdrawn = Y (sum of all claims)".

**Q: What happens if I call claim twice?**
Contract v1.2 checks whether the `claimable` handle is initialized at the start of `claim()`; if not (never paid, or already claimed — the handle was reset to zero) it reverts with `NothingToClaim()`. e2e step 6 verifies the second claim is rejected and no extra cUSDC is transferred.

**Q: Does the AI agent need the employer's key or an LLM API key?**
No to both. The agent runs on its own hot key (`AGENT_PRIVATE_KEY` = `executor`) that can only call `executePayroll` and `recordAuditReport`; the employer key never leaves `.env` / the browser. Intent parsing is a deterministic zh/en rule engine (`agent/src/intents.mjs`), so no LLM API key is needed and the demo is reproducible offline.

**Q: Can the agent read salaries or the pool?**
No. The executor is not in any FHE ACL. It can read the employee list, the agent policy, settlements, report anchors and the **public** compliance flags (`isLastPayResultPublic` → public bool). Employee payslip queries are decrypted with the **employee's own** wallet key (CLI `--as employee` or the employee portal), not with the agent key.

**Q: What is the worst case if the agent key leaks?**
The attacker could call `executePayroll` within policy (only registered employees, ≤ `maxBatch` per run, cooldown enforced, and only while the pool has funds) or anchor a report hash. They cannot change salaries, withdraw, unpause, or read ciphertexts. The owner can stop everything with `setPolicy(maxBatch, cooldown, true)` and revoke with `setExecutor(newKey)` / `payroll.setAgent(agent, false)`.

**Q: How do I verify an anchored audit report?**
`PayrollAgent.report(id)` returns `{publisher, timestamp, reportHash, uri}`. Hash the saved markdown (`keccak256` of the exact file bytes, e.g. `cast keccak "$(cat agent/bench/audit-report-anchored-2.md)"` or `openssl dgst`-equivalent in Node) and compare with `reportHash`; `uri` is `agent://audit-report/<timestamp>` for CLI `--anchor` runs (e.g. `agent://audit-report/1798014061583` for report #2) and `agent://report/agent-e2e-001` in the e2e script.

**Q: How do I do a completely clean demo?**
The contract has no reset function. Deploy a new instance with `forge script script/Deploy.s.sol:Deploy --broadcast --legacy --gas-price 1000000000`, set `NEXT_PUBLIC_CONTRACT_ADDRESS=<new address>` and `NEXT_PUBLIC_AGENT_ADDRESS=<new agent>` in `frontend/.env.local`, update `CONTRACT_ADDRESS` / `AGENT_ADDRESS` in `.env`, then rebuild and restart the frontend.

## 📄 License

MIT — see [`LICENSE`](./LICENSE).
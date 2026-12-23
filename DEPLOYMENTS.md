# Deployment Record (BSC Testnet)

## ConfidentialPayroll v1.2 + PayrollAgent (current live version — AI Agent layer)

| Item | Value |
|---|---|
| Network | BNB Smart Chain Testnet (chainId 97) |
| ConfidentialPayroll v1.2 | `0xe0387af326B30204e280f8EAc35337E0878E491d` |
| Deploy tx (ConfidentialPayroll) | `0x73578cceecc7bfc608f7bebf09d5356e76b7d34c7ab3c4045398c99232c86554` |
| PayrollAgent | `0x5345e8082E50081D023661212fA24f2142e71cAd` |
| Deploy tx (PayrollAgent) | `0x86a3b6f7c9da505e230384a2ccbf2710dc317a99244fb7e8083d09e10632f20a` |
| `payroll.setAgent(agent, true)` tx | `0x23faa4cb1814fd8cf97b3459e5b6c18b3117c9fe749b226836d046c037660436` |
| Block (all three) | 150116510 |
| Deployer / employer / agent owner | `0x53e5029aB31A67FbBB9EF025b09C6288e9C1b746` |
| Agent executor (hot key, `AGENT_PRIVATE_KEY`) | `0x53F036C270BeaD1A95A0abdFE352963Af6E1A8C6` |
| Agent policy (live) | `paused=false`, `maxBatch=3`, `cooldown=15 s`, `useAllowlist=false` |
| Settlement token | cUSDCMock (ERC-7984) `0xbD875FBC6048461f703691793049Da082CeF9e78` |
| Underlying token | USDCMock (ERC-20, public mint, 6 decimals) `0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC` |
| Zama protocolId | 10001 (BSC Testnet) |
| Explorer | https://testnet.bscscan.com/address/0xe0387af326B30204e280f8EAc35337E0878E491d · https://testnet.bscscan.com/address/0x5345e8082E50081D023661212fA24f2142e71cAd |

> Historical versions (deprecated, archived for reference only):
> - v1.1 (real ERC-7984 cUSDCMock settlement, no agent layer) `0xFE951C7f57f16425981be6E72872215ef5c50ca9` (deploy tx `0xab4f5165…7fd6`, block 150110245) — section below kept as history
> - v1 (the pool was just an encrypted counter, no real token) `0xD4bFde8c0a086239760328548dD41E4bA9D5C7fB` (deploy tx `0x4c37712b…5adef`, block 150070721)
> - Three intermediate contracts from the v1.1 debugging runs: `0xB42013Ef…3FD5`, `0xbC6DbFda…dF7A`, `0xB5E171A5…3b07` (used only while debugging the e2e script)
> - Intermediate v1.2 deployment tried before the final one — always refer to `0xe038…491d` + `0x5345…1cAd`

### What changed in v1.2

1. `setAgent(address agent, bool allowed)` / `isAgent(address)`: the employer registers the `PayrollAgent` contract as a payroll agent; `paySalaryBatch` is now guarded by `onlyEmployerOrAgent` (owner or a registered agent). Revocable at any time.
2. `employees()` / `employeeAt(uint256)` / `employeesCount`: enumerable employee registry so the agent can discover who to scan / pay without an off-chain index.
3. New `src/PayrollAgent.sol` — the AI agent policy gateway + settlement/report registry:
   - owner (`immutable`, = employer) manages `executor`, `maxBatch`, `cooldown`, `paused`, `useAllowlist` / `allowlist`;
   - `executePayroll(address[] employees, string memo)` (`onlyExecutor`): reverts `AgentPaused` / `EmptyBatch` / `BatchTooLarge` (maxBatch, hard cap `HARD_MAX_BATCH = 10`) / `CooldownActive(availableAt)` / `EmployeeNotAllowed(e)`; CEI: writes `Settlement {executor, timestamp, employeeCount, memoHash, memo}`, `lastPaidAt[e]`, then calls `ConfidentialPayroll.paySalaryBatch(employees)`; emits `SettlementExecuted`;
   - `recordAuditReport(bytes32 reportHash, string uri)` (`onlyExecutor`): rejects zero hash (`EmptyReportHash`) and duplicates (`AlreadyRecorded`), stores `Report {publisher, timestamp, reportHash, uri}`, emits `AuditReportAnchored`;
   - views for the agent: `canRun(batchSize) → (ok, reasonSelector)`, `nextAvailableAt()`, `complianceFlags(address[])`, `settlement(id)`, `report(id)`; `MAX_COOLDOWN = 7 days`.
4. Tests: `forge test` → **48 passed** (31 `ConfidentialPayrollTest` + 16 `PayrollAgentTest` + 1 `CounterTest`); `npm run test:agent` → **35 passed** (`node --test agent/test/*.test.mjs`).
5. Frontend (static export) updated to v1.2 + agent: `lib/contract.ts` (new addresses, `AGENT_ABI`, v1.2 functions), `lib/agent.ts` (TS port of intents/planner/audit), `lib/agentRuntime.ts` (read policy, compliance scan, settlements/reports, treasury decrypt, payroll via agent with auto-batching + cooldown wait, employee snapshot), `components/AgentPanel.tsx` (conversational panel for employer & employee portals), `globals.css` (agent styles), rebuilt and redeployed to Cloudflare Workers (Version ID `a2d081df-3a40-49ca-b59c-181046265df9`).

### Agent e2e on BSC Testnet (`e2e/agent-e2e.mjs` — 70 assertions)

- Run: `NODE_USE_ENV_PROXY=1 npm run e2e:agent` (result JSON: `agent/bench/agent-e2e-result.json`)
- Identities: employer `0x53e5…b746` · employee `0xedda…5d44` · auditor `0x227a…B67b` · agent executor `0x53F0…A8C6`
- New employees created by the script: carol `0xB50E0D0f894dB6B20c535E745D49B3e377966930` (salary 1000), dave `0x70e3b2BE44490AD489467047f06FE9eF77090517` (salary 1,000,000 → always insufficient)
- Setup txs: executor gas 0.08 tBNB `0x65e7794d104d3a78dfee4e9b0e1ee9936f127379499bddbb21f9484ddbe9a91f`, fund 9000 cUSDC `0x9a25415ef2e6029cae52edea80fc0687c1eb72ec7dca0c65617203364da504be`, setEmployeeSalary(carol) `0x5687b47956fffee049a7e169edb7dd503f2cba67fe70dd0f18b5be7c22c96edd`, setEmployeeSalary(dave) `0x933a8d1499d3858f6a462aedf60651bd0c97bdd5bd393ac1242a5385b18ce0af`, publishLastPayResult(employee) `0xcbfc68dcbf88a29a937a6a8aa11ee5478b97be8584a4071938f3da3179f0ad76`, publishLastPayResult(bob) `0xba24a1a90eb545bf4ca050ca4ef8c69704a1c4551b8b17335c092b763ceb4c24`, setPolicy(3, 15, paused=true/false) `0xbcc9ddd1…e6e0` / `0x37456ab3…bbdd`, allowlist toggles `0xd51fdb3a…955f`, `0x3ba8faee…43cc`, `0xb7079269…54f9`
- 7 negative policy cases (all reverted with the expected custom error; `ok: true`):

| Case | Expected revert |
|---|---|
| non-executor calls `executePayroll` | `NotExecutor` |
| batch of 4 > `maxBatch` 3 | `BatchTooLarge` |
| empty batch | `EmptyBatch` |
| `paused = true` | `AgentPaused` |
| allowlist mode, carol not allowed | `EmployeeNotAllowed` |
| second run inside cooldown | `CooldownActive` |
| anchor the same report hash twice | `AlreadyRecorded` |

- 5 automated settlements (`executePayroll`):

| id | Employees | Tx hash | Block | gasUsed | Latency | Result |
|---:|---:|---|---:|---:|---:|---|
| 0 | 1 (employee) | `0xf904dcd1ac5ccda3d077a6ac8ea18a13ee336307fed424c49b0f79d3ec9fac0c` | 150117595 | 572,810 | 1872 ms | paid, flag true |
| 1 | 2 (bob, carol) | `0xda3b8756164a4f903498743c7bfcd450fa6e2380ac2e078bda12aa7d13e86bc3` | 150117641 | 845,220 | 2261 ms | paid, flags true |
| 2 | 1 (dave) | `0x06f7711c573d8d9dc1b16560501355f1d828df73f7ca7570afc0fd9620b43049` | 150117706 | 511,011 | 2154 ms | pool insufficient → paid 0, flag false |
| 3 | 2 (employee, bob) | `0xded8e4746fb5eccc16f7b5424330b6bdbb2e7779600fee84c6ca8591389bfbe6` | 150117759 | 889,647 | 2567 ms | paid, flags true |
| 4 | 1 (employee) after top-up | `0x4a6c9a19a42dd8012c59461ded77d1d12bccdf4584e579044dc7b5a8cfa1e825` | 150117842 | 502,369 | 2562 ms | paid, flag true |

- Other txs in the run: fund 3000 cUSDC `0x77330b2dc4d648d7b160b1630fcf4234fcece592875f77d0b688eb86ea37e3e6`, employee claim 9000 cUSDC `0x973eecd05acaf966b2da3035eec70886a576ebe7f09a6aa5424812b9bfcc0dec` (block 150117893, withdrawn = 15000), `recordAuditReport` #0 `0x9e9f5a2ed3ad0ea6eb9e7e137edaac00e755873374592d785d7236910be2b3ff` (hash `0x1a50383bd86d1df39e3651622bbaf14fa57cf7c66f95b586878c7cd9f8cd091f`, uri `agent://report/agent-e2e-001`), plus the `publishLastPayResult(e)` re-publishes after each run (all 26 txs are listed in `agent/bench/agent-e2e-result.json`).
- State after the e2e: `settlementCount = 5`, `reportCount = 1`, pool = 2000 cUSDC, custody = 8000 cUSDC (2000 pool + 4000 bob claimable + 2000 carol claimable), employee `withdrawn = 15000`, flags: employee/bob/carol `true`, dave `false`.

### CLI runs (natural language → on-chain settlement / report anchor)

| Action | Command | Tx hash | Details |
|---|---|---|---|
| settlement #5 (failed path: pool was 0) | `node agent/run-agent.mjs "pay 0xB50E… retry December salary via agent"` | `0x79c62f5696b5b735face203b96b5f3deaab1a1ac2f7610248148e3c1df14638e` | gas 570,359 · latency 2221 ms · carol paid 0 (flag false afterwards) |
| report #1 | `node agent/run-agent.mjs "生成审计报告" --anchor` | `0x73f0bf890811923209deabf68f91f9216c5c86c6258dcbf14c7eaf9e05032c1e` | reportHash `0x20c2bc1232209dc46db62cf9d65bebc9d510f92571f9500dc9ec1d8518eefe16` · uri `agent://audit-report/1798013868613` |
| top-up 3000 cUSDC (one-off fund script, not committed) | — | `0xfed679e590ebc830aaffa3f9b43ff00ae702913925848f10280234ec88322c35` | pool 2000 → restored for retry |
| publishLastPayResult(carol) | `cast send publishLastPayResult(carol)` | `0xb851c7585a8ac38f2052ad6dbf73769baa75c7df9c257f9441ef7f119d49fd18` | carol flag true again |
| settlement #6 (success) | `node agent/run-agent.mjs "pay 0xB50E… retry December salary via agent"` | `0xd4d1cb00c3e2722943c52a2be1b32d851094e558649aa1dedda4ce895bff4cda` | block 150118806 · gas 570,431 · latency 2164 ms · carol paid 1000 |
| report #2 (final, anchored) | `node agent/run-agent.mjs "生成审计报告" --anchor` | `0xb736b3a68972768f23b0d2882128944d40ca29b0111ed0b30e1a8dcd9dd7989a` | reportHash `0x6c3fb7eec7fda97a053b3fd705e59519f4c05d21ce6df061488b8487c5a539eb` · uri `agent://audit-report/1798014061583` |

- Verification: `keccak256(agent/bench/audit-report-anchored-1.md)` = `0x20c2bc12…fe16` = `report(1).reportHash`; `keccak256(agent/bench/audit-report-anchored-2.md)` = `0x6c3fb7ee…39eb` = `report(2).reportHash` (hash of the exact file bytes).
- State after the CLI runs (final): `settlementCount = 7`, `reportCount = 3`, pool = 2000 cUSDC, custody = 8000 cUSDC, employee `withdrawn = 15000`, flags: employee/bob/carol `true`, dave `false`.

## ConfidentialPayroll v1.1 (historical — replaced by v1.2, real ERC-7984 cUSDCMock settlement)

| Item | Value |
|---|---|
| Network | BNB Smart Chain Testnet (chainId 97) |
| Contract address | `0xFE951C7f57f16425981be6E72872215ef5c50ca9` |
| Deployment tx | `0xab4f516528e93aec60105bcfa4e327b7b8898517c1c32034161494813d2e7fd6` |
| Block | 150110245 |
| Deployer / employer | `0x53e5029aB31A67FbBB9EF025b09C6288e9C1b746` |
| Settlement token | cUSDCMock (ERC-7984) `0xbD875FBC6048461f703691793049Da082CeF9e78` |
| Underlying token | USDCMock (ERC-20, public mint, 6 decimals) `0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC` |
| Zama protocolId | 10001 (BSC Testnet) |
| Explorer | https://testnet.bscscan.com/address/0xFE951C7f57f16425981be6E72872215ef5c50ca9 |

> Historical versions (deprecated, archived for reference only):
> - v1 (the pool was just an encrypted counter, no real token) `0xD4bFde8c0a086239760328548dD41E4bA9D5C7fB` (deploy tx `0x4c37712b…5adef`, block 150070721)
> - Three intermediate contracts from the v1.1 debugging runs: `0xB42013Ef…3FD5`, `0xbC6DbFda…dF7A`, `0xB5E171A5…3b07` (used only while debugging the e2e script — always refer to `0xFE95…0ca9`)

### What changed in v1.1

1. Constructor `constructor(address token_)`: binds Zama's official BSC Testnet cUSDCMock; `token` is immutable.
2. `fund()`: a real `cUSDCMock.confidentialTransferFrom(employer → payroll)` (the employer must first call `cUSDCMock.setOperator(payroll, uint48.max)`); `_pool` only credits the encrypted amount **actually received** (ERC-7984 transfers encrypted 0 on insufficient balance instead of reverting).
3. `paySalary()`: `FHE.ge(_pool, salary)` + `FHE.select` encrypted comparison; if sufficient, `_pool -= paid` and `claimable[employee] += paid` (reserved); otherwise paid = encrypted 0 and the outcome is recorded in `lastPaySuccess` (decryptable by employer only).
4. `claim()`: first checks whether the `claimable` handle is initialized; if not → `NothingToClaim()` (prevents double claiming and FHE ops on a zero handle); then a real `cUSDCMock.confidentialTransfer(employee, amount)`, `withdrawn += sent`, and the `claimable` handle is reset to zero.
5. `paySalaryBatch(address[])`: batch payroll in one transaction (`MAX_BATCH_SIZE = 10`; empty array → `EmptyBatch`; too large → `BatchTooLarge`).
6. `publishLastPayResult(address)` + `isLastPayResultPublic(address)`: optional compliance flag — the employer makes an employee's latest pay-success ebool publicly decryptable (`FHE.makePubliclyDecryptable`) so anyone can verify it without ACL.
7. `tokenBalance()`: returns the handle of the contract's real cUSDCMock balance (decryptable by employer) to reconcile with the internal `_pool` bookkeeping.
8. Invariant: `cUSDCMock.balanceOf(payroll) == _pool + Σ claimable[employee]` (all encrypted).
9. Tests: `forge test` → 24 passed (23 in `ConfidentialPayrollTest` + 1 in `CounterTest`); on-chain e2e: all 40 assertions passed.

## Live on-chain encrypted interaction (e2e v1.1)

- Script: `e2e/confidential-e2e.mjs` (Node 22 + `@zama-fhe/sdk` 3.10.0 + viem 2.58.15)
- Run: `NODE_USE_ENV_PROXY=1 npm run e2e` (Node's built-in fetch ignores `HTTP_PROXY` unless `NODE_USE_ENV_PROXY=1`)
- Test identities (private keys in `.env`, `chmod 600`):
  - employer: `0x53e5029aB31A67FbBB9EF025b09C6288e9C1b746`
  - employee: `0xeddab3AfB159F7dCFC8eCAa949Aa8E5784CD5d44`
  - auditor: `0x227a462F0ed0e5DcD3e546bfDc5C315d493AB67b`
  - bob (new employee randomly generated by the script): `0x9D72EB6c89773274cEEcB958d60eC7ee3C92fa28`
- Unit: cUSDCMock has 6 decimals, 1 cUSDC = 1_000_000 base units

| Step | Action | Transaction hash | Block | Decrypted verification result |
|---|---|---|---|---|
| 0a | employer `USDCMock.mint(employer, 20000e6)` | `0xc60c2423416907fb33e6e421432dfa0a36ab6c8a2f39e53fc624a46b77c76eea` | 150110278 | USDCMock balance 20000 |
| 0b | employer `USDCMock.approve(cUSDCMock, 20000e6)` | `0x75424ccf08040e2e8c8967f8f8cd29b971497d869f02f9ca94e1aa6081e3453f` | 150110294 | — |
| 0c | employer `cUSDCMock.wrap(employer, 20000e6)` | `0xdf07ac75f839a02374cd896941ce7f9c3c0555538970ec03d25fbc8cb7139940` | 150110300 | employer decrypts cUSDC balance 70000 (baseline 50000 + 20000) |
| 0d | employer `cUSDCMock.setOperator(payroll, uint48.max)` | `0x3d1dad1f61dcb113632e5d21910d0bbf774edabf586285008f28313cf22ee76b` | 150110320 | isOperator = true |
| 1 | employer encrypts 10000 → `fund` | `0x699f477f6de352db521f2c128cff9d180d387b842b66cbf788858b0d7d4f2254` | 150110362 | pool = 10000; contract custody cUSDC = 10000; employer cUSDC balance 60000 (baseline + 10000) |
| 2 | employer encrypts 3000 → `setEmployeeSalary(employee)` | `0x95027a17ad53cb1330bfa2e60dbc6ccea86d85a7453bd37fed8b16d19ed2e920` | 150110427 | employee = 3000e6, employer = 3000e6; auditor rejected by ACL (`NotEntitled`) |
| 3 | employer `paySalary(employee)` | `0xfb4303803ef5492957d5141e63707bd838c0c642de7c12494390fed2fa7bb93d` | 150110450 | pool = 7000; lastPaySuccess = true; claimable = 3000; contract custody still 10000 (reserved, not paid out); employee cUSDC balance unchanged |
| 4a | employer `setAuditor(auditor)` | `0xd57c7f72b160fa28588a97493b66b387c15d93a255ad740916348270c1dbc20a` | 150110487 | auditor() = 0x227a…B67b |
| 4b | employee `discloseTo(auditor)` | `0x4959cf4a559aa4b06a16a6ec687a5e5f9d83992d433248232bef132610641371` | 150110493 | auditor decrypts salary = 3000, claimable = 3000 |
| 4c | employer `disclosePoolToAuditor()` | `0x775b45e1d2d2bfdab943510c9b9acdb0009f40bc76c247292add0db251e5fab0` | 150110517 | auditor decrypts pool = 7000 |
| 5 | employee `claim()` | `0xe0e493c18cbda9856706f6ba68af1f71e346689e2ddb17413b5ceb600f40bb85` | 150110532 | withdrawn = 3000; claimable handle reset to zero; employee cUSDC balance = baseline + 3000 (real transfer); contract custody 7000; pool still 7000 |
| 6 | employee `claim()` again (`eth_call` simulation) | (no tx) | — | rejected with `NothingToClaim()`; balance still baseline + 3000 |
| 7a | employer sends 0.005 tBNB to bob (gas) | `0x158c29e247bc32720a05715b63040a75e1e03c710233869b42ad432fc667f28d` | — | — |
| 7b | employer encrypts 2000 → `setEmployeeSalary(bob)` | `0xc49d52753606b8e2b12b37dab66ce163e19e0ecb070eb9b5916c51669fa9e338` | 150110591 | employeesCount = 2 |
| 7c | employer `paySalaryBatch([employee, bob])` | `0xbf47f8c48ef8cba02cc6c063eb7428a1b310926ec63e7ff8434074a7892b9aa1` | 150110597 | pool = 2000; employee claimable = 3000; bob claimable = 2000; contract custody still 7000 |
| 7d | bob `claim()` | `0x1348d93ce997fd06159553244e4732c4db4ca592d27df7aa836b9d69a5419aeb` | 150110640 | bob cUSDC balance = 2000 |
| 7e | employee `claim()` | `0x6dcc4d42ea03d5ad186279c38b58b3a30b45baf237d97a73886a0b2fb5f4714f` | 150110659 | employee cumulative cUSDC balance = baseline + 6000; contract custody / pool = 2000 (2000 + 6000 + 2000 = 10000 reconciles) |

Conclusion: v1.1 completes real ERC-7984 settlement on BSC Testnet — `USDCMock → cUSDCMock → payroll escrow → encrypted-comparison payroll (reservation) → claim with a real confidentialTransfer payout` — and verifies batch payroll, snapshot-style selective disclosure, the `NothingToClaim` guard and the custody reconciliation invariant.

## Frontend (Next.js 15)

- Location: `frontend/` (Next.js 15.5.31 + React 19 + viem 2.58.15 + `@zama-fhe/sdk` 3.10.0)
- Default contract address: `0xe0387af326B30204e280f8EAC35337E0878E491d` and agent `0x5345e8082E50081D023661212fA24f2142e71cAd` (overridable via `NEXT_PUBLIC_CONTRACT_ADDRESS` / `NEXT_PUBLIC_AGENT_ADDRESS`; `NEXT_PUBLIC_CUSDCMOCK_ADDRESS` / `NEXT_PUBLIC_USDCMOCK_ADDRESS` override token addresses) — see `frontend/.env.example`
- Build: `npm run build` ✅ (static prerender, 392 kB first-load JS per route, shared 103 kB)
- Start locally: `npm run start -- -p 3080 -H 0.0.0.0` → http://localhost:3080
  - Note: ports 3000 / 3010 are occupied on this machine (`EADDRINUSE`); 3080 works; under WSL mirrored networking the Windows host can reach localhost:3080 directly ✅
- Employer panel: ① "Prepare 20000 cUSDC & approve payroll" (`USDCMock.mint → approve → cUSDCMock.wrap → cUSDCMock.setOperator`, executed on demand) + decrypt my cUSDC balance / operator status; ② encrypted `fund` (real `confidentialTransferFrom`) + decrypt unallocated pool / `tokenBalance()` contract custody; ③ encrypted `setEmployeeSalary`, `paySalary`, `paySalaryBatch`, `publishLastPayResult`; ④ `setAuditor` / `disclosePoolToAuditor`
- Employee panel: decrypt salary / claimable / cumulative withdrawn / wallet cUSDC balance (`cUSDCMock.confidentialBalanceOf`); `claim` (real ERC-7984 transfer in); `discloseTo`
- Auditor panel: decrypt disclosed employee snapshots and pool snapshot (formatted with 6 cUSDC decimals)
- **Agent panel** (`components/AgentPanel.tsx`, rendered above the manual panel in `/employer` and `/employee`): natural-language chat with sample chips, intent/confidence/tool-step trace, compliance table (`complianceFlags` + public decrypt), settlement tx list, audit report preview + "Anchor on-chain" (`recordAuditReport`), employee payslip cards. Employer batches > `maxBatch` are split automatically and wait for `nextAvailableAt()` between batches; every target is validated as a registered employee before sending.
- Amount inputs use human-readable cUSDC (max 6 decimals), encrypted after `parseTokenAmount` × 10⁶; decrypted values are rendered via `formatTokenAmount`
- Wallet: `window.ethereum` (EIP-1193) + viem `custom` transport; prompts to switch/add BSC Testnet (chainId 97)
- Routes: `/` (landing), `/employer`, `/employee`, `/auditor` (on-chain role check + `personal_sign` gate; a mismatch renders 403 and no panel)
## Hosting — Cloudflare Workers (static assets)

| Item | Value |
|---|---|
| Public URL | https://confidential-payroll.jackbean2134.workers.dev |
| Worker name | `confidential-payroll` (`frontend/wrangler.jsonc`) |
| Account | Lystjack@gmail.com's Account (`2f29bc1c3b4b71fe4587b69efc0f3ffb`) |
| Version ID (v1.2 + Agent panel) | `a2d081df-3a40-49ca-b59c-181046265df9` |
| Build | `next build` with `output: "export"` → `frontend/out/` (44 files; `/`, `/employer`, `/employee`, `/auditor` prerendered, 392 kB first-load JS) |
| Deploy | `cd frontend && npm run build && npx wrangler deploy` (wrangler 4.177.0, OAuth login) |
| Routes verified | `/` 200 · `/employer` 200 · `/employee` 200 · `/auditor` 200 · `/nope` 404 · `/_next/static/chunks/*.js` 200 |

- `wrangler.jsonc`: `assets.directory = ./out`, `html_handling = auto-trailing-slash` (so `/employer` → `employer.html`), `not_found_handling = 404-page`.
- `next.config.ts`: `output: "export"`, `images.unoptimized = true` (all pages are client components — no server runtime needed).
- Note: `*.workers.dev` is generally unreachable from mainland China without a proxy; bind a custom domain in Cloudflare if needed.

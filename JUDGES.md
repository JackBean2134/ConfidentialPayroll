# 🧭 Judges' Quick Verification Guide — ConfidentialPayroll

> **BNB Chain Privacy Hackathon · Zama Track (Confidential Onchain Finance)**
> A 3-minute click-through path for reviewers: what to open, what it proves, and which on-chain records to verify.

## 1) One-screen links

| Deliverable | Link |
|---|---|
| Live demo (Cloudflare Workers) | <https://confidential-payroll.jackbean2134.workers.dev> |
| 3-min demo video (YouTube, 3:06) | <https://youtu.be/FUwoWsgkK90> |
| X thread (intro + 7 replies) | <https://x.com/JackLyst40970/status/2135685457388384574> |
| Source, tests & docs | <https://github.com/JackBean2134/ConfidentialPayroll> |
| HackQuest project page | <https://www.hackquest.io/zh-cn/projects/ConfidentialPayroll> |

**Live contracts (BSC Testnet, chainId 97):**

- `ConfidentialPayroll v1.2` — [`0xe0387af326B30204e280f8EAc35337E0878E491d`](https://testnet.bscscan.com/address/0xe0387af326B30204e280f8EAc35337E0878E491d)
- `PayrollAgent` — [`0x5345e8082E50081D023661212fA24f2142e71cAd`](https://testnet.bscscan.com/address/0x5345e8082E50081D023661212fA24f2142e71cAd)
- `cUSDCMock` (ERC-7984 settlement token) — [`0xbD875FBC6048461f703691793049Da082CeF9e78`](https://testnet.bscscan.com/address/0xbD875FBC6048461f703691793049Da082CeF9e78)

## 2) 3-minute verification path

| Time | Open | What it proves |
|---|---|---|
| 0:00–0:30 | [Live demo](https://confidential-payroll.jackbean2134.workers.dev) + [Architecture](./README.md#-architecture) | `/employer`, `/employee`, `/auditor` are separate role portals with wallet connect + on-chain role check + `personal_sign` gate; a mismatched wallet gets 403 and no panel renders. Role gating is intentional; test keys are never committed. |
| 0:30–1:10 | [Settlement #6 tx](https://testnet.bscscan.com/tx/0xd4d1cb00c3e2722943c52a2be1b32d851094e558649aa1dedda4ce895bff4cda) | AI Agent `PayrollAgent.executePayroll` → policy checks (`maxBatch=3`, `cooldown=15 s`) → `ConfidentialPayroll.paySalaryBatch`; emits `SettlementExecuted`; memo starts with `NL:`. Block 150118806, gas 570,431. |
| 1:10–1:45 | [Claim tx](https://testnet.bscscan.com/tx/0x973eecd05acaf966b2da3035eec70886a576ebe7f09a6aa5424812b9bfcc0dec) | `claim()` calls `cUSDCMock.confidentialTransfer` — real ERC-7984 settlement, not a mock balance. A second claim reverts `NothingToClaim()`. |
| 1:45–2:20 | [Audit report #2 anchor](https://testnet.bscscan.com/tx/0xb736b3a68972768f23b0d2882128944d40ca29b0111ed0b30e1a8dcd9dd7989a) + [`audit-report-anchored-2.md`](./agent/bench/audit-report-anchored-2.md) | `PayrollAgent.recordAuditReport(reportHash, uri)`. The on-chain `reportHash` equals `keccak256` of the saved markdown file. |
| 2:20–2:45 | [`ConfidentialPayroll.sol`](./src/ConfidentialPayroll.sol) + [Privacy matrix](./README.md#privacy-matrix--what-stays-encrypted--who-can-decrypt) | `_salary`, `_pool`, `_claimable`, `_withdrawn` are `euint64` handles; payroll uses `FHE.ge` + `FHE.select` on ciphertext; ACL grants read access only to the employer/employee/authorized counterparty; the agent executor is in no FHE ACL. |
| 2:45–3:00 | [Mainnet readiness](./README.md#mainnet-readiness) | Honest gaps are listed: external audit, production ERC-7984 stablecoin, multisig/HSM key management, no global pause/upgrade, metadata leakage. |

## 3) Click-through evidence

| Evidence | Value | Link |
|---|---|---|
| Deployment (Payroll + Agent + `setAgent`) | block 150116510 | [Payroll deploy tx](https://testnet.bscscan.com/tx/0x73578cceecc7bfc608f7bebf09d5356e76b7d34c7ab3c4045398c99232c86554) · [Agent deploy tx](https://testnet.bscscan.com/tx/0x86a3b6f7c9da505e230384a2ccbf2710dc317a99244fb7e8083d09e10632f20a) |
| Automated settlement #6 (CLI) | block 150118806 · gas 570,431 · latency 2,164 ms | [`0xd4d1cb00…bff4cda`](https://testnet.bscscan.com/tx/0xd4d1cb00c3e2722943c52a2be1b32d851094e558649aa1dedda4ce895bff4cda) |
| Real confidential claim (v1.2 e2e) | 9,000 cUSDC · block 150117893 | [`0x973eecd0…cc0dec`](https://testnet.bscscan.com/tx/0x973eecd05acaf966b2da3035eec70886a576ebe7f09a6aa5424812b9bfcc0dec) |
| Anchored audit report #2 | reportHash `0x6c3fb7eec7fda97a053b3fd705e59519f4c05d21ce6df061488b8487c5a539eb` · uri `agent://audit-report/1798014061583` | [anchor tx](https://testnet.bscscan.com/tx/0xb736b3a68972768f23b0d2882128944d40ca29b0111ed0b30e1a8dcd9dd7989a) · [local markdown](./agent/bench/audit-report-anchored-2.md) |

Verify the anchored report hash locally (no RPC needed):

```bash
cat agent/bench/audit-report-anchored-2.md | cast keccak
# 0x6c3fb7eec7fda97a053b3fd705e59519f4c05d21ce6df061488b8487c5a539eb
```

## 4) Reproduce locally

```bash
cd zama-payroll
forge test          # 48 passed (31 ConfidentialPayroll + 16 PayrollAgent + 1 Counter)
npm run test:agent  # 37 passed
npm run bench:agent # local latency numbers → agent/bench/bench-result.json
```

Recorded on-chain agent e2e: [`agent/bench/agent-e2e-result.json`](./agent/bench/agent-e2e-result.json) — **70 assertions**, **5 automated settlements**, **7 negative policy cases**, all passing (26 txs).

> Do not re-run `npm run e2e:agent` against the already-used live contract: the scripts assume a fresh deployment. The JSON above is the recorded run against the live v1.2 contracts.

## 5) What is intentionally not claimed

- No external audit yet — audit is listed as a mainnet gap.
- Single employer admin; **no global pause** and **no upgrade mechanism** on `ConfidentialPayroll`.
- Testnet `USDCMock` / `cUSDCMock` only — no real money.
- Metadata (wallet addresses, employee roster, timing, batch sizes, public compliance flags) is public by design.

Full details: [Threat model & limitations](./README.md#threat-model--known-limitations-honest-version) · [Mainnet readiness](./README.md#mainnet-readiness) · [`DEPLOYMENTS.md`](./DEPLOYMENTS.md).

## 6) Demo role note

`/employer`, `/employee` and `/auditor` require a BSC Testnet wallet whose on-chain role matches the portal (owner / registered employee / designated auditor). A mismatch returns 403 and renders no panel. Since test keys are intentionally not committed, reviewers without a demo key can verify the complete flow through the 3-minute video and the public BscScan transactions above.
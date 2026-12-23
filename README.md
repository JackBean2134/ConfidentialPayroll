# 🔐 ConfidentialPayroll — Confidential Payroll on BNB Chain with Zama FHEVM

> **BNB Chain Privacy Hackathon · Zama Track (Confidential Onchain Finance)**
>
> A privacy-preserving payroll dApp on BNB Smart Chain Testnet. Salaries, the funding pool, claimable balances and cumulative withdrawals are all stored **encrypted on-chain** as FHE ciphertext handles (`euint64` / `ebool`), settled in the **real ERC-7984 confidential token `cUSDCMock`**. Only parties authorized through the FHE ACL can decrypt a value, and an employee can **selectively disclose** a snapshot of their salary to an auditor or lender.

**Live demo:** <https://confidential-payroll.jackbean2134.workers.dev> (Cloudflare Workers, static export of `frontend/`)

**Live contract (BSC Testnet):** [`0xFE951C7f57f16425981be6E72872215ef5c50ca9`](https://testnet.bscscan.com/address/0xFE951C7f57f16425981be6E72872215ef5c50ca9)
**Settlement token:** Zama's official `cUSDCMock` (ERC-7984) [`0xbD875FBC6048461f703691793049Da082CeF9e78`](https://testnet.bscscan.com/address/0xbD875FBC6048461f703691793049Da082CeF9e78)

> 中文版见 [`README.zh-CN.md`](./README.zh-CN.md)

---

## ✨ Highlights (Contract v1.1)

| Feature | Description |
|---|---|
| Prepare cUSDC (`USDCMock.mint → approve → cUSDCMock.wrap → cUSDCMock.setOperator`) | 1:1 wrap of mock USDC into confidential cUSDC; the employer authorizes the payroll contract as an ERC-7984 operator so the contract can pull cUSDC |
| `fund(extInput)` — encrypted funding | Contract calls `cUSDCMock.confidentialTransferFrom(employer → payroll)` for a **real** token transfer, and credits `_pool` with the encrypted amount actually received |
| `setEmployeeSalary(employee, extInput)` | Employer encrypts the monthly salary client-side into `euint64` + ZK proof; only a handle is stored on-chain; employer and employee can decrypt |
| `paySalary(employee)` — encrypted comparison | On-chain `FHE.ge(_pool, salary)` + `FHE.select`; if the pool is sufficient, `_pool -= paid` and `claimable += paid` (reserved); otherwise the paid amount is an encrypted 0 and the outcome is stored in encrypted `lastPaySuccess` (decryptable by employer only). No underflow on `FHE.sub` |
| `paySalaryBatch(address[])` | Pay up to `MAX_BATCH_SIZE = 10` employees in one transaction (each with its own `ge + select`) |
| `claim()` — real confidential payout | Calls `cUSDCMock.confidentialTransfer(employee, amount)`, adds `sent` to `withdrawn`, resets `claimable` to a fresh zero handle. Reverts with `NothingToClaim()` when there is nothing to claim (uninitialized handle) — no double claiming |
| `discloseTo(party)` — selective disclosure | Employee grants `party` (auditor / lender / tax authority) access to a **snapshot** of the current `salary / claimable / withdrawn` handles |
| `disclosePoolToAuditor()` | Employer discloses the unallocated pool snapshot to the company's designated `auditor` |
| `publishLastPayResult(employee)` | Optional compliance flag: employer makes an employee's latest pay-success boolean publicly decryptable via `FHE.makePubliclyDecryptable`; `isLastPayResultPublic(employee)` exposes the state |
| `tokenBalance()` | Handle of the contract's real cUSDCMock balance (decryptable by employer) for reconciliation. Invariant: `cUSDCMock.balanceOf(payroll) == _pool + Σ claimable` (all encrypted) |
| `setAuditor(auditor)` | Assigns the auditor role; the role alone grants no decryption rights (least privilege) |

## 🏗 Architecture

```
User wallet (MetaMask, BSC Testnet 97)
  └─ Next.js frontend  frontend/
       ├─ @zama-fhe/sdk : encrypt (ciphertext + ZK proof in a Web Worker)
       │                   decryptValues (user decryption with relayer & EIP-712 permit)
       │                   viem reads/writes to Payroll / cUSDCMock / USDCMock
       ├─ ConfidentialPayroll.sol (extends ZamaBscConfig, protocolId 10001)
       ├─ cUSDCMock (Zama official ERC-7984 confidential USDC, 0xbD87…9e78)
       └─ Zama relayer / coprocessor / KMS / ACL (BSC Testnet)
```

| Path | Description |
|---|---|
| `src/ConfidentialPayroll.sol` | Contract v1.1: real ERC-7984 settlement, encrypted comparison payroll, batch payroll, selective disclosure, public compliance flag |
| `src/IConfidentialToken.sol` | Minimal ERC-7984 interface (`confidentialBalanceOf`, `confidentialTransfer`, `confidentialTransferFrom`, `isOperator`, `setOperator`) |
| `test/ConfidentialPayroll.t.sol` | 23 Foundry tests (24 passed together with `test/Counter.t.sol`) |
| `test/mocks/MockConfidentialToken.sol` | Minimal ERC-7984 mock token for unit tests (mirrors OZ ERC7984 transfer/ACL semantics) |
| `script/Deploy.s.sol` | Deploy script — constructor takes the cUSDCMock address (overridable via `CUSDCMOCK_ADDRESS`) |
| `e2e/confidential-e2e.mjs` | Live on-chain encrypted end-to-end run (mint → wrap → operator → fund → set salary → pay → disclose → claim → second claim rejected → batch pay) |
| `frontend/` | Next.js 15 App Router + TypeScript + viem + `@zama-fhe/sdk`; static export (`output: "export"`) deployed to Cloudflare Workers via `frontend/wrangler.jsonc` |
| `DEPLOYMENTS.md` | Deployment record on BSC Testnet + e2e transaction hash table (EN) / [`DEPLOYMENTS.zh-CN.md`](./DEPLOYMENTS.zh-CN.md) (中文) |

## 📡 Deployment (BSC Testnet, chainId 97)

| Item | Value |
|---|---|
| ConfidentialPayroll v1.1 | `0xFE951C7f57f16425981be6E72872215ef5c50ca9` |
| Deploy tx | `0xab4f516528e93aec60105bcfa4e327b7b8898517c1c32034161494813d2e7fd6` (block 150110245) |
| Settlement token cUSDCMock (ERC-7984) | `0xbD875FBC6048461f703691793049Da082CeF9e78` |
| Underlying USDCMock (ERC-20, 6 decimals, public mint) | `0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC` |
| Employer / deployer | `0x53e5029aB31A67FbBB9EF025b09C6288e9C1b746` |
| Demo employee | `0xeddab3AfB159F7dCFC8eCAa949Aa8E5784CD5d44` |
| Demo auditor | `0x227a462F0ed0e5DcD3e546bfDc5C315d493AB67b` |

Full list of transactions (deployment + e2e) is in [`DEPLOYMENTS.md`](./DEPLOYMENTS.md).

## 🚀 Run Locally

### 0) Prerequisites
- WSL2 Ubuntu + Foundry (`forge` / `cast`)
- Node.js 22+
- MetaMask with **BNB Smart Chain Testnet (chainId 97)** and test tBNB: <https://www.bnbchain.org/en/testnet-faucet>

### 1) Contract tests
```bash
cd zama-payroll
forge test
# ConfidentialPayrollTest: 23 passed ; CounterTest: 1 passed
```

### 2) Deploy (optional — already deployed)
```bash
# .env: PRIVATE_KEY, BSC_TESTNET_RPC; optional CUSDCMOCK_ADDRESS (defaults to Zama's official BSC Testnet cUSDCMock)
forge script script/Deploy.s.sol:Deploy \
  --rpc-url $BSC_TESTNET_RPC --broadcast --legacy --gas-price 1000000000
```

### 3) Live encrypted e2e (optional)
```bash
cd zama-payroll
NODE_USE_ENV_PROXY=1 npm run e2e
```
> Node's built-in fetch ignores `HTTP_PROXY`; set `NODE_USE_ENV_PROXY=1` (this machine's WSL mirrored networking reaches the host proxy at `127.0.0.1:7890`).
> The script assumes a **fresh** contract. The deployed contract already holds state, so rerunning it against it fails the first assertion — deploy a new contract (update `CONTRACT_ADDRESS` in `.env`) or adjust the assertions.

### 4) Frontend (static export)
```bash
cd zama-payroll/frontend
npm install
npm run build                           # static export → frontend/out/
python3 -m http.server 3080 -d out      # or: npx serve out -l 3080
```
Open <http://localhost:3080>. (`next start` is not used: `next.config.ts` sets `output: "export"`, since every page is a client component.)

### 5) Deploy to Cloudflare Workers (static assets)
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

1. **Employer** (`PRIVATE_KEY` → `0x53e5…b746`): connect wallet on BSC Testnet → Step 1 "Prepare 20000 cUSDC & approve payroll" (runs USDCMock.mint → approve → cUSDCMock.wrap → cUSDCMock.setOperator as needed; each step is skipped if already satisfied) → optionally "Decrypt my cUSDC balance" → Step 2 "Encrypt & fund 10000" → optionally decrypt the unallocated pool / `tokenBalance()` (contract's actual custody) → Step 3 set salary (encrypted, e.g. 3000) → "Pay salary" → optionally "Publish last pay result" → Step 4 "Set auditor" → "Disclose pool to auditor".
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
- **User decryption:** the frontend sends an EIP-712 permit + handle to the Zama relayer; the relayer checks the ACL and returns the plaintext (off-chain, no transaction).
- **Snapshots, not subscriptions:** `discloseTo` / `disclosePoolToAuditor` grant access only to the handles that exist at that moment; new handles created by later pay / claim / fund operations must be disclosed again.
- **Test keys** are only used for testnet demos and live in `.env` (gitignored — never commit it).

## ❓ FAQ

**Q: How are amounts represented?**
cUSDCMock / USDCMock have 6 decimals. On-chain `euint64` stores base units (3000 cUSDC = `3000 * 10^6`). The UI accepts human-readable cUSDC (up to 6 decimals), encrypts `parseTokenAmount(value)` (× 10⁶), and renders decrypted values with `formatTokenAmount`.

**Q: Why do I need "Prepare 20000 cUSDC & approve payroll" before funding?**
`fund()` calls `cUSDCMock.confidentialTransferFrom(employer → payroll)`, which requires (1) the employer actually holds cUSDC (mint test `USDCMock` → `approve` → `cUSDCMock.wrap`) and (2) the employer has called `cUSDCMock.setOperator(payroll, uint48.max)`. Otherwise the contract reverts with `NotTokenOperator()`. The button skips steps already satisfied on-chain.

**Q: Why doesn't the employee's wallet receive cUSDC immediately after payday?**
`paySalary` only **reserves** the amount: it moves the encrypted salary from `_pool` to the employee's `claimable` (and sets `lastPaySuccess`), while the contract keeps custody of the cUSDC. When the employee calls `claim()`, the contract executes a real `cUSDCMock.confidentialTransfer` to the employee. This guarantees the pool can never pay out more than it holds.

**Q: After claiming, "cumulative withdrawn" shows 6000 although the monthly salary is 3000?**
`withdrawn` (已领累计) is the running total of all `claim()` calls, not the amount of a single claim. The "claimable" figure is what this claim pays out and is reset to zero by `claim()`. The UI first decrypts the amount being claimed and shows "This claim = X; cumulative withdrawn = Y (sum of all claims)".

**Q: What happens if I call claim twice?**
Contract v1.1 checks whether the `claimable` handle is initialized at the start of `claim()`; if not (never paid, or already claimed — the handle was reset to zero) it reverts with `NothingToClaim()`. e2e step 6 verifies the second claim is rejected and no extra cUSDC is transferred.

**Q: How do I do a completely clean demo?**
The contract has no reset function. Deploy a new instance with `forge script script/Deploy.s.sol:Deploy --broadcast --legacy --gas-price 1000000000`, set `NEXT_PUBLIC_CONTRACT_ADDRESS=<new address>` in `frontend/.env.local`, rebuild and restart the frontend.

## 📄 License

MIT — see [`LICENSE`](./LICENSE).
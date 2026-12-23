// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, ebool, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IConfidentialToken} from "./IConfidentialToken.sol";

/// @title ConfidentialPayroll (v1.2)
/// @notice Confidential payroll settled in a real ERC-7984 confidential token (cUSDCMock on BSC testnet).
///
///         Accounting model (custodial escrow):
///           - `fund()` moves real cUSDCMock from the employer into this contract (ERC-7984
///             confidentialTransferFrom) and books the received amount into `_pool` (unallocated budget).
///           - `paySalary()` compares `_pool >= salary` homomorphically; if enough, `paid = salary`
///             is moved from `_pool` into the employee's `_claimable` (reserved, not yet withdrawn).
///           - `claim()` sends the reserved cUSDCMock to the employee (ERC-7984 confidentialTransfer)
///             and moves the amount into `_withdrawn`.
///         Invariant: token.balanceOf(this) == _pool + sum(claimable), all encrypted.
///
///         v1.1 changes vs v1:
///           1) Real ERC-7984 settlement via cUSDCMock (`token` immutable);
///           2) `claim()` reverts with NothingToClaim when there is no pending handle;
///           3) `paySalaryBatch(address[])` pays several employees in one transaction;
///           4) optional compliance flag: employer may `publishLastPayResult(employee)` to make the
///              encrypted success flag publicly decryptable (auditor-less verification);
///           5) `tokenBalance()` exposes the contract's real cUSDCMock balance handle (employer-decryptable).
///
///         v1.2 changes vs v1.1 (AI agent layer):
///           6) `isAgent` + `setAgent(agent, allowed)`: registered agent contracts (e.g. PayrollAgent) may call
///              `paySalaryBatch` only — funding, salary management, disclosure and auditor stay employer-only;
///           7) `employees()` / `employeeAt(i)` read helpers so agents and UIs can enumerate employees.
contract ConfidentialPayroll is ZamaBscConfig {
    address public immutable employer;
    address public immutable token; // ERC-7984 confidential token (cUSDCMock)
    address public auditor;

    mapping(address => bool) public isAgent; // agent contracts allowed to trigger paySalaryBatch

    address[] private _employees;
    mapping(address => bool) public isEmployee;

    mapping(address => euint64) private _salary;       // monthly salary (encrypted)
    mapping(address => euint64) private _claimable;    // reserved, not yet claimed (encrypted)
    mapping(address => euint64) private _withdrawn;    // lifetime withdrawn (encrypted)
    mapping(address => ebool) private _lastPaySuccess; // whether the latest paySalary actually paid
    euint64 private _pool;                             // unallocated treasury budget (encrypted)

    /// @notice Maximum number of employees processed in a single paySalaryBatch call.
    uint256 public constant MAX_BATCH_SIZE = 10;

    event EmployeeAdded(address indexed employee);
    event SalaryPaid(address indexed employee);
    event Claimed(address indexed employee);
    event Funded();
    event AuditorUpdated(address indexed auditor);
    event PoolDisclosed(address indexed auditor);
    event Disclosed(address indexed employee, address indexed to);
    event LastPayResultPublished(address indexed employee);
    event AgentUpdated(address indexed agent, bool allowed);

    error NotEmployer();
    error NotEmployerOrAgent();
    error NotEmployee();
    error ZeroAddress();
    error NoAuditor();
    error PoolNotFunded();
    error NothingToClaim();
    error NotTokenOperator();
    error EmptyBatch();
    error BatchTooLarge();
    error NoPayrollRecord();

    modifier onlyEmployer() {
        if (msg.sender != employer) revert NotEmployer();
        _;
    }

    modifier onlyEmployerOrAgent() {
        if (msg.sender != employer && !isAgent[msg.sender]) revert NotEmployerOrAgent();
        _;
    }

    constructor(address token_) {
        if (token_ == address(0)) revert ZeroAddress();
        employer = msg.sender;
        token = token_;
    }

    function employeesCount() external view returns (uint256) {
        return _employees.length;
    }

    /// @notice Full employee list (used by agents/UIs to enumerate payroll participants).
    function employees() external view returns (address[] memory) {
        return _employees;
    }

    /// @notice Employee at index `index` (0-based, in registration order).
    function employeeAt(uint256 index) external view returns (address) {
        return _employees[index];
    }

    // ---------- roles ----------

    /// @notice Grant / revoke an AI agent contract the right to trigger `paySalaryBatch`.
    /// @dev    Agents can only run batch payroll; funding, salaries, disclosure and auditor management
    ///         remain employer-only, and agents can never move funds to arbitrary recipients.
    function setAgent(address agent, bool allowed) external onlyEmployer {
        if (agent == address(0)) revert ZeroAddress();
        isAgent[agent] = allowed;
        emit AgentUpdated(agent, allowed);
    }

    /// @notice Designate / replace the compliance auditor (role only; grants no decryption right by itself).
    function setAuditor(address newAuditor) external onlyEmployer {
        auditor = newAuditor;
        emit AuditorUpdated(newAuditor);
    }

    /// @notice Add an employee or update their encrypted monthly salary.
    function setEmployeeSalary(
        address employee,
        externalEuint64 encSalary,
        bytes calldata proof
    ) external onlyEmployer {
        if (employee == address(0)) revert ZeroAddress();

        euint64 salary = FHE.fromExternal(encSalary, proof);
        _salary[employee] = salary;

        FHE.allowThis(salary);
        FHE.allow(salary, employer);
        FHE.allow(salary, employee);

        if (!isEmployee[employee]) {
            isEmployee[employee] = true;
            _employees.push(employee);
            emit EmployeeAdded(employee);
        }
    }

    // ---------- funding: real cUSDCMock in ----------

    /// @notice Employer funds the treasury with encrypted cUSDCMock.
    /// @dev    Requires `token.setOperator(payroll, until)` to have been called once by the employer.
    ///         `_pool` increases by what the token actually transferred (0 if the employer's balance was short).
    function fund(externalEuint64 encAmount, bytes calldata proof) external onlyEmployer {
        if (!IConfidentialToken(token).isOperator(msg.sender, address(this))) revert NotTokenOperator();

        euint64 amount = FHE.fromExternal(encAmount, proof);
        FHE.allowTransient(amount, token);
        euint64 received = IConfidentialToken(token).confidentialTransferFrom(msg.sender, address(this), amount);

        _pool = FHE.isInitialized(_pool) ? FHE.add(_pool, received) : received;
        FHE.allowThis(_pool);
        FHE.allow(_pool, employer);
        _allowTokenBalanceTo(employer);

        emit Funded();
    }

    // ---------- payroll ----------

    /// @notice Reserve one month's salary for `employee` if the treasury budget covers it.
    /// @dev    enough = ge(_pool, salary);
    ///         paid   = select(enough, salary, 0);
    ///         _pool  = _pool - paid;  _claimable[employee] += paid;
    ///         The actual cUSDCMock transfer happens in claim(). Both the updated pool and the
    ///         encrypted success flag stay decryptable by the employer only.
    function paySalary(address employee) external onlyEmployer {
        _paySalary(employee);
    }

    /// @notice Pay several employees in one transaction (each one runs the same logic as paySalary).
    /// @dev    Callable by the employer or by a registered AI agent contract (`setAgent`).
    function paySalaryBatch(address[] calldata employees_) external onlyEmployerOrAgent {
        uint256 len = employees_.length;
        if (len == 0) revert EmptyBatch();
        if (len > MAX_BATCH_SIZE) revert BatchTooLarge();
        for (uint256 i = 0; i < len; ++i) {
            _paySalary(employees_[i]);
        }
    }

    function _paySalary(address employee) internal {
        if (!isEmployee[employee]) revert NotEmployee();

        euint64 salary = _salary[employee];

        // 1) Confidential comparison: is the unallocated treasury budget sufficient?
        ebool enough = FHE.isInitialized(_pool) ? FHE.ge(_pool, salary) : FHE.asEbool(false);

        // 2) Pay salary if enough, otherwise encrypted 0 (avoids FHE.sub underflow).
        euint64 paid = FHE.select(enough, salary, FHE.asEuint64(0));
        FHE.allowThis(paid);

        // 3) Reserve `paid` out of the unallocated pool.
        if (FHE.isInitialized(_pool)) {
            _pool = FHE.sub(_pool, paid);
            FHE.allowThis(_pool);
            FHE.allow(_pool, employer);
        }

        // 4) Accrue into the employee's claimable balance.
        euint64 accrued = FHE.isInitialized(_claimable[employee]) ? FHE.add(_claimable[employee], paid) : paid;
        _claimable[employee] = accrued;
        FHE.allowThis(accrued);
        FHE.allow(accrued, employee);
        FHE.allow(accrued, employer);

        // 5) Record the outcome, decryptable by employer only.
        _lastPaySuccess[employee] = enough;
        FHE.allowThis(enough);
        FHE.allow(enough, employer);

        emit SalaryPaid(employee);
    }

    /// @notice Employee withdraws all reserved salary: real ERC-7984 cUSDCMock transfer to msg.sender.
    /// @dev    Reverts with NothingToClaim when there is no pending handle (e.g. already claimed).
    function claim() external {
        if (!isEmployee[msg.sender]) revert NotEmployee();

        euint64 amount = _claimable[msg.sender];
        if (!FHE.isInitialized(amount)) revert NothingToClaim();

        // Effects first: clear the pending handle before the external token call.
        _claimable[msg.sender] = euint64.wrap(bytes32(0));

        // Real settlement: payroll -> employee, confidential transfer of cUSDCMock.
        FHE.allowTransient(amount, token);
        euint64 sent = IConfidentialToken(token).confidentialTransfer(msg.sender, amount);

        euint64 prev = _withdrawn[msg.sender];
        euint64 total = FHE.isInitialized(prev) ? FHE.add(prev, sent) : sent;
        _withdrawn[msg.sender] = total;
        FHE.allowThis(total);
        FHE.allow(total, msg.sender);

        // token balance handle rotated: re-grant employer view of the contract's real balance.
        _allowTokenBalanceTo(employer);

        emit Claimed(msg.sender);
    }

    // ---------- selective disclosure ----------

    /// @notice Employee discloses a snapshot of their current encrypted figures to `to` (auditor, lender, ...).
    /// @dev    Only the current handles are granted; figures produced later need a new disclosure.
    function discloseTo(address to) external {
        if (!isEmployee[msg.sender]) revert NotEmployee();
        if (to == address(0)) revert ZeroAddress();

        if (FHE.isInitialized(_salary[msg.sender])) FHE.allow(_salary[msg.sender], to);
        if (FHE.isInitialized(_claimable[msg.sender])) FHE.allow(_claimable[msg.sender], to);
        if (FHE.isInitialized(_withdrawn[msg.sender])) FHE.allow(_withdrawn[msg.sender], to);

        emit Disclosed(msg.sender, to);
    }

    /// @notice Employer discloses a snapshot of the current unallocated treasury budget to the auditor.
    function disclosePoolToAuditor() external onlyEmployer {
        if (auditor == address(0)) revert NoAuditor();
        if (!FHE.isInitialized(_pool)) revert PoolNotFunded();

        FHE.allow(_pool, auditor);
        emit PoolDisclosed(auditor);
    }

    /// @notice Optional compliance flag: make the encrypted "last pay succeeded" bit of `employee`
    ///         publicly decryptable, so anyone (e.g. a lender) can verify it without ACL access.
    function publishLastPayResult(address employee) external onlyEmployer {
        if (!isEmployee[employee]) revert NotEmployee();
        ebool flag = _lastPaySuccess[employee];
        if (!FHE.isInitialized(flag)) revert NoPayrollRecord();

        FHE.makePubliclyDecryptable(flag);
        emit LastPayResultPublished(employee);
    }

    // ---------- views (ciphertext handles; decrypted client-side by ACL-authorized parties) ----------

    function salaryOf(address employee) external view returns (euint64) {
        return _salary[employee];
    }

    function claimableOf(address employee) external view returns (euint64) {
        return _claimable[employee];
    }

    function withdrawnOf(address employee) external view returns (euint64) {
        return _withdrawn[employee];
    }

    /// @notice Unallocated treasury budget (encrypted, employer/auditor-decryptable).
    function pool() external view returns (euint64) {
        return _pool;
    }

    /// @notice The payroll contract's real cUSDCMock balance handle (employer-decryptable).
    function tokenBalance() external view returns (euint64) {
        return IConfidentialToken(token).confidentialBalanceOf(address(this));
    }

    function lastPaySuccessOf(address employee) external view returns (ebool) {
        return _lastPaySuccess[employee];
    }

    /// @notice Whether the last-pay flag of `employee` has been published for public decryption.
    function isLastPayResultPublic(address employee) external view returns (bool) {
        ebool flag = _lastPaySuccess[employee];
        return FHE.isInitialized(flag) && FHE.isPubliclyDecryptable(flag);
    }

    // ---------- internal ----------

    /// @dev Grant `account` ACL access to the contract's current token balance handle (if initialized).
    function _allowTokenBalanceTo(address account) internal {
        euint64 bal = IConfidentialToken(token).confidentialBalanceOf(address(this));
        if (FHE.isInitialized(bal)) FHE.allow(bal, account);
    }
}
// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Minimal surface of ConfidentialPayroll used by the agent gateway.
interface IConfidentialPayroll {
    function paySalaryBatch(address[] calldata employees) external;
    function isEmployee(address employee) external view returns (bool);
    function isLastPayResultPublic(address employee) external view returns (bool);
}

/// @title PayrollAgent
/// @notice On-chain policy gateway + settlement registry for the AI payroll agent.
///
///         The off-chain AI agent (natural-language planner) never holds the employer key. It only
///         controls an `executor` key that may call `executePayroll` / `recordAuditReport`. Every run
///         is checked against an on-chain policy (pause switch, max batch size, cooldown, optional
///         allowlist), forwarded to `ConfidentialPayroll.paySalaryBatch` — this contract must be
///         registered on the payroll with `payroll.setAgent(address(agent), true)` — and recorded as
///         an immutable `Settlement` (executor, timestamp, employee count, memo hash, memo).
///
///         The owner (the employer) can also invoke the same gateway (e.g. the browser demo), so the
///         policy checks apply to every automated settlement no matter who triggers it.
contract PayrollAgent {
    struct Settlement {
        address executor;
        uint64 timestamp;
        uint16 employeeCount;
        bytes32 memoHash;
        string memo;
    }

    struct Report {
        address publisher;
        uint64 timestamp;
        bytes32 reportHash;
        string uri;
    }

    /// @notice Hard ceiling mirroring ConfidentialPayroll.MAX_BATCH_SIZE.
    uint16 public constant HARD_MAX_BATCH = 10;
    /// @notice Upper bound for the cooldown parameter (7 days).
    uint32 public constant MAX_COOLDOWN = 7 days;

    address public immutable payroll;
    address public immutable owner; // employer / multisig
    address public executor; // autonomous AI agent key (owner may also call)

    bool public paused;
    uint16 public maxBatch;
    uint32 public cooldown;

    bool public useAllowlist;
    mapping(address => bool) public isAllowed;

    uint64 public lastRunAt;
    uint256 public settlementCount;
    uint256 public reportCount;

    mapping(uint256 => Settlement) private _settlements;
    mapping(uint256 => Report) private _reports;
    mapping(address => uint64) public lastPaidAt;
    mapping(bytes32 => bool) public reportRecorded;

    event ExecutorUpdated(address indexed executor);
    event PolicyUpdated(uint16 maxBatch, uint32 cooldown, bool paused);
    event AllowlistUpdated(address indexed account, bool allowed);
    event AllowlistModeUpdated(bool enabled);
    event SettlementExecuted(
        uint256 indexed settlementId,
        address indexed executor,
        uint256 employeeCount,
        bytes32 memoHash,
        string memo
    );
    event AuditReportAnchored(
        uint256 indexed reportId,
        bytes32 indexed reportHash,
        string uri,
        address indexed publisher
    );

    error ZeroAddress();
    error NotOwner();
    error NotExecutor();
    error AgentPaused();
    error EmptyBatch();
    error BatchTooLarge();
    error CooldownActive(uint256 availableAt);
    error EmployeeNotAllowed(address employee);
    error InvalidBatchSize();
    error InvalidCooldown();
    error AlreadyRecorded();
    error EmptyReportHash();
    error EmptyArray();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    modifier onlyExecutor() {
        if (msg.sender != executor && msg.sender != owner) revert NotExecutor();
        _;
    }

    constructor(address payroll_, address executor_, uint16 maxBatch_, uint32 cooldown_) {
        if (payroll_ == address(0) || executor_ == address(0)) revert ZeroAddress();
        if (maxBatch_ == 0 || maxBatch_ > HARD_MAX_BATCH) revert InvalidBatchSize();
        if (cooldown_ > MAX_COOLDOWN) revert InvalidCooldown();
        payroll = payroll_;
        owner = msg.sender;
        executor = executor_;
        maxBatch = maxBatch_;
        cooldown = cooldown_;
        emit ExecutorUpdated(executor_);
        emit PolicyUpdated(maxBatch_, cooldown_, false);
    }

    // ---------- admin (employer / owner) ----------

    function setExecutor(address newExecutor) external onlyOwner {
        if (newExecutor == address(0)) revert ZeroAddress();
        executor = newExecutor;
        emit ExecutorUpdated(newExecutor);
    }

    function setPolicy(uint16 maxBatch_, uint32 cooldown_, bool paused_) external onlyOwner {
        if (maxBatch_ == 0 || maxBatch_ > HARD_MAX_BATCH) revert InvalidBatchSize();
        if (cooldown_ > MAX_COOLDOWN) revert InvalidCooldown();
        maxBatch = maxBatch_;
        cooldown = cooldown_;
        paused = paused_;
        emit PolicyUpdated(maxBatch_, cooldown_, paused_);
    }

    function setAllowlist(address[] calldata accounts, bool allowed) external onlyOwner {
        if (accounts.length == 0) revert EmptyArray();
        for (uint256 i = 0; i < accounts.length; ++i) {
            if (accounts[i] == address(0)) revert ZeroAddress();
            isAllowed[accounts[i]] = allowed;
            emit AllowlistUpdated(accounts[i], allowed);
        }
    }

    function setUseAllowlist(bool enabled) external onlyOwner {
        useAllowlist = enabled;
        emit AllowlistModeUpdated(enabled);
    }

    // ---------- agent entrypoints ----------

    /// @notice Execute an automated payroll run for `employees_` under the on-chain policy.
    /// @param  employees_ employees to pay (1..maxBatch)
    /// @param  memo       short human-readable label of the natural-language intent (stored on-chain)
    /// @return settlementId sequential id of the recorded settlement
    function executePayroll(
        address[] calldata employees_,
        string calldata memo
    ) external onlyExecutor returns (uint256 settlementId) {
        if (paused) revert AgentPaused();
        uint256 len = employees_.length;
        if (len == 0) revert EmptyBatch();
        if (len > maxBatch) revert BatchTooLarge();

        uint64 last = lastRunAt;
        if (last != 0 && block.timestamp < uint256(last) + cooldown) {
            revert CooldownActive(uint256(last) + cooldown);
        }

        if (useAllowlist) {
            for (uint256 i = 0; i < len; ++i) {
                if (!isAllowed[employees_[i]]) revert EmployeeNotAllowed(employees_[i]);
            }
        }

        // Effects before the external call (checks-effects-interactions).
        lastRunAt = uint64(block.timestamp);
        settlementId = settlementCount;
        settlementCount = settlementId + 1;
        bytes32 memoHash = keccak256(bytes(memo));
        _settlements[settlementId] = Settlement({
            executor: msg.sender,
            timestamp: uint64(block.timestamp),
            employeeCount: uint16(len),
            memoHash: memoHash,
            memo: memo
        });
        for (uint256 i = 0; i < len; ++i) {
            lastPaidAt[employees_[i]] = uint64(block.timestamp);
        }

        // Real settlement: this gateway -> ConfidentialPayroll.paySalaryBatch (registered agent).
        IConfidentialPayroll(payroll).paySalaryBatch(employees_);

        emit SettlementExecuted(settlementId, msg.sender, len, memoHash, memo);
    }

    /// @notice Anchor the hash of a generated natural-language audit report on-chain.
    function recordAuditReport(
        bytes32 reportHash,
        string calldata uri
    ) external onlyExecutor returns (uint256 reportId) {
        if (reportHash == bytes32(0)) revert EmptyReportHash();
        if (reportRecorded[reportHash]) revert AlreadyRecorded();
        reportRecorded[reportHash] = true;
        reportId = reportCount;
        reportCount = reportId + 1;
        _reports[reportId] = Report({
            publisher: msg.sender,
            timestamp: uint64(block.timestamp),
            reportHash: reportHash,
            uri: uri
        });
        emit AuditReportAnchored(reportId, reportHash, uri, msg.sender);
    }

    // ---------- views (used by the agent before it plans a run) ----------

    /// @notice Earliest timestamp at which the next settlement is allowed (0 = never ran).
    function nextAvailableAt() public view returns (uint256) {
        if (lastRunAt == 0) return 0;
        return uint256(lastRunAt) + cooldown;
    }

    /// @notice Policy pre-check for a run of `batchSize` employees: (ok, revert selector if not ok).
    function canRun(uint256 batchSize) external view returns (bool ok, bytes4 reason) {
        if (paused) return (false, AgentPaused.selector);
        if (batchSize == 0) return (false, EmptyBatch.selector);
        if (batchSize > maxBatch) return (false, BatchTooLarge.selector);
        uint256 at = nextAvailableAt();
        if (block.timestamp < at) return (false, CooldownActive.selector);
        return (true, bytes4(0));
    }

    /// @notice For each employee: whether their latest pay result is publicly decryptable
    ///         (a compliance flag published by the employer on ConfidentialPayroll).
    function complianceFlags(address[] calldata employees_) external view returns (bool[] memory flags) {
        flags = new bool[](employees_.length);
        for (uint256 i = 0; i < employees_.length; ++i) {
            address e = employees_[i];
            flags[i] = IConfidentialPayroll(payroll).isEmployee(e) && IConfidentialPayroll(payroll).isLastPayResultPublic(e);
        }
    }

    function settlement(uint256 id) external view returns (Settlement memory) {
        return _settlements[id];
    }

    function report(uint256 id) external view returns (Report memory) {
        return _reports[id];
    }
}
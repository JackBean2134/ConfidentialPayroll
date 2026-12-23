// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {externalEuint64} from "encrypted-types/EncryptedTypes.sol";
import {ConfidentialPayroll} from "../src/ConfidentialPayroll.sol";
import {PayrollAgent} from "../src/PayrollAgent.sol";
import {TestFhevm} from "@fhevm/forge/TestFhevm.sol";
import {MockConfidentialToken} from "./mocks/MockConfidentialToken.sol";

/// @notice Tests for the AI agent layer: PayrollAgent policy gateway + ConfidentialPayroll v1.2 agent role.
contract PayrollAgentTest is TestFhevm {
    ConfidentialPayroll internal payroll;
    PayrollAgent internal agent;
    MockConfidentialToken internal token;

    address internal boss;
    address internal executor;
    uint256 internal executorKey;
    address internal alice;
    uint256 internal aliceKey;
    address internal bob;
    uint256 internal bobKey;
    address internal carol;

    function setUp() public override {
        super.setUp();
        boss = makeAddr("boss");
        (executor, executorKey) = makeAddrAndKey("agent-executor");
        (alice, aliceKey) = makeAddrAndKey("alice");
        (bob, bobKey) = makeAddrAndKey("bob");
        carol = makeAddr("carol");

        token = new MockConfidentialToken();
        vm.prank(boss);
        payroll = new ConfidentialPayroll(address(token));

        token.mint(boss, 100_000);
        vm.prank(boss);
        token.setOperator(address(payroll), type(uint48).max);

        vm.prank(boss);
        agent = new PayrollAgent(address(payroll), executor, 3, 60);

        // register the agent contract on the payroll (only the employer can do this)
        vm.prank(boss);
        payroll.setAgent(address(agent), true);
    }

    // ---------- helpers ----------

    function _setSalary(address employee, uint64 amount) internal {
        (externalEuint64 enc, bytes memory proof) = encryptUint64(amount, address(payroll), boss);
        vm.prank(boss);
        payroll.setEmployeeSalary(employee, enc, proof);
    }

    function _fund(uint64 amount) internal {
        (externalEuint64 enc, bytes memory proof) = encryptUint64(amount, address(payroll), boss);
        vm.prank(boss);
        payroll.fund(enc, proof);
    }

    function _exec(address[] memory who, string memory memo) internal {
        vm.prank(executor);
        agent.executePayroll(who, memo);
    }

    function _two(address a, address b) internal pure returns (address[] memory arr) {
        arr = new address[](2);
        arr[0] = a;
        arr[1] = b;
    }

    function _one(address a) internal pure returns (address[] memory arr) {
        arr = new address[](1);
        arr[0] = a;
    }

    // ---------- constructor / admin ----------

    function test_constructor_setsPolicyAndRoles() public view {
        assertEq(agent.payroll(), address(payroll));
        assertEq(agent.owner(), boss);
        assertEq(agent.executor(), executor);
        assertEq(agent.maxBatch(), 3);
        assertEq(agent.cooldown(), 60);
        assertFalse(agent.paused());
        assertFalse(agent.useAllowlist());
        assertEq(agent.settlementCount(), 0);
        assertEq(agent.reportCount(), 0);
        assertEq(agent.HARD_MAX_BATCH(), 10);
        assertTrue(payroll.isAgent(address(agent)));
    }

    function test_constructor_rejectsInvalidArgs() public {
        vm.startPrank(boss);
        vm.expectRevert(PayrollAgent.ZeroAddress.selector);
        new PayrollAgent(address(0), executor, 3, 60);
        vm.expectRevert(PayrollAgent.ZeroAddress.selector);
        new PayrollAgent(address(payroll), address(0), 3, 60);
        vm.expectRevert(PayrollAgent.InvalidBatchSize.selector);
        new PayrollAgent(address(payroll), executor, 0, 60);
        vm.expectRevert(PayrollAgent.InvalidBatchSize.selector);
        new PayrollAgent(address(payroll), executor, 11, 60);
        vm.expectRevert(PayrollAgent.InvalidCooldown.selector);
        new PayrollAgent(address(payroll), executor, 3, 8 days);
        vm.stopPrank();
    }

    function test_setExecutor_onlyOwner_andRejectsZero() public {
        address next = makeAddr("next-executor");
        vm.prank(alice);
        vm.expectRevert(PayrollAgent.NotOwner.selector);
        agent.setExecutor(next);

        vm.prank(boss);
        vm.expectRevert(PayrollAgent.ZeroAddress.selector);
        agent.setExecutor(address(0));

        vm.prank(boss);
        agent.setExecutor(next);
        assertEq(agent.executor(), next);

        // old executor loses access immediately
        _fund(10000);
        _setSalary(alice, 3000);
        vm.prank(executor);
        vm.expectRevert(PayrollAgent.NotExecutor.selector);
        agent.executePayroll(_one(alice), "old key");
    }

    function test_setPolicy_onlyOwner_andValidates() public {
        vm.prank(alice);
        vm.expectRevert(PayrollAgent.NotOwner.selector);
        agent.setPolicy(2, 30, true);

        vm.prank(boss);
        vm.expectRevert(PayrollAgent.InvalidBatchSize.selector);
        agent.setPolicy(0, 30, false);
        vm.prank(boss);
        vm.expectRevert(PayrollAgent.InvalidBatchSize.selector);
        agent.setPolicy(11, 30, false);
        vm.prank(boss);
        vm.expectRevert(PayrollAgent.InvalidCooldown.selector);
        agent.setPolicy(5, 8 days, false);

        vm.prank(boss);
        agent.setPolicy(5, 30, true);
        assertEq(agent.maxBatch(), 5);
        assertEq(agent.cooldown(), 30);
        assertTrue(agent.paused());
    }

    // ---------- executePayroll: happy paths ----------

    function test_executePayroll_executorPaysBatchAndRecordsSettlement() public {
        _fund(10000);
        _setSalary(alice, 3000);
        _setSalary(bob, 2000);

        uint256 beforeTs = block.timestamp;
        _exec(_two(alice, bob), "NL: run December payroll for alice and bob");

        assertEq(agent.settlementCount(), 1);
        assertEq(agent.lastRunAt(), uint64(block.timestamp));
        assertEq(agent.lastPaidAt(alice), uint64(block.timestamp));
        assertEq(agent.lastPaidAt(bob), uint64(block.timestamp));

        PayrollAgent.Settlement memory s = agent.settlement(0);
        assertEq(s.executor, executor);
        assertEq(s.timestamp, uint64(beforeTs));
        assertEq(s.employeeCount, 2);
        assertEq(s.memoHash, keccak256(bytes("NL: run December payroll for alice and bob")));
        assertEq(s.memo, "NL: run December payroll for alice and bob");

        // real payroll happened: pool 10000 - 3000 - 2000 = 5000, claimable reserved
        assertEq(decrypt(payroll.pool(), address(payroll), "boss"), 5000);
        assertEq(decrypt(payroll.claimableOf(alice), address(payroll), aliceKey), 3000);
        assertEq(decrypt(payroll.claimableOf(bob), address(payroll), bobKey), 2000);
        // encrypted success flag = true (decryptable by employer)
        assertTrue(decrypt(payroll.lastPaySuccessOf(alice), address(payroll), "boss"));
    }

    function test_executePayroll_ownerCanAlsoCallGateway() public {
        _fund(5000);
        _setSalary(alice, 3000);

        vm.prank(boss);
        agent.executePayroll(_one(alice), "browser demo run");

        assertEq(agent.settlementCount(), 1);
        PayrollAgent.Settlement memory s = agent.settlement(0);
        assertEq(s.executor, boss);
        assertEq(s.memo, "browser demo run");
        assertEq(decrypt(payroll.claimableOf(alice), address(payroll), aliceKey), 3000);
    }

    function test_executePayroll_poolShortfallRecordsEncryptedFalse() public {
        _fund(1000);
        _setSalary(alice, 3000);

        _exec(_one(alice), "attempt with insufficient pool");

        assertEq(agent.settlementCount(), 1);
        // nothing reserved, and the encrypted success flag is false
        assertEq(decrypt(payroll.pool(), address(payroll), "boss"), 1000);
        assertFalse(decrypt(payroll.lastPaySuccessOf(alice), address(payroll), "boss"));
    }

    // ---------- executePayroll: policy guards ----------

    function test_executePayroll_onlyExecutor() public {
        _fund(5000);
        _setSalary(alice, 3000);
        vm.prank(alice);
        vm.expectRevert(PayrollAgent.NotExecutor.selector);
        agent.executePayroll(_one(alice), "not allowed");
    }

    function test_executePayroll_revertsWhenPaused() public {
        _fund(5000);
        _setSalary(alice, 3000);
        vm.prank(boss);
        agent.setPolicy(3, 60, true);

        vm.prank(executor);
        vm.expectRevert(PayrollAgent.AgentPaused.selector);
        agent.executePayroll(_one(alice), "paused");
    }

    function test_executePayroll_revertsOnEmptyAndOversizedBatch() public {
        _fund(5000);
        _setSalary(alice, 1000);
        _setSalary(bob, 1000);
        _setSalary(carol, 1000);

        address[] memory empty = new address[](0);
        vm.prank(executor);
        vm.expectRevert(PayrollAgent.EmptyBatch.selector);
        agent.executePayroll(empty, "empty");

        address[] memory four = new address[](4);
        four[0] = alice;
        four[1] = bob;
        four[2] = carol;
        four[3] = makeAddr("dave");
        vm.prank(executor);
        vm.expectRevert(PayrollAgent.BatchTooLarge.selector);
        agent.executePayroll(four, "too many");
    }

    function test_executePayroll_cooldownAndNextAvailableAt() public {
        _fund(20000);
        _setSalary(alice, 1000);
        _setSalary(bob, 1000);

        // canRun before any run: ok
        (bool ok, bytes4 reason) = agent.canRun(1);
        assertTrue(ok);
        assertEq(reason, bytes4(0));
        assertEq(agent.nextAvailableAt(), 0);

        _exec(_one(alice), "run 1");
        uint256 availableAt = agent.nextAvailableAt();
        assertEq(availableAt, block.timestamp + 60);

        // second run inside the cooldown window is rejected
        vm.prank(executor);
        vm.expectRevert(abi.encodeWithSelector(PayrollAgent.CooldownActive.selector, availableAt));
        agent.executePayroll(_one(bob), "run 2 too early");

        (ok, reason) = agent.canRun(1);
        assertFalse(ok);
        assertEq(reason, PayrollAgent.CooldownActive.selector);

        // after the cooldown the next run succeeds
        vm.warp(availableAt);
        _exec(_one(bob), "run 2");
        assertEq(agent.settlementCount(), 2);
        assertEq(decrypt(payroll.claimableOf(bob), address(payroll), bobKey), 1000);
    }

    function test_executePayroll_allowlist() public {
        _fund(10000);
        _setSalary(alice, 1000);
        _setSalary(bob, 1000);

        vm.startPrank(boss);
        agent.setUseAllowlist(true);
        address[] memory onlyAlice = new address[](1);
        onlyAlice[0] = alice;
        agent.setAllowlist(onlyAlice, true);
        vm.stopPrank();

        vm.prank(executor);
        vm.expectRevert(abi.encodeWithSelector(PayrollAgent.EmployeeNotAllowed.selector, bob));
        agent.executePayroll(_one(bob), "bob not allowlisted");

        // allowlisted employee goes through
        _exec(_one(alice), "alice allowlisted");
        assertEq(agent.settlementCount(), 1);

        // removing from the allowlist blocks the next run
        vm.warp(block.timestamp + 60);
        vm.prank(boss);
        agent.setAllowlist(onlyAlice, false);
        vm.prank(executor);
        vm.expectRevert(abi.encodeWithSelector(PayrollAgent.EmployeeNotAllowed.selector, alice));
        agent.executePayroll(_one(alice), "alice removed");
    }

    function test_executePayroll_revertsWhenPayrollDoesNotTrustAgent() public {
        _fund(5000);
        _setSalary(alice, 3000);
        vm.prank(boss);
        payroll.setAgent(address(agent), false);

        vm.prank(executor);
        vm.expectRevert(ConfidentialPayroll.NotEmployerOrAgent.selector);
        agent.executePayroll(_one(alice), "agent not registered");
    }

    function test_canRun_reportsPolicyReasons() public {
        (bool ok, bytes4 reason) = agent.canRun(0);
        assertFalse(ok);
        assertEq(reason, PayrollAgent.EmptyBatch.selector);

        (ok, reason) = agent.canRun(4);
        assertFalse(ok);
        assertEq(reason, PayrollAgent.BatchTooLarge.selector);

        vm.prank(boss);
        agent.setPolicy(3, 60, true);
        (ok, reason) = agent.canRun(1);
        assertFalse(ok);
        assertEq(reason, PayrollAgent.AgentPaused.selector);
    }

    // ---------- compliance flags ----------

    function test_complianceFlags_reflectPublishedResults() public {
        _fund(10000);
        _setSalary(alice, 3000);
        _setSalary(bob, 2000);
        _exec(_two(alice, bob), "run");

        // not published yet → both false
        address[] memory who = _two(alice, bob);
        bool[] memory flags = agent.complianceFlags(who);
        assertFalse(flags[0]);
        assertFalse(flags[1]);

        // employer publishes only alice's flag
        vm.prank(boss);
        payroll.publishLastPayResult(alice);
        flags = agent.complianceFlags(who);
        assertTrue(flags[0]);
        assertFalse(flags[1]);

        // the public flag can be publicly decrypted by anyone (no ACL)
        assertTrue(payroll.isLastPayResultPublic(alice));
        assertTrue(decryptPublic(payroll.lastPaySuccessOf(alice)));

        // non-employee is reported as false, not reverted
        address[] memory withStranger = _two(alice, carol);
        bool[] memory mixed = agent.complianceFlags(withStranger);
        assertTrue(mixed[0]);
        assertFalse(mixed[1]);
    }

    // ---------- audit report anchoring ----------

    function test_recordAuditReport_anchorsAndPreventsDuplicates() public {
        bytes32 hash = keccak256("ConfidentialPayroll audit report #1");
        vm.prank(executor);
        agent.recordAuditReport(hash, "agent://report/1");

        assertEq(agent.reportCount(), 1);
        assertTrue(agent.reportRecorded(hash));
        PayrollAgent.Report memory r = agent.report(0);
        assertEq(r.publisher, executor);
        assertEq(uint256(r.timestamp), block.timestamp);
        assertEq(r.reportHash, hash);
        assertEq(r.uri, "agent://report/1");

        // duplicate hash is rejected
        vm.prank(executor);
        vm.expectRevert(PayrollAgent.AlreadyRecorded.selector);
        agent.recordAuditReport(hash, "agent://report/1-dup");

        // zero hash is rejected
        vm.prank(executor);
        vm.expectRevert(PayrollAgent.EmptyReportHash.selector);
        agent.recordAuditReport(bytes32(0), "agent://report/0");

        // only executor/owner may anchor reports
        vm.prank(alice);
        vm.expectRevert(PayrollAgent.NotExecutor.selector);
        agent.recordAuditReport(keccak256("fake"), "agent://fake");
    }
}
// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {externalEuint64} from "encrypted-types/EncryptedTypes.sol";
import {FHE, ebool, euint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {TestFhevm} from "@fhevm/forge/TestFhevm.sol";
import {ConfidentialPayroll} from "../src/ConfidentialPayroll.sol";
import {MockConfidentialToken} from "./mocks/MockConfidentialToken.sol";

interface IACLView {
    function isAllowed(bytes32 handle, address account) external view returns (bool);
}

contract ConfidentialPayrollTest is TestFhevm {
    event AgentUpdated(address indexed agent, bool allowed);

    ConfidentialPayroll internal payroll;
    MockConfidentialToken internal token;

    address internal boss;
    address internal alice;
    uint256 internal aliceKey;
    address internal bob;
    uint256 internal bobKey;
    address internal auditor;
    uint256 internal auditorKey;
    address internal acl;

    function setUp() public override {
        super.setUp();
        boss = makeAddr("boss");
        (alice, aliceKey) = makeAddrAndKey("alice");
        (bob, bobKey) = makeAddrAndKey("bob");
        (auditor, auditorKey) = makeAddrAndKey("auditor");
        acl = ZamaConfig.getBscCoprocessorConfig().ACLAddress;

        token = new MockConfidentialToken();
        vm.prank(boss);
        payroll = new ConfidentialPayroll(address(token));

        // 模拟雇主手里已有 cUSDCMock（真实链上通过 wrap USDCMock 得到），并授权 payroll 作为 operator
        token.mint(boss, 100_000);
        vm.prank(boss);
        token.setOperator(address(payroll), type(uint48).max);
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

    function _pay(address employee) internal {
        vm.prank(boss);
        payroll.paySalary(employee);
    }

    function _claim(address employee) internal {
        vm.prank(employee);
        payroll.claim();
    }

    function _isAllowed(euint64 handle, address account) internal view returns (bool) {
        return IACLView(acl).isAllowed(euint64.unwrap(handle), account);
    }

    /// @dev 经外部调用包一层解密，便于配合 vm.expectRevert 使用
    function decryptAs(string memory label, euint64 handle) external returns (uint64) {
        return decrypt(handle, address(payroll), label);
    }

    function _decAliceTokenBal() internal returns (uint64) {
        return decrypt(token.confidentialBalanceOf(alice), address(token), aliceKey);
    }

    function _decBobTokenBal() internal returns (uint64) {
        return decrypt(token.confidentialBalanceOf(bob), address(token), bobKey);
    }

    function _decBossTokenBal() internal returns (uint64) {
        return decrypt(token.confidentialBalanceOf(boss), address(token), "boss");
    }

    function _decContractTokenBal() internal returns (uint64) {
        return decrypt(token.confidentialBalanceOf(address(payroll)), address(token), "boss");
    }

    /// @dev 原始句柄：未发生过余额变动的地址其句柄为 bytes32(0)（未初始化，无法解密）
    function _tokenBalRaw(address account) internal view returns (bytes32) {
        return euint64.unwrap(token.confidentialBalanceOf(account));
    }

    // ---------- 基础：设薪与 ACL ----------

    function test_setSalary_onlyEmployeeAndEmployerCanDecrypt() public {
        _setSalary(alice, 3000);
        euint64 salaryHandle = payroll.salaryOf(alice);

        assertEq(decrypt(salaryHandle, address(payroll), aliceKey), 3000);
        assertEq(decrypt(salaryHandle, address(payroll), "boss"), 3000);

        address stranger = makeAddr("stranger");
        assertTrue(_isAllowed(salaryHandle, alice));
        assertTrue(_isAllowed(salaryHandle, boss));
        assertFalse(_isAllowed(salaryHandle, stranger));

        vm.expectRevert();
        this.decryptAs("stranger", salaryHandle);
    }

    // ---------- v1.1: ERC-7984 真实代币充值 ----------

    function test_fund_requiresTokenOperator() public {
        // 撤销 operator 授权后，fund 应该被合约拒绝
        vm.prank(boss);
        token.setOperator(address(payroll), 0);

        (externalEuint64 enc, bytes memory proof) = encryptUint64(1000, address(payroll), boss);
        vm.prank(boss);
        vm.expectRevert(ConfidentialPayroll.NotTokenOperator.selector);
        payroll.fund(enc, proof);
    }

    function test_fund_onlyEmployer() public {
        (externalEuint64 enc, bytes memory proof) = encryptUint64(1000, address(payroll), alice);
        vm.prank(alice);
        vm.expectRevert(ConfidentialPayroll.NotEmployer.selector);
        payroll.fund(enc, proof);
    }

    function test_fund_movesRealConfidentialTokens() public {
        _fund(10000);

        // 账本：_pool = 10000；链上真余额：payroll 合约 10000、雇主 90000
        assertEq(decrypt(payroll.pool(), address(payroll), "boss"), 10000);
        assertEq(_decContractTokenBal(), 10000);
        assertEq(_decBossTokenBal(), 90000);

        // 雇主的代币余额句柄确实被扣减（不是内部计数器）
        assertEq(decrypt(token.confidentialBalanceOf(boss), address(token), "boss"), 90000);
    }

    function test_fund_countsOnlyWhatWasActuallyTransferred() public {
        // 雇主的 cUSDCMock 余额只有 100000；fund 200000 时 token 实际只转 0（ERC-7984 余额不足转 0 而非 revert）
        _fund(200_000);

        // 账本池子记的是「实际到账」= 0（已初始化的加密 0），不是 200000
        assertEq(decrypt(payroll.pool(), address(payroll), "boss"), 0);
        assertEq(_decBossTokenBal(), 100_000);

        // 再充 1000：池子 = 1000
        _fund(1000);
        assertEq(decrypt(payroll.pool(), address(payroll), "boss"), 1000);
        assertEq(_decContractTokenBal(), 1000);
        assertEq(_decBossTokenBal(), 99_000);
    }

    // ---------- 发薪 / 领取 + 真实 ERC-7984 结算 ----------

    function test_payAndClaim_movesRealTokens() public {
        _fund(10000);
        _setSalary(alice, 3000);

        _pay(alice);

        assertTrue(decrypt(payroll.lastPaySuccessOf(alice), address(payroll), "boss"));
        assertEq(decrypt(payroll.claimableOf(alice), address(payroll), aliceKey), 3000);
        assertEq(decrypt(payroll.pool(), address(payroll), "boss"), 7000);

        // 发薪只是「预留」：此时员工钱包余额还是 0（句柄未初始化），合约仍托管 10000
        assertEq(_tokenBalRaw(alice), bytes32(0));
        assertEq(_decContractTokenBal(), 10000);

        _claim(alice);

        // claim 触发真实 confidentialTransfer：合约 → 员工
        assertEq(_decAliceTokenBal(), 3000);
        assertEq(_decContractTokenBal(), 7000);
        assertEq(decrypt(payroll.withdrawnOf(alice), address(payroll), aliceKey), 3000);
        assertEq(euint64.unwrap(payroll.claimableOf(alice)), bytes32(0));
        // 池子在发薪时已扣，claim 不再重复扣
        assertEq(decrypt(payroll.pool(), address(payroll), "boss"), 7000);
    }

    function test_payTwice_accumulates_andSingleClaimPaysAll() public {
        _fund(10000);
        _setSalary(alice, 3000);

        _pay(alice);
        _pay(alice);

        assertEq(decrypt(payroll.claimableOf(alice), address(payroll), aliceKey), 6000);
        assertEq(decrypt(payroll.pool(), address(payroll), "boss"), 4000);

        _claim(alice);

        assertEq(decrypt(payroll.withdrawnOf(alice), address(payroll), aliceKey), 6000);
        assertEq(_decAliceTokenBal(), 6000);
        assertEq(_decContractTokenBal(), 4000);
    }

    function test_claim_twice_revertsNothingToClaim() public {
        _fund(10000);
        _setSalary(alice, 3000);
        _pay(alice);
        _claim(alice);

        vm.prank(alice);
        vm.expectRevert(ConfidentialPayroll.NothingToClaim.selector);
        payroll.claim();

        // 余额没有被重复打款
        assertEq(_decAliceTokenBal(), 3000);
        assertEq(decrypt(payroll.withdrawnOf(alice), address(payroll), aliceKey), 3000);
    }

    function test_claim_withoutPayroll_revertsNothingToClaim() public {
        _setSalary(alice, 3000); // 只是设了月薪，还没发过薪
        vm.prank(alice);
        vm.expectRevert(ConfidentialPayroll.NothingToClaim.selector);
        payroll.claim();
    }

    function test_nonEmployerCannotPay() public {
        _fund(10000);
        _setSalary(alice, 3000);

        vm.prank(alice);
        vm.expectRevert(ConfidentialPayroll.NotEmployer.selector);
        payroll.paySalary(alice);
    }

    function test_nonEmployeeCannotClaim() public {
        address stranger = makeAddr("stranger");
        vm.prank(stranger);
        vm.expectRevert(ConfidentialPayroll.NotEmployee.selector);
        payroll.claim();
    }

    // ---------- v1: 资金池余额校验（沿用，数据源换成 _pool 记账 + 真实代币托管） ----------

    function test_paySalary_insufficientPool_paysZeroThenSucceedsAfterFunding() public {
        _fund(1000);
        _setSalary(alice, 3000);

        _pay(alice); // 池子 1000 < 月薪 3000 → 本次发 0

        assertFalse(decrypt(payroll.lastPaySuccessOf(alice), address(payroll), "boss"));
        assertEq(decrypt(payroll.claimableOf(alice), address(payroll), aliceKey), 0);
        assertEq(decrypt(payroll.pool(), address(payroll), "boss"), 1000);

        // 钱没动：合约仍 1000，员工 0（句柄未初始化）
        assertEq(_decContractTokenBal(), 1000);
        assertEq(_tokenBalRaw(alice), bytes32(0));

        _fund(2000); // 池子补到 3000
        _pay(alice);

        assertTrue(decrypt(payroll.lastPaySuccessOf(alice), address(payroll), "boss"));
        assertEq(decrypt(payroll.claimableOf(alice), address(payroll), aliceKey), 3000);
        assertEq(decrypt(payroll.pool(), address(payroll), "boss"), 0);

        _claim(alice);
        assertEq(_decAliceTokenBal(), 3000);
        assertEq(_decContractTokenBal(), 0);
    }

    function test_paySalary_withoutFunding_paysZero() public {
        _setSalary(alice, 3000);

        _pay(alice); // 池子从未充值

        assertFalse(decrypt(payroll.lastPaySuccessOf(alice), address(payroll), "boss"));
        assertEq(decrypt(payroll.claimableOf(alice), address(payroll), aliceKey), 0);
        assertEq(euint64.unwrap(payroll.pool()), bytes32(0)); // 池子仍为未初始化
    }

    // ---------- v1.1: 批量发薪 ----------

    function test_paySalaryBatch_paysAllEmployees() public {
        _fund(10000);
        _setSalary(alice, 3000);
        _setSalary(bob, 2000);

        address[] memory list = new address[](2);
        list[0] = alice;
        list[1] = bob;

        vm.prank(boss);
        payroll.paySalaryBatch(list);

        assertEq(decrypt(payroll.claimableOf(alice), address(payroll), aliceKey), 3000);
        assertEq(decrypt(payroll.claimableOf(bob), address(payroll), bobKey), 2000);
        assertEq(decrypt(payroll.pool(), address(payroll), "boss"), 5000);
        assertTrue(decrypt(payroll.lastPaySuccessOf(alice), address(payroll), "boss"));
        assertTrue(decrypt(payroll.lastPaySuccessOf(bob), address(payroll), "boss"));

        _claim(alice);
        _claim(bob);

        assertEq(_decAliceTokenBal(), 3000);
        assertEq(_decBobTokenBal(), 2000);
        assertEq(_decContractTokenBal(), 5000);
    }

    function test_paySalaryBatch_emptyReverts() public {
        address[] memory list = new address[](0);
        vm.prank(boss);
        vm.expectRevert(ConfidentialPayroll.EmptyBatch.selector);
        payroll.paySalaryBatch(list);
    }

    function test_paySalaryBatch_tooLargeReverts() public {
        address[] memory list = new address[](11);
        for (uint256 i = 0; i < 11; ++i) {
            list[i] = address(uint160(0x1000 + i));
        }
        vm.prank(boss);
        vm.expectRevert(ConfidentialPayroll.BatchTooLarge.selector);
        payroll.paySalaryBatch(list);
    }

    function test_paySalaryBatch_nonEmployeeReverts() public {
        _fund(10000);
        _setSalary(alice, 3000);
        address[] memory list = new address[](2);
        list[0] = alice;
        list[1] = makeAddr("stranger");
        vm.prank(boss);
        vm.expectRevert(ConfidentialPayroll.NotEmployee.selector);
        payroll.paySalaryBatch(list);
    }

    function test_paySalaryBatch_onlyEmployer() public {
        address[] memory list = new address[](1);
        list[0] = alice;
        vm.prank(alice);
        // v1.2: batch payroll is callable by the employer or a registered AI agent contract only
        vm.expectRevert(ConfidentialPayroll.NotEmployerOrAgent.selector);
        payroll.paySalaryBatch(list);
    }

    // ---------- v1: 选择性披露（快照式） ----------

    function test_discloseTo_employeeGrantsAuditorSnapshotAccess() public {
        _fund(10000);
        _setSalary(alice, 3000);
        _pay(alice);

        euint64 salaryHandle = payroll.salaryOf(alice);
        euint64 claimableHandle = payroll.claimableOf(alice);

        // 披露前：auditor 不能解密
        assertFalse(_isAllowed(salaryHandle, auditor));
        assertFalse(_isAllowed(claimableHandle, auditor));
        vm.expectRevert();
        this.decryptAs("auditor", salaryHandle);

        // 员工 alice 主动把当前快照披露给 auditor
        vm.prank(alice);
        payroll.discloseTo(auditor);

        // 披露后：auditor 可解密月薪 3000 与待领 3000；未产生的 withdrawn 句柄仍为 0
        assertEq(decrypt(payroll.salaryOf(alice), address(payroll), auditorKey), 3000);
        assertEq(decrypt(payroll.claimableOf(alice), address(payroll), auditorKey), 3000);
        assertEq(euint64.unwrap(payroll.withdrawnOf(alice)), bytes32(0));
    }

    function test_disclosure_isSnapshotOnly() public {
        _fund(10000);
        _setSalary(alice, 3000);

        vm.prank(alice);
        payroll.discloseTo(auditor); // 此时 claimable 还没产生

        _pay(alice); // 产生新的 claimable 句柄

        // 新句柄不在披露范围内，auditor 不能解密新的待领余额
        euint64 claimableHandle = payroll.claimableOf(alice);
        assertFalse(_isAllowed(claimableHandle, auditor));
        vm.expectRevert();
        this.decryptAs("auditor", claimableHandle);

        // 但月薪句柄没变，之前披露的仍然有效
        assertEq(decrypt(payroll.salaryOf(alice), address(payroll), auditorKey), 3000);
    }

    function test_discloseTo_nonEmployeeReverts() public {
        vm.prank(auditor);
        vm.expectRevert(ConfidentialPayroll.NotEmployee.selector);
        payroll.discloseTo(alice);
    }

    function test_disclosePoolToAuditor() public {
        // 未指定 auditor → revert
        vm.prank(boss);
        vm.expectRevert(ConfidentialPayroll.NoAuditor.selector);
        payroll.disclosePoolToAuditor();

        // 只有雇主能设 auditor
        vm.prank(alice);
        vm.expectRevert(ConfidentialPayroll.NotEmployer.selector);
        payroll.setAuditor(auditor);

        vm.prank(boss);
        payroll.setAuditor(auditor);
        assertEq(payroll.auditor(), auditor);

        // 池子还没充过值 → revert
        vm.prank(boss);
        vm.expectRevert(ConfidentialPayroll.PoolNotFunded.selector);
        payroll.disclosePoolToAuditor();

        _fund(5000);

        // 披露前 auditor 不能解密池子
        euint64 poolHandle = payroll.pool();
        assertFalse(_isAllowed(poolHandle, auditor));

        // 只有雇主能披露池子
        vm.prank(alice);
        vm.expectRevert(ConfidentialPayroll.NotEmployer.selector);
        payroll.disclosePoolToAuditor();

        vm.prank(boss);
        payroll.disclosePoolToAuditor();

        assertEq(decrypt(payroll.pool(), address(payroll), auditorKey), 5000);
    }

    // ---------- v1.1: 可选公开可验证标志 ----------

    function test_publishLastPayResult_makesFlagPublic() public {
        _fund(10000);
        _setSalary(alice, 3000);

        // 还没有发薪记录 → revert
        vm.prank(boss);
        vm.expectRevert(ConfidentialPayroll.NoPayrollRecord.selector);
        payroll.publishLastPayResult(alice);

        _pay(alice);

        assertFalse(payroll.isLastPayResultPublic(alice));

        // 只有雇主能公开
        vm.prank(alice);
        vm.expectRevert(ConfidentialPayroll.NotEmployer.selector);
        payroll.publishLastPayResult(alice);

        vm.prank(boss);
        payroll.publishLastPayResult(alice);

        assertTrue(payroll.isLastPayResultPublic(alice));
        // 公开后：任何地址都能通过公开解密（relayer publicDecrypt 流程）拿到这个布尔值 true
        assertTrue(decryptPublic(payroll.lastPaySuccessOf(alice)));

        // 另一个未公开的员工的标志仍然只能由雇主解密（公开解密会失败）
        _setSalary(bob, 2000);
        _pay(bob);
        assertFalse(payroll.isLastPayResultPublic(bob));
    }

    // ---------- v1.2: AI agent role ----------

    function test_setAgent_onlyEmployer() public {
        address agent = makeAddr("agent");
        vm.prank(alice);
        vm.expectRevert(ConfidentialPayroll.NotEmployer.selector);
        payroll.setAgent(agent, true);

        vm.prank(boss);
        payroll.setAgent(agent, true);
        assertTrue(payroll.isAgent(agent));

        vm.prank(boss);
        payroll.setAgent(agent, false);
        assertFalse(payroll.isAgent(agent));
    }

    function test_setAgent_rejectsZeroAddress() public {
        vm.prank(boss);
        vm.expectRevert(ConfidentialPayroll.ZeroAddress.selector);
        payroll.setAgent(address(0), true);
    }

    function test_setAgent_emitsEvent() public {
        address agent = makeAddr("agent");
        vm.expectEmit(true, false, false, true, address(payroll));
        emit AgentUpdated(agent, true);
        vm.prank(boss);
        payroll.setAgent(agent, true);
    }

    function test_agentCanPaySalaryBatch() public {
        address agent = makeAddr("agent");
        vm.prank(boss);
        payroll.setAgent(agent, true);

        _fund(10000);
        _setSalary(alice, 3000);
        _setSalary(bob, 2000);

        address[] memory who = new address[](2);
        who[0] = alice;
        who[1] = bob;

        vm.prank(agent);
        payroll.paySalaryBatch(who);

        assertEq(decrypt(payroll.pool(), address(payroll), "boss"), 5000);
        assertEq(decrypt(payroll.claimableOf(alice), address(payroll), aliceKey), 3000);
        assertEq(decrypt(payroll.claimableOf(bob), address(payroll), bobKey), 2000);
    }

    function test_agentCannotCallEmployerOnlyFunctions() public {
        address agent = makeAddr("agent");
        vm.prank(boss);
        payroll.setAgent(agent, true);

        _fund(10000);
        _setSalary(alice, 3000);

        // single paySalary stays employer-only
        vm.prank(agent);
        vm.expectRevert(ConfidentialPayroll.NotEmployer.selector);
        payroll.paySalary(alice);

        // funding stays employer-only
        (externalEuint64 enc, bytes memory proof) = encryptUint64(1000, address(payroll), boss);
        vm.prank(agent);
        vm.expectRevert(ConfidentialPayroll.NotEmployer.selector);
        payroll.fund(enc, proof);

        // salary management stays employer-only
        (externalEuint64 enc2, bytes memory proof2) = encryptUint64(9999, address(payroll), boss);
        vm.prank(agent);
        vm.expectRevert(ConfidentialPayroll.NotEmployer.selector);
        payroll.setEmployeeSalary(bob, enc2, proof2);

        // auditor management stays employer-only
        vm.prank(agent);
        vm.expectRevert(ConfidentialPayroll.NotEmployer.selector);
        payroll.setAuditor(agent);
    }

    function test_unregisteredAgentCannotPayBatch() public {
        _fund(10000);
        _setSalary(alice, 3000);
        address[] memory who = new address[](1);
        who[0] = alice;

        vm.prank(alice);
        vm.expectRevert(ConfidentialPayroll.NotEmployerOrAgent.selector);
        payroll.paySalaryBatch(who);

        // revoked agent loses access
        address agent = makeAddr("agent");
        vm.prank(boss);
        payroll.setAgent(agent, true);
        vm.prank(boss);
        payroll.setAgent(agent, false);
        vm.prank(agent);
        vm.expectRevert(ConfidentialPayroll.NotEmployerOrAgent.selector);
        payroll.paySalaryBatch(who);
    }

    function test_agentBatchPay_emptyAndTooLargeStillGuarded() public {
        address agent = makeAddr("agent");
        vm.prank(boss);
        payroll.setAgent(agent, true);

        address[] memory empty = new address[](0);
        vm.prank(agent);
        vm.expectRevert(ConfidentialPayroll.EmptyBatch.selector);
        payroll.paySalaryBatch(empty);

        address[] memory tooMany = new address[](11);
        for (uint256 i = 0; i < 11; ++i) tooMany[i] = makeAddr(string(abi.encodePacked("e", i)));
        vm.prank(agent);
        vm.expectRevert(ConfidentialPayroll.BatchTooLarge.selector);
        payroll.paySalaryBatch(tooMany);
    }

    function test_employeesListGetters() public {
        assertEq(payroll.employeesCount(), 0);
        _setSalary(alice, 3000);
        _setSalary(bob, 2000);
        // updating a salary does not duplicate the employee entry
        _setSalary(alice, 3500);

        assertEq(payroll.employeesCount(), 2);
        assertEq(payroll.employeeAt(0), alice);
        assertEq(payroll.employeeAt(1), bob);

        address[] memory list = payroll.employees();
        assertEq(list.length, 2);
        assertEq(list[0], alice);
        assertEq(list[1], bob);
    }
}
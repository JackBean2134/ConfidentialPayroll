// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {ConfidentialPayroll} from "../src/ConfidentialPayroll.sol";
import {PayrollAgent} from "../src/PayrollAgent.sol";

/// @notice BSC 测试网部署脚本（v1.2：ConfidentialPayroll + PayrollAgent 策略网关）
/// @dev    forge script script/Deploy.s.sol:Deploy --rpc-url $BSC_TESTNET_RPC --broadcast --legacy --gas-price 1000000000
///         可选环境变量：
///           CUSDCMOCK_ADDRESS        默认 Zama 官方 BSC Testnet cUSDCMock
///           AGENT_EXECUTOR_ADDRESS   AI Agent 执行密钥地址（默认 = 部署者，仅演示用）
///           AGENT_MAX_BATCH          单次批量上限（默认 5）
///           AGENT_COOLDOWN           两次自动结算的最小间隔秒数（默认 60）
contract Deploy is Script {
    /// @dev Zama 官方 BSC Testnet cUSDCMock（底层 USDCMock 的机密包装，rate = 1）
    address internal constant BSC_TESTNET_CUSDCMOCK = 0xbD875FBC6048461f703691793049Da082CeF9e78;

    function run() external returns (ConfidentialPayroll payroll, PayrollAgent agent) {
        uint256 pk = vm.envUint("PRIVATE_KEY");
        address deployer = vm.addr(pk);
        address token = vm.envOr("CUSDCMOCK_ADDRESS", BSC_TESTNET_CUSDCMOCK);
        address executor = vm.envOr("AGENT_EXECUTOR_ADDRESS", deployer);
        uint16 maxBatch = uint16(vm.envOr("AGENT_MAX_BATCH", uint256(5)));
        uint32 cooldown = uint32(vm.envOr("AGENT_COOLDOWN", uint256(60)));

        console.log("deployer:", deployer);
        console.log("cUSDCMock:", token);
        console.log("agent executor:", executor);

        vm.startBroadcast(pk);
        payroll = new ConfidentialPayroll(token);
        agent = new PayrollAgent(address(payroll), executor, maxBatch, cooldown);
        payroll.setAgent(address(agent), true);
        vm.stopBroadcast();

        console.log("ConfidentialPayroll:", address(payroll));
        console.log("PayrollAgent:", address(agent));
        console.log("payroll.employer():", payroll.employer());
        console.log("payroll.token():", payroll.token());
        console.log("agent.payroll():", agent.payroll());
        console.log("agent.owner():", agent.owner());
        console.log("agent.executor():", agent.executor());
        console.log("protocolId:", payroll.confidentialProtocolId());
    }
}
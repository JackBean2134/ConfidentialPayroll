// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {ConfidentialPayroll} from "../src/ConfidentialPayroll.sol";

/// @notice BSC 测试网部署脚本（v1.1：构造函数需要传入 ERC-7984 cUSDCMock 地址）
/// @dev    forge script script/Deploy.s.sol:Deploy --rpc-url $BSC_TESTNET_RPC --broadcast --legacy --gas-price 1000000000
contract Deploy is Script {
    /// @dev Zama 官方 BSC Testnet cUSDCMock（底层 USDCMock 的机密包装，rate = 1）
    address internal constant BSC_TESTNET_CUSDCMOCK = 0xbD875FBC6048461f703691793049Da082CeF9e78;

    function run() external returns (ConfidentialPayroll payroll) {
        uint256 pk = vm.envUint("PRIVATE_KEY");
        address token = vm.envOr("CUSDCMOCK_ADDRESS", BSC_TESTNET_CUSDCMOCK);
        console.log("deployer:", vm.addr(pk));
        console.log("cUSDCMock:", token);

        vm.startBroadcast(pk);
        payroll = new ConfidentialPayroll(token);
        vm.stopBroadcast();

        console.log("ConfidentialPayroll:", address(payroll));
        console.log("employer:", payroll.employer());
        console.log("token:", payroll.token());
        console.log("protocolId:", payroll.confidentialProtocolId());
    }
}
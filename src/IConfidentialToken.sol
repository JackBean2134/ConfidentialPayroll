// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {euint64} from "@fhevm/solidity/lib/FHE.sol";

/// @notice Minimal ERC-7984 (confidential fungible token) interface used by ConfidentialPayroll.
/// @dev    Matches OpenZeppelin `IERC7984` (confidential-contracts v0.5.x) / cUSDCMock on BSC testnet.
interface IConfidentialToken {
    /// @notice Encrypted balance of `account` (handle, ACL-granted to the account and the token itself).
    function confidentialBalanceOf(address account) external view returns (euint64);

    /// @notice Transfer `amount` (ciphertext handle, caller must already be ACL-allowed on it) to `to`.
    /// @return transferred The amount actually transferred (0 if balance was insufficient).
    function confidentialTransfer(address to, euint64 amount) external returns (euint64);

    /// @notice Transfer `amount` from `from` to `to`; caller must be an operator of `from` and ACL-allowed on `amount`.
    function confidentialTransferFrom(address from, address to, euint64 amount) external returns (euint64);

    /// @notice Whether `spender` is an operator (delegated spender) of `holder`.
    function isOperator(address holder, address spender) external view returns (bool);

    /// @notice Authorize `operator` to move holder's tokens until `until` (unix timestamp).
    function setOperator(address operator, uint48 until) external;
}
// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, ebool, euint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";

/// @notice Minimal ERC-7984-like confidential token used ONLY in unit tests.
/// @dev    Mirrors the relevant semantics of OpenZeppelin `ERC7984`:
///         - encrypted balances, operators, `confidentialTransfer(to, euint64)`, `confidentialTransferFrom(from, to, euint64)`
///         - transfer of an amount larger than the balance transfers encrypted 0 instead of reverting
///         - ACL grants: balance handle -> holder & token; transferred handle -> from, to & token
contract MockConfidentialToken is ZamaBscConfig {
    mapping(address => euint64) private _balances;
    mapping(address => mapping(address => uint48)) private _operators;

    event ConfidentialTransfer(address indexed from, address indexed to, euint64 indexed amount);
    event OperatorSet(address indexed holder, address indexed operator, uint48 until);

    error ERC7984UnauthorizedSpender(address holder, address spender);
    error ERC7984UnauthorizedUseOfEncryptedAmount(euint64 amount, address user);

    // ---------- test helpers ----------

    /// @notice Plaintext mint for tests only (in production cUSDCMock is minted by wrapping USDCMock).
    function mint(address to, uint64 amount) external {
        euint64 minted = FHE.asEuint64(amount);
        FHE.allowThis(minted);
        euint64 prev = _balances[to];
        euint64 next = FHE.isInitialized(prev) ? FHE.add(prev, minted) : minted;
        FHE.allowThis(next);
        FHE.allow(next, to);
        _balances[to] = next;
        emit ConfidentialTransfer(address(0), to, next);
    }

    // ---------- ERC-7984 surface ----------

    function confidentialBalanceOf(address account) external view returns (euint64) {
        return _balances[account];
    }

    function isOperator(address holder, address spender) public view returns (bool) {
        return holder == spender || block.timestamp <= _operators[holder][spender];
    }

    function setOperator(address operator, uint48 until) external {
        _operators[msg.sender][operator] = until;
        emit OperatorSet(msg.sender, operator, until);
    }

    function confidentialTransfer(address to, euint64 amount) external returns (euint64) {
        if (!FHE.isAllowed(amount, msg.sender)) revert ERC7984UnauthorizedUseOfEncryptedAmount(amount, msg.sender);
        return _transfer(msg.sender, to, amount);
    }

    function confidentialTransferFrom(address from, address to, euint64 amount) external returns (euint64) {
        if (!FHE.isAllowed(amount, msg.sender)) revert ERC7984UnauthorizedUseOfEncryptedAmount(amount, msg.sender);
        if (!isOperator(from, msg.sender)) revert ERC7984UnauthorizedSpender(from, msg.sender);
        euint64 transferred = _transfer(from, to, amount);
        FHE.allowTransient(transferred, msg.sender);
        return transferred;
    }

    // ---------- internals ----------

    function _transfer(address from, address to, euint64 amount) internal returns (euint64 transferred) {
        if (from == address(0)) revert ERC7984UnauthorizedSpender(from, msg.sender);
        if (to == address(0)) revert ERC7984UnauthorizedSpender(to, msg.sender);
        return _update(from, to, amount);
    }

    /// @dev Same semantics as OZ ERC7984._update: insufficient balance => transferred = encrypted 0.
    function _update(address from, address to, euint64 amount) internal returns (euint64 transferred) {
        ebool success = FHE.asEbool(true);
        FHE.allowThis(success);

        if (from != address(0)) {
            euint64 bal = _balances[from];
            if (FHE.isInitialized(bal)) {
                success = FHE.ge(bal, amount);
                FHE.allowThis(success);
                euint64 debited = FHE.select(success, amount, FHE.asEuint64(0));
                FHE.allowThis(debited);
                euint64 nextBal = FHE.sub(bal, debited);
                FHE.allowThis(nextBal);
                FHE.allow(nextBal, from);
                _balances[from] = nextBal;
            } else {
                success = FHE.asEbool(false);
                FHE.allowThis(success);
            }
        }

        transferred = FHE.select(success, amount, FHE.asEuint64(0));
        FHE.allowThis(transferred);

        if (to != address(0)) {
            euint64 toBal = _balances[to];
            euint64 nextTo = FHE.isInitialized(toBal) ? FHE.add(toBal, transferred) : transferred;
            FHE.allowThis(nextTo);
            FHE.allow(nextTo, to);
            _balances[to] = nextTo;
        }

        if (from != address(0)) FHE.allow(transferred, from);
        if (to != address(0)) FHE.allow(transferred, to);

        emit ConfidentialTransfer(from, to, transferred);
    }
}
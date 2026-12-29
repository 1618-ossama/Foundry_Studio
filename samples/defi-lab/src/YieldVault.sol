// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Token} from "./Token.sol";

/// @notice Tokenised vault in the style of ERC-4626: assets in, shares out, and the shares are worth
/// whatever the vault holds. Yield is simply more asset arriving in the vault.
/// Simplifications: no mint() or withdraw(), shares cannot be transferred, no fees.
/// This one is vulnerable to the first-depositor inflation attack: see YieldVaultGuarded.
contract YieldVault {
    Token public immutable asset;
    uint256 public totalSupply;
    mapping(address holder => uint256) public balanceOf;

    event Deposit(address indexed sender, address indexed owner, uint256 assets, uint256 shares);
    event Withdraw(address indexed sender, address indexed owner, uint256 assets, uint256 shares);

    constructor(Token asset_) {
        asset = asset_;
    }

    /// @dev Read from the balance, so a plain transfer to the vault raises the share price.
    function totalAssets() public view returns (uint256) {
        return asset.balanceOf(address(this));
    }

    /// @dev Shares and assets counted as if they were always there. None in the naive vault.
    function _virtual() internal view virtual returns (uint256 shares, uint256 assets) {
        return (0, 0);
    }

    /// @notice The number of share wei that count as one share.
    function shareUnit() public view virtual returns (uint256) {
        return 1e18;
    }

    function convertToShares(uint256 assets) public view returns (uint256) {
        (uint256 vs, uint256 va) = _virtual();
        uint256 supply = totalSupply + vs;
        // Rounds down. In an empty naive vault the first depositor sets the rate at 1:1.
        return supply == 0 ? assets : (assets * supply) / (totalAssets() + va);
    }

    function convertToAssets(uint256 shares) public view returns (uint256) {
        (uint256 vs, uint256 va) = _virtual();
        uint256 supply = totalSupply + vs;
        return supply == 0 ? shares : (shares * (totalAssets() + va)) / supply;
    }

    /// @notice Assets one whole share redeems for.
    function sharePrice() external view returns (uint256) {
        return convertToAssets(shareUnit());
    }

    function deposit(uint256 assets, address receiver) external returns (uint256 shares) {
        // Priced before the assets arrive.
        shares = convertToShares(assets);
        asset.transferFrom(msg.sender, address(this), assets);
        totalSupply += shares;
        balanceOf[receiver] += shares;
        emit Deposit(msg.sender, receiver, assets, shares);
    }

    function redeem(uint256 shares, address receiver) external returns (uint256 assets) {
        assets = convertToAssets(shares);
        balanceOf[msg.sender] -= shares;
        totalSupply -= shares;
        asset.transfer(receiver, assets);
        emit Withdraw(msg.sender, msg.sender, assets, shares);
    }
}

/// @notice The usual fix (as in OpenZeppelin's ERC4626): 10**offset virtual shares against one
/// virtual wei of assets. A donation is now shared with the virtual shares, so the attacker loses
/// money, and rounding can only cost the victim a fraction 10**-offset as much.
contract YieldVaultGuarded is YieldVault {
    uint8 public immutable offset;

    constructor(Token asset_, uint8 offset_) YieldVault(asset_) {
        require(offset_ <= 18, "offset too large");
        offset = offset_;
    }

    function _virtual() internal view override returns (uint256, uint256) {
        return (10 ** offset, 1);
    }

    function shareUnit() public view override returns (uint256) {
        return 1e18 * 10 ** offset;
    }
}

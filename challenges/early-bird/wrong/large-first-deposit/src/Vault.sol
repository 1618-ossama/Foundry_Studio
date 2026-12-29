// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Token} from "./Token.sol";

/// @notice Pools a token. Shares are a claim on a part of everything the vault holds.
contract Vault {
    Token public immutable asset;

    uint256 public totalSupply;
    mapping(address owner => uint256) public balanceOf;

    event Deposit(address indexed owner, uint256 assets, uint256 shares);
    event Redeem(address indexed owner, uint256 assets, uint256 shares);

    error NoShares();

    constructor(Token asset_) {
        asset = asset_;
    }

    /// @notice Everything the vault holds, including rewards sent to it.
    function totalAssets() public view returns (uint256) {
        return asset.balanceOf(address(this));
    }

    /// @notice How many shares a deposit of `assets` would get now.
    function previewDeposit(uint256 assets) public view returns (uint256) {
        // The first deposit sets the rate: one share for one unit of the token.
        if (totalSupply == 0) return assets;
        return assets * totalSupply / totalAssets();
    }

    /// @notice How many tokens `shares` would get now.
    function previewRedeem(uint256 shares) public view returns (uint256) {
        if (totalSupply == 0) return shares;
        return shares * totalAssets() / totalSupply;
    }

    /// @notice Takes `assets` from you and gives you shares for them. Approve the vault first.
    function deposit(uint256 assets) external returns (uint256 shares) {
        // Nobody starts the vault with dust.
        require(totalSupply != 0 || assets >= 1e18, "first deposit too small");
        shares = previewDeposit(assets);
        // Never take tokens and give nothing back.
        if (shares == 0) revert NoShares();
        totalSupply += shares;
        balanceOf[msg.sender] += shares;
        emit Deposit(msg.sender, assets, shares);
        require(asset.transferFrom(msg.sender, address(this), assets), "transfer failed");
    }

    /// @notice Burns your shares and sends you their part of the vault.
    function redeem(uint256 shares) external returns (uint256 assets) {
        assets = previewRedeem(shares);
        balanceOf[msg.sender] -= shares;
        totalSupply -= shares;
        emit Redeem(msg.sender, assets, shares);
        require(asset.transfer(msg.sender, assets), "transfer failed");
    }
}

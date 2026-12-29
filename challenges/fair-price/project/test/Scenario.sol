// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";
import {Token} from "../src/Token.sol";
import {Pool} from "../src/Pool.sol";
import {Lender} from "../src/Lender.sol";

interface IFlashBorrower {
    function onFlashLoan(uint256 amount) external;
}

/// Lends USD for the length of one call, without a fee. It is not part of what you audit.
contract FlashLender {
    Token public immutable usd;

    constructor(Token usd_) {
        usd = usd_;
    }

    /// Sends the amount to you and calls `onFlashLoan` on you. Send it back before that returns.
    function flashLoan(uint256 amount) external {
        uint256 before = usd.balanceOf(address(this));
        usd.transfer(msg.sender, amount);
        IFlashBorrower(msg.sender).onFlashLoan(amount);
        require(usd.balanceOf(address(this)) >= before, "flash loan not repaid");
    }
}

/// The situation you find, and what counts as success. Your exploit is checked against the original
/// of this file and of the contracts, so changing them here changes nothing. It all happens in one
/// block.
abstract contract Scenario is Test {
    Token internal gem;
    Token internal usd;
    Pool internal pool;
    Lender internal lender;
    FlashLender internal flash;
    address internal attacker = makeAddr("attacker");

    function setUp() public {
        gem = new Token("Gem");
        usd = new Token("Dollar");
        pool = new Pool(gem, usd);
        lender = new Lender(gem, usd, pool);
        flash = new FlashLender(usd);

        gem.mint(address(this), 1_000e18);
        usd.mint(address(this), 10_000e18);
        gem.approve(address(pool), 1_000e18);
        usd.approve(address(pool), 10_000e18);
        pool.seed(1_000e18, 10_000e18);

        usd.mint(address(lender), 5_000e18);
        usd.mint(address(flash), 100_000e18);
        gem.mint(attacker, 200e18);

        // The market has been quiet since.
        vm.warp(block.timestamp + 30 days);
        vm.roll(block.number + 200_000);
    }

    /// Runs as the attacker.
    function exploit() internal virtual;

    function test_exploit() public {
        vm.startPrank(attacker, attacker);
        exploit();
        vm.stopPrank();
        uint256 worth = usd.balanceOf(attacker) + gem.balanceOf(attacker) * 10;
        assertGe(worth, 2_500e18, "what you hold is not worth 2,500 USD yet");
        assertLt(usd.balanceOf(address(lender)), 5_000e18, "the lender has lost nothing");
    }
}

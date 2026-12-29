// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Amm} from "./Amm.sol";
import {Token} from "./Token.sol";

/// @notice Lends its whole balance of one token for the length of one transaction, in the style of
/// ERC-3156. Simplifications: a single token, and nobody can withdraw the liquidity or the fees.
contract FlashLender {
    bytes32 public constant CALLBACK = keccak256("ERC3156FlashBorrower.onFlashLoan");
    Token public immutable token;
    uint256 public immutable feeBps;

    event FlashLoan(address indexed receiver, uint256 amount, uint256 fee);

    error NotRepaid(uint256 owed, uint256 available);
    error BadCallback();

    constructor(Token token_, uint256 feeBps_) {
        token = token_;
        feeBps = feeBps_;
    }

    /// @dev Rounded up, so a small loan is never free.
    function flashFee(uint256 amount) public view returns (uint256) {
        return (amount * feeBps + 9_999) / 10_000;
    }

    /// @param receiver Any contract with the onFlashLoan function that Arbitrageur has below (ERC-3156
    /// describes it as an interface).
    function flashLoan(address receiver, uint256 amount, bytes calldata data) external {
        uint256 fee = flashFee(amount);
        token.transfer(receiver, amount);
        bytes32 answer = Arbitrageur(receiver).onFlashLoan(msg.sender, token, amount, fee, data);
        if (answer != CALLBACK) revert BadCallback();
        // Reverting here also undoes the transfer above and everything the borrower did with it.
        uint256 available = token.balanceOf(receiver);
        if (available < amount + fee) revert NotRepaid(amount + fee, available);
        token.transferFrom(receiver, address(this), amount + fee);
        emit FlashLoan(receiver, amount, fee);
    }
}

/// @notice Borrows, buys the other token where it is cheap, sells it where it is dear, repays and
/// keeps the difference. It holds no capital of its own. Simplification: two pools of one kind, and
/// the size of the trade is chosen off chain.
contract Arbitrageur {
    address public immutable owner;
    FlashLender public immutable lender;

    event Arbitrage(uint256 borrowed, uint256 fee, uint256 profit);

    error NotAllowed();
    error Unprofitable(uint256 profit, uint256 minProfit);

    constructor(FlashLender lender_) {
        owner = msg.sender;
        lender = lender_;
    }

    function run(Amm buyOn, Amm sellOn, uint256 amount, uint256 minProfit) external returns (uint256 profit) {
        if (msg.sender != owner) revert NotAllowed();
        Token token = lender.token();
        lender.flashLoan(address(this), amount, abi.encode(buyOn, sellOn));
        profit = token.balanceOf(address(this));
        if (profit < minProfit) revert Unprofitable(profit, minProfit);
        token.transfer(owner, profit);
        emit Arbitrage(amount, lender.flashFee(amount), profit);
    }

    function onFlashLoan(address initiator, Token token, uint256 amount, uint256 fee, bytes calldata data)
        external
        returns (bytes32)
    {
        // Anyone can ask a lender to call any borrower: accept only loans this contract started.
        if (msg.sender != address(lender) || initiator != address(this)) revert NotAllowed();
        (Amm buyOn, Amm sellOn) = abi.decode(data, (Amm, Amm));
        bool isToken0 = address(token) == address(buyOn.token0());
        Token other = isToken0 ? buyOn.token1() : buyOn.token0();
        token.approve(address(buyOn), amount);
        uint256 bought = buyOn.swap(isToken0, amount, 0);
        other.approve(address(sellOn), bought);
        sellOn.swap(!isToken0, bought, 0);
        token.approve(address(lender), amount + fee);
        return lender.CALLBACK();
    }
}

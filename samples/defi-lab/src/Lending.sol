// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Token} from "./Token.sol";

/// @notice Price feed whose answer the simulation controls directly.
contract Oracle {
    /// Debt-token units per collateral token, scaled by 1e18.
    uint256 public price;

    event PriceUpdated(uint256 price);

    constructor(uint256 price_) {
        price = price_;
    }

    function setPrice(uint256 price_) external {
        price = price_;
        emit PriceUpdated(price_);
    }
}

/// @notice Single-market, over-collateralised lending with simple interest and liquidations.
contract Lending {
    uint256 public constant LTV = 0.75e18;
    uint256 public constant LIQUIDATION_THRESHOLD = 0.8e18;
    uint256 public constant LIQUIDATION_BONUS = 1.05e18;
    uint256 internal constant WAD = 1e18;

    Token public immutable collateralToken;
    Token public immutable debtToken;
    Oracle public immutable oracle;
    uint256 public immutable ratePerSecond;

    uint256 public borrowIndex = WAD;
    uint256 public lastAccrual = block.timestamp;
    mapping(address user => uint256) public collateralOf;
    mapping(address user => uint256) public scaledDebtOf;

    event Deposit(address indexed user, uint256 amount);
    event Withdraw(address indexed user, uint256 amount);
    event Borrow(address indexed user, uint256 amount);
    event Repay(address indexed user, uint256 amount);
    event Liquidate(address indexed user, address indexed liquidator, uint256 repaid, uint256 seized);

    error ExceedsLtv();
    error Healthy(uint256 healthFactor);

    constructor(Token collateral, Token debt, Oracle oracle_, uint256 aprWad) {
        collateralToken = collateral;
        debtToken = debt;
        oracle = oracle_;
        ratePerSecond = aprWad / 365 days;
    }

    function currentIndex() public view returns (uint256) {
        return borrowIndex + (borrowIndex * ratePerSecond * (block.timestamp - lastAccrual)) / WAD;
    }

    function debtOf(address user) public view returns (uint256) {
        // Round debt up so rounding always favours the pool.
        return (scaledDebtOf[user] * currentIndex() + WAD - 1) / WAD;
    }

    function collateralValue(address user) public view returns (uint256) {
        return (collateralOf[user] * oracle.price()) / WAD;
    }

    /// @notice Below 1e18 the position can be liquidated.
    function healthFactor(address user) public view returns (uint256) {
        uint256 debt = debtOf(user);
        if (debt == 0) return type(uint256).max;
        return (collateralValue(user) * LIQUIDATION_THRESHOLD) / debt;
    }

    function deposit(uint256 amount) external {
        collateralOf[msg.sender] += amount;
        collateralToken.transferFrom(msg.sender, address(this), amount);
        emit Deposit(msg.sender, amount);
    }

    function withdraw(uint256 amount) external {
        _accrue();
        collateralOf[msg.sender] -= amount;
        _requireLtv(msg.sender);
        collateralToken.transfer(msg.sender, amount);
        emit Withdraw(msg.sender, amount);
    }

    function borrow(uint256 amount) external {
        _accrue();
        scaledDebtOf[msg.sender] += _scaleUp(amount);
        _requireLtv(msg.sender);
        debtToken.transfer(msg.sender, amount);
        emit Borrow(msg.sender, amount);
    }

    function repay(uint256 amount) external {
        _accrue();
        amount = _reduceDebt(msg.sender, amount);
        debtToken.transferFrom(msg.sender, address(this), amount);
        emit Repay(msg.sender, amount);
    }

    /// @notice Repay an unhealthy user's debt and receive their collateral at a 5% bonus.
    function liquidate(address user, uint256 amount) external returns (uint256 seized) {
        _accrue();
        uint256 hf = healthFactor(user);
        if (hf >= WAD) revert Healthy(hf);
        amount = _reduceDebt(user, amount);
        seized = (amount * LIQUIDATION_BONUS) / oracle.price();
        uint256 available = collateralOf[user];
        if (seized > available) seized = available; // the shortfall is bad debt
        collateralOf[user] = available - seized;
        debtToken.transferFrom(msg.sender, address(this), amount);
        collateralToken.transfer(msg.sender, seized);
        emit Liquidate(user, msg.sender, amount, seized);
    }

    function _accrue() internal {
        borrowIndex = currentIndex();
        lastAccrual = block.timestamp;
    }

    function _scaleUp(uint256 amount) internal view returns (uint256) {
        return (amount * WAD + borrowIndex - 1) / borrowIndex;
    }

    function _reduceDebt(address user, uint256 amount) internal returns (uint256) {
        uint256 debt = debtOf(user);
        if (amount >= debt) {
            scaledDebtOf[user] = 0;
            return debt;
        }
        scaledDebtOf[user] -= (amount * WAD) / borrowIndex;
        return amount;
    }

    function _requireLtv(address user) internal view {
        if (debtOf(user) > (collateralValue(user) * LTV) / WAD) revert ExceedsLtv();
    }
}

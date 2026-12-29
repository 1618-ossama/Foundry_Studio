// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @notice A toy pool whose spot price any large trade can move.
contract SpotPool {
    uint256 public eth = 100e18;
    uint256 public usd = 200_000e18;

    function price() public view returns (uint256) {
        return (usd * 1e18) / eth;
    }

    function buyEth(uint256 usdIn) external returns (uint256 out) {
        out = (eth * usdIn) / (usd + usdIn);
        usd += usdIn;
        eth -= out;
    }
}

/// @notice VULNERABLE: values collateral at a manipulable spot price.
contract SpotLender {
    SpotPool public immutable pool;

    constructor(SpotPool pool_) {
        pool = pool_;
    }

    function maxBorrow(uint256 ethCollateral) external view returns (uint256) {
        return (ethCollateral * pool.price()) / 1e18 * 75 / 100;
    }
}

/// @notice Mitigation: refuses prices that deviate too far from a slow-moving reference.
contract GuardedLender {
    SpotPool public immutable pool;
    uint256 public immutable referencePrice;

    error PriceDeviation(uint256 spot, uint256 expected);

    constructor(SpotPool pool_) {
        pool = pool_;
        referencePrice = pool_.price();
    }

    function maxBorrow(uint256 ethCollateral) external view returns (uint256) {
        uint256 spot = pool.price();
        uint256 diff = spot > referencePrice ? spot - referencePrice : referencePrice - spot;
        if (diff * 100 > referencePrice * 5) revert PriceDeviation(spot, referencePrice);
        return (ethCollateral * spot) / 1e18 * 75 / 100;
    }
}

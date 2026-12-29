// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

interface ISum {
    function add(uint256[] calldata values) external;
    function total() external view returns (uint256);
}

/// @notice Reads and writes storage on every iteration.
contract SumNaive is ISum {
    uint256 public total;

    function add(uint256[] memory values) external {
        for (uint256 i = 0; i < values.length; i++) {
            total += values[i];
        }
    }
}

/// @notice Same result: calldata input, one SLOAD, one SSTORE.
contract SumCached is ISum {
    uint256 public total;

    function add(uint256[] calldata values) external {
        uint256 sum = total;
        for (uint256 i = 0; i < values.length; i++) {
            sum += values[i];
        }
        total = sum;
    }
}

/// @notice Unchecked arithmetic: cheaper still, but overflow wraps silently.
contract SumUnchecked is ISum {
    uint256 public total;

    function add(uint256[] calldata values) external {
        uint256 sum = total;
        unchecked {
            for (uint256 i = 0; i < values.length; ++i) {
                sum += values[i];
            }
        }
        total = sum;
    }
}

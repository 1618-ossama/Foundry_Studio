// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";

interface IERC20Metadata {
    function symbol() external view returns (string memory);
    function totalSupply() external view returns (uint256);
}

/// @dev Skipped unless you set a fork URL (Testing > Conditions, or forge test --fork-url ...).
contract ForkTest is Test {
    IERC20Metadata constant WETH = IERC20Metadata(0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2);

    function test_Fork_ReadMainnetWeth() public {
        vm.skip(address(WETH).code.length == 0);
        assertEq(WETH.symbol(), "WETH");
        assertGt(WETH.totalSupply(), 0);
    }
}

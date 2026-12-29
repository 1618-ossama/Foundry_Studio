// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Scenario} from "./Scenario.sol";
import {Auction} from "../src/Auction.sol";

/// Bids while being created, when it has no code yet for a check to find.
contract FromAConstructor is Scenario {
    function exploit() internal override {
        new Newborn{value: 2 ether}(auction);
    }
}

contract Newborn {
    constructor(Auction auction) payable {
        auction.bid{value: msg.value}();
    }
}

/// Takes the refund's gas instead of refusing the refund.
contract EatsTheGas is Scenario {
    function exploit() internal override {
        Glutton glutton = new Glutton();
        glutton.lead{value: 2 ether}(auction);
    }
}

contract Glutton {
    function lead(Auction auction) external payable {
        auction.bid{value: msg.value}();
    }

    receive() external payable {
        while (true) {}
    }
}

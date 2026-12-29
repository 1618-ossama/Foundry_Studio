// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @notice The till of a cooperative: members' balances, and a reserve run by a council of three.
contract CoopFund {
    mapping(address member => uint256) public balanceOf;
    /// Donated ether that belongs to no member yet.
    uint256 public reserve;
    address[3] public council;

    struct Motion {
        bytes action;
        uint8 approvals;
        bool carried;
    }

    Motion[] public motions;
    mapping(uint256 motion => mapping(address councillor => bool)) public approved;

    event Paid(address indexed from, address indexed to, uint256 amount, uint256 note);
    event Proposed(uint256 indexed motion, address indexed by);
    event Carried(uint256 indexed motion);

    error NotCouncillor();
    error OnlyByMotion();
    error AlreadyDone();
    error Failed();

    modifier onlyCouncil() {
        if (msg.sender != council[0] && msg.sender != council[1] && msg.sender != council[2]) revert NotCouncillor();
        _;
    }

    /// The fund calls itself when a motion is carried.
    modifier onlyFund() {
        if (msg.sender != address(this)) revert OnlyByMotion();
        _;
    }

    constructor(address[3] memory council_) {
        council = council_;
    }

    function deposit() external payable {
        balanceOf[msg.sender] += msg.value;
    }

    function donate() external payable {
        reserve += msg.value;
    }

    function withdraw(uint256 amount) external {
        balanceOf[msg.sender] -= amount;
        (bool ok,) = msg.sender.call{value: amount}("");
        if (!ok) revert Failed();
    }

    /// @notice Pays `amount` of your balance to a contract and tells it about it, by calling its
    /// function `notify` with your address and your note.
    /// @param notify Selector of a function taking `(address payer, uint256 note)`.
    function pay(address to, uint256 amount, bytes4 notify, uint256 note) external {
        // Whatever the fund says to itself is obeyed, so it never speaks to itself for a member.
        if (to == address(this)) revert Failed();
        balanceOf[msg.sender] -= amount;
        emit Paid(msg.sender, to, amount, note);
        (bool ok,) = to.call{value: amount}(abi.encodeWithSelector(notify, msg.sender, note));
        if (!ok) revert Failed();
    }

    /// @notice Puts an action, a call to one of the fund's own functions, to the council.
    function propose(bytes calldata action) external onlyCouncil returns (uint256 id) {
        id = motions.length;
        motions.push(Motion(action, 0, false));
        emit Proposed(id, msg.sender);
    }

    /// @notice Approves a motion. The second approval carries it out.
    function approve(uint256 id) external onlyCouncil {
        Motion storage motion = motions[id];
        if (motion.carried || approved[id][msg.sender]) revert AlreadyDone();
        approved[id][msg.sender] = true;
        if (++motion.approvals == 2) {
            motion.carried = true;
            emit Carried(id);
            (bool ok,) = address(this).call(motion.action);
            if (!ok) revert Failed();
        }
    }

    /// @notice Gives a member part of the reserve.
    function grant(address member, uint256 amount) external onlyFund {
        reserve -= amount;
        balanceOf[member] += amount;
    }

    /// @notice Puts somebody into a seat of the council.
    function appoint(address councillor, uint256 seat) external onlyFund {
        council[seat] = councillor;
    }
}

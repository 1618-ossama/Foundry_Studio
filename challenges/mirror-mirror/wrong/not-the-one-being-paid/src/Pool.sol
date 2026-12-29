// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @notice A pool of ether, divided into shares that can be passed on like a token.
contract Pool {
    address public immutable operator = msg.sender;

    uint256 public totalShares;
    /// @notice The ether that belongs to the holders of shares.
    uint256 public totalAssets;
    mapping(address holder => uint256) public balanceOf;
    mapping(address holder => mapping(address spender => uint256)) public allowance;
    bool public locked;
    /// @notice Who is being paid right now.
    address public payee;

    modifier nonReentrant() {
        require(!locked, "locked");
        locked = true;
        _;
        locked = false;
    }

    /// @notice What one share is worth, in wei per 1e18 shares.
    function pricePerShare() public view returns (uint256) {
        return totalShares == 0 ? 1e18 : totalAssets * 1e18 / totalShares;
    }

    function deposit() external payable nonReentrant returns (uint256 shares) {
        shares = totalShares == 0 ? msg.value : msg.value * totalShares / totalAssets;
        require(shares > 0, "too little");
        balanceOf[msg.sender] += shares;
        totalShares += shares;
        totalAssets += msg.value;
    }

    /// @notice Hands in shares and pays out what they are worth.
    function withdraw(uint256 shares) external nonReentrant {
        uint256 amount = shares * totalAssets / totalShares;
        balanceOf[msg.sender] -= shares;
        totalShares -= shares;
        payee = msg.sender;
        (bool ok,) = msg.sender.call{value: amount}("");
        require(ok, "send failed");
        payee = address(0);
        totalAssets -= amount;
    }

    /// @notice The operator pays in earnings, which belong to whoever holds shares.
    function addEarnings() external payable nonReentrant {
        require(msg.sender == operator, "not the operator");
        require(totalShares > 0, "nobody to earn for");
        totalAssets += msg.value;
    }

    function approve(address spender, uint256 shares) external returns (bool) {
        allowance[msg.sender][spender] = shares;
        return true;
    }

    function transfer(address to, uint256 shares) external returns (bool) {
        _move(msg.sender, to, shares);
        return true;
    }

    function transferFrom(address from, address to, uint256 shares) external returns (bool) {
        allowance[from][msg.sender] -= shares;
        _move(from, to, shares);
        return true;
    }

    function _move(address from, address to, uint256 shares) private {
        balanceOf[from] -= shares;
        balanceOf[to] += shares;
    }
}

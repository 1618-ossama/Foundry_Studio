// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @notice Guess a number from 1 to 10. One ether to play, eight back if you are right.
contract LuckyNumber {
    uint256 public constant STAKE = 1 ether;
    uint256 public constant PRIZE = 8 ether;

    struct Bet {
        uint256 guess;
        uint256 placedIn;
    }

    address public immutable house;
    mapping(address player => Bet) public bets;
    mapping(address player => uint256) public winnings;
    /// @notice Ether that open bets and unpaid winnings may still take.
    uint256 public promised;

    event Played(address indexed player, uint256 guess);
    event Drawn(address indexed player, uint256 number, bool won);

    error BadBet();
    error AlreadyPlaying();
    error NoBet();
    error TooSoon();
    error BankTooSmall();
    error NotAllowed();
    error SendFailed();

    constructor() payable {
        house = msg.sender;
    }

    /// @notice The house adds to its bank.
    receive() external payable {}

    /// @notice Puts your stake on a number. One open bet per player.
    function play(uint256 guess) external payable {
        if (msg.value != STAKE || guess < 1 || guess > 10) revert BadBet();
        if (bets[msg.sender].placedIn != 0) revert AlreadyPlaying();
        promised += PRIZE;
        if (address(this).balance < promised) revert BankTooSmall();
        bets[msg.sender] = Bet(guess, block.number);
        emit Played(msg.sender, guess);
    }

    /// @notice Draws the number for a player's bet. Anyone may do this.
    function settle(address player) external returns (bool won) {
        Bet memory bet = bets[player];
        if (bet.placedIn == 0) revert NoBet();
        delete bets[player];

        // The block after the bet decides. It did not exist when the guess was made, and it stays
        // the same however long anyone waits. Its hash can be read for 256 blocks; after that the
        // bet is lost, so that waiting is never worth anything.
        uint256 deciding = bet.placedIn + 1;
        if (block.number <= deciding) revert TooSoon();
        bytes32 hash = blockhash(deciding);
        uint256 number = hash == 0 ? 0 : uint256(keccak256(abi.encode(hash, player))) % 10 + 1;

        won = number == bet.guess;
        if (won) winnings[player] += PRIZE;
        else promised -= PRIZE;
        emit Drawn(player, number, won);
    }

    /// @notice Sends you your winnings.
    function withdraw() external {
        uint256 amount = winnings[msg.sender];
        if (amount == 0) revert NotAllowed();
        winnings[msg.sender] = 0;
        promised -= amount;
        (bool ok,) = msg.sender.call{value: amount}("");
        if (!ok) revert SendFailed();
    }

    /// @notice The house takes out what no player can still claim.
    function cashOut(uint256 amount) external {
        if (msg.sender != house || amount > address(this).balance - promised) revert NotAllowed();
        (bool ok,) = house.call{value: amount}("");
        if (!ok) revert SendFailed();
    }
}

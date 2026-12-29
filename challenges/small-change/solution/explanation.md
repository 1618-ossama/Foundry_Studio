The store has one price and calculates it twice. `valueOf` multiplies first and then divides, which is exact here. `costOf` divides first: `grams / GRAMS_PER_SACK` is the number of whole sacks, and the grams left over are thrown away. So 999 grams cost nothing and 1999 grams cost as much as 1000, while selling pays for every gram. Each round gains less than a sack, which is why it looks harmless, but nothing limits the number of rounds, and the ether comes out of what other customers paid.

**The fix** is to multiply before dividing: `grams * SACK_PRICE / GRAMS_PER_SACK`. With a price that does not divide evenly there would still be a remainder, and it should then go against the customer: round the cost up and the value down.

**What would not help:** refusing purchases that cost nothing, or demanding at least one sack, still leaves 1999 grams for the price of 1000. Rounding the value down to whole sacks as well stops customers selling by the gram, and free lots can still be collected until they fill a sack.

The rule to keep: decide for every division who gets the remainder, and divide as late as possible.

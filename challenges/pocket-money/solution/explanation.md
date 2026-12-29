The script has a rule for 1 and a rule for 2, and no thought for anything else. Any other value falls into the last branch, which drops it and goes on to the only check that is left: your own signature. The guardian and the week are both skipped.

The fix is to fail in the branch that should never be reached. `OP_RETURN` there ends the script:

`OP_ELSE OP_RETURN`

A script with two ways needs only one `OP_IF ... OP_ELSE`, so that there is no third way to forget:

`OP_IF <pub:guardian> OP_CHECKSIGVERIFY OP_ELSE 1008 OP_CHECKSEQUENCEVERIFY OP_DROP OP_ENDIF <pub:you> OP_CHECKSIG`

What would not help: refusing some of the other values, or asking that the value is true. There are very many values, and the spender chooses. A script should name what it allows and refuse the rest.

# What a move's undo kept, and what holds it up

The answer to `inf:home:abandon` takes an optional `kept`: the folder on the destination that holds what a first mate wrote there before the undo, or null when it wrote nothing.
It takes an optional `held`: the file or folder there that the undo cannot move or remove yet.

A destination without the change answers neither, so the old home says the move was undone there without saying whether a first mate wrote anything, and names no file while it waits.
An old home without the change ignores both and says "nothing lost", as it did before.

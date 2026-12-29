# The message each conversation round is

A round of `inf:conversation:thread` that is a message to the first mate, or a line under a card sent as one, carries the message's own id in the optional `askId`.
`inf:firstmate:try-again` names a message by that id, and the round's own `id` is only its place in the record.
A view without the change ignores the field.
A home without it sends none, so a window offers Try again only on the messages its last turn names.

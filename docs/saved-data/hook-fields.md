# Hooks turned on with their fields

The `crew-hooks` settings row keeps each hook the person turned on (`docs/hooks.md`, "What a hook's fields do").
An approval with `args`, or with `fieldMissed`, sits under `withArgs` in its place in the list, and every other approval is saved as it was before `args` were read.
An older build reads neither,
leaves such an approval out,
and so never runs its command alone;
the hook shows as off there until the newer build opens again,
unless a hook is turned on or off in the older build,
which saves the list without it.

`fieldsRead: true` says the approvals were checked for `args` and `shell`.
A row without it comes from a build that read neither, so `HomeHooks` reads each approval's own settings file once and marks one whose hook now holds either field with `fieldMissed`.
An approval whose settings file is gone, or no longer holds the hook, leaves nothing to tell by and keeps running as it was saved.
An older build that saves the row drops `fieldsRead`, so the next newer build checks again.

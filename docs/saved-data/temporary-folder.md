# A temporary folder that does not work

A start keeps two things in the temporary folder: on Linux the socket of its single-instance lock, and the private copy of a database it checks before opening it (`docs/saved-data-compatibility.md`).
A folder that is missing, full or cannot be written stops neither where another folder works.

Only a verdict on the data itself refuses it as unsupported.
A copy that could not be made is its own error,
`SavedDataCopyError`,
decided once in `readDatabaseSnapshot` for every caller:
the start's guard,
the knowledge collection,
the copy a run from source keeps and the one-time move.
It never lets the check pass, never changes the saved work, never offers a reset, and never ends a run with 65, so a service tries again.

- Before the single-instance lock, `keepTemporaryFolderUsable` (`src/core/storage/temporaryFolder.ts`) writes a small file in the system's temporary folder.
  Where that fails, it points the app and every program it starts at `private-temp` inside the data folder, and away from Windows at `/tmp` where that fails too.
  It never writes a data folder the start refuses.
- Chromium on Linux keeps the lock's socket in the folder `TMPDIR` names when the lock is asked for, so the change is made first.
  A folder path longer than 74 bytes leaves no room for the socket and Chromium aborts the app, so a longer one counts as not working.
  Chromium on a Mac ignores `TMPDIR`.
- A folder that takes the small file and not the whole database is met by `readDatabaseSnapshot`, which copies once more into a folder of its own beside the database and removes it after.
- Where no folder works,
  or a saved file itself cannot be read,
  the window names that folder or file and the system's reason with Quit alone (`pathFaultRefusal`),
  and a run says the same words and exits 1.
  A lock that failed for lack of a temporary folder is told from one another program holds by the holder the lock names (`lockHeldByAnother`, `src/main/runCommand.ts`).

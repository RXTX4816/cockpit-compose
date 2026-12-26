# Stack operations decide their own privilege escalation

Callers name an operation and pass a stack; they never pass `superuser`. The module resolves escalation from the stack's files, the Runtime and the Socket mode, so a caller cannot pick the wrong rule for a rootful or Podman setup. The cost is that every operation does an async ownership lookup before it starts, and the returned process hides that preparation behind a cancellable handle.

The same goes for the files of a stack and for pruning. Which rule applies depends on the kind of operation:

- **Reads** (compose and `.env` files, snapshots, folder scans, Backups) start with admin rights in Rootful mode and as the user in Rootless mode, and try the other way once if that fails. A rootful stack may live in a folder only root can enter, and some mounts keep root out instead. If both fail, the caller gets the privileged attempt's error.
- **Writes and deletes** of single files follow file ownership in either mode and are never retried, so a user's own file does not end up owned by root.
- **Backup and Restore** handle whole folders, which often hold data that containers wrote as root. Creating a Backup uses admin rights in Rootful mode, and hands the archive back to the user when both folders are theirs. Restoring always asks for them, because only root can give files back to their owners.
- **Pruning** follows the Socket mode alone. Podman picks its image store by who runs the command, so asking about file ownership could delete from the wrong engine.

"Could not look" is an error and never means "not there": Create Stack and Restore decide from it whether something would be overwritten.

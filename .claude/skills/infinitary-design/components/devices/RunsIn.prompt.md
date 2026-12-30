Whether a project's crew runs its commands in a working copy, in a local container, in a virtual machine, on a Windows PC in a Linux of its own, or in a cloud sandbox.

**Runs in** stands right under Runs on (`RunsOn.prompt.md`) in the Tasks group of a project's page in Settings → Projects.
Runs on names the computer; Runs in names the place on that computer.
The personal workspace has no such row.

The title "Runs in", the description "Where its crewmates run their commands.
In a container, a virtual machine or WSL, commands reach the network and the task’s own copy and folders, not the computer’s other files.
What you choose must be installed and running on each computer that runs its tasks, or they do not start.
A computer’s first Tart virtual machine downloads its system, often tens of gigabytes.
Antigravity models cannot work in any of these, nor Claude models in WSL or Hyper-V.
Tasks already started keep what they have.", and one native select, the same as Runs on.
It lists "Working copy", the default, then the group "Local container" with "Docker", "Podman" and "Apple container", then the group "Virtual machine" with "Tart (Linux)" and "Tart (macOS)", then the group "Linux on a Windows PC" with "WSL" and "Hyper-V", and last one option, "Cloud sandbox".
The Windows group is left out only when the computer named in Runs on says it can have neither, as a Mac or a Linux computer does, and neither is chosen.
So it is also there with Automatic, for a computer that is out of reach, and until a computer answers, even for a person with no Windows PC.
No provider is named in the list: which one runs a task follows from the accounts connected in Settings → Integrations (`components/integrations/CloudSandboxes.prompt.md`).
On a first mate's computer that runs Windows "Cloud sandbox" is left out, unless the project is already set to it: it then keeps its choice, and its tasks are refused.
A value this build does not know stays shown as a disabled option, never as a working copy.

When Runs on names one computer, each choice that cannot hold a task there carries why after a gap, the way Runs on marks a computer: "Docker not installed", "Podman not running", "Docker not on Windows yet", "Tart (macOS) needs a Mac with Apple silicon", "WSL only on Windows", "WSL no answer from Windows", "Hyper-V needs Git for Windows", or "Hyper-V not allowed for your account", where Windows does not let the person's account use it.
A ready one carries nothing, and a marked one can still be chosen, since it may be installed, started or allowed later.
With Automatic, or a computer that is out of reach, gone or older than the read, nothing is marked.
The marks are what the computer said when the page opened or Runs on changed, so one can be a moment old; each start checks again.
A start that finds none says which one, on which computer, and what to do; for WSL and Hyper-V that is mostly a command to run in PowerShell.

Collapsed, a project adds where its commands run after its other words: "commands in Docker", "commands in Tart (Linux)" or "commands in a cloud sandbox".
A working copy adds nothing.

## Cloud sandbox

Nothing on this page holds a key, a limit or a stop time: those belong to the account, on its row in Integrations.
Choosing Cloud sandbox saves the choice, and one part under the row says what stands between it and a running task.

- A provider that serves the project has no yes for its code yet: one sentence and two buttons, "Storefront’s code goes to E2B and boat.dev, which charge your accounts there while a sandbox runs.", "Allow" filled and "Cancel" beside it.
  The sentence names each provider the yes covers, and the yes covers those alone.
  Focus stays on the select, since on Linux and Windows each key there is already a choice; Tab goes on to Allow.
  Cancel or Escape puts the old choice back and focus on the select.
  It asks again only when every allowed account is paused or its key refused and another could take the tasks, and then names only those that could.
- Allowed: one line with the order new tasks follow, "E2B, then boat.dev.", or "E2B." alone, without an account that is paused or whose key was refused.
- Nothing to run in: one line on why, "No cloud sandbox provider is connected yet.", "No connected cloud sandbox provider serves this project.", "Every provider that serves this project is paused, so its tasks wait." or, for a refused key, "E2B refused its key.
  No sandbox starts there until you give it a working one."

The last two carry one quiet link, "Integrations", which opens that tab.
Runs on says that the tasks run in a cloud sandbox and which computer reaches it, and offers no other computer.
The row's own note says that commands reach the network and a copy of the task's own files, and which models take no tasks there.

Never secure or isolated, and "sandbox" only for a provider's: the row says what commands reach, and promises no more.

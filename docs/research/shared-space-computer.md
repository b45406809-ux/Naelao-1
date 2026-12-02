# One computer per Space, one account per project bot

Owner request (2026-12-01): every project in a Space shares one Agent37 computer through AgentPort, as Grok
Bot's bots share one computer. Each bot gets its own account on it ("like sharing a PC with my brother: he has
his own account and so do I"). The plan, billing and credits set how many accounts can be busy at once and how
big the computer may be. Space settings or the template builder choose within that. A better plan can give a
project its own computer.

## Model

| Need | Where |
|---|---|
| Plan limits: bots on the shared computer at once (`computerAccounts`), projects with their own computer (`dedicatedComputers`), largest computer (`sandboxProfile`) | `packages/billing-core/src/plan-classes.ts`. Stored classes without the new numbers get 1 and 0. |
| What a computer size can run at once: lite 1, standard-1 2, standard-2 4, standard-3 8, standard-4 16 (placeholders) | `ACCOUNTS_PER_PROFILE`, `sharedComputerAccountLimit` |
| Space setting `productConfig.computer = {profile, accounts, dedicatedProjects}` | `PATCH /spaces/:id/product-config` (space admin). The plan gate checks it; `computerSettingsError` refuses a computer too small for the bots chosen. |
| Template builder preset (size and bots at once) | Manifest `productConfig.computer`, validated at registration and copied into a new Space's config. Templates cannot name projects for their own computers, because project ids differ per Space. |
| Each project bot runs as its own Linux account: own home folder (mode 700), no sudo, working directory kept inside home, secrets passed to that one command only | `packages/sandboxes-core/src/space-computer.ts` (`commandAsAccount`, `RUN_AS_ACCOUNT_SCRIPT`). Checked live in a Linux container: a second account could not read the first's files or use sudo, and only the named variables reached the command. |
| Shared computer = a computer scoped to the Space with no project | `sandbox_computers.project_id IS NULL`; AgentPort share to the Space assistant (`resource "space"`). |
| Admission: an account already busy may run more; a new account only while fewer than `accounts` are busy (running or outcome unknown, inside the recovery window) | `admitSharedAccount`, `busySharedAccounts`, migration `0314_sandbox_execution_accounts.sql`. Returns 429 `shared_computer_busy`. |
| A project given its own computer cannot use the shared one | 409 `project_uses_own_computer` |

## Rulings

- Ruling: the account wrapper uses `useradd` and `sudo -n -u <account>` on the computer. Why: it is standard on
  Agent37's Linux images and needs no agent installed. Cost if wrong: an image without sudo fails with a clear
  error; ship a small helper in the template image instead.
- Ruling: admission counts busy accounts from the execution journal without a lock. Why: D1 has no cross-statement
  transaction here; two new bots arriving in the same instant may briefly exceed the limit by one. Cost if wrong:
  move the count into a Durable Object lease.
- Ruling: selected-file transfers (`/artifacts`) are refused on the shared computer for now. Why: they map
  project workspace paths with no account mapping yet. Bots move files with commands inside their own home.
  Cost if wrong: map transfer paths into the account's home folder.
- Ruling: one bot cannot put the shared computer to sleep while another bot's command runs (409
  `shared_computer_in_use`).
- Ruling: the shared computer's owner is still the person who created it (existing owner scoping). Other
  members' runs reach it only through that owner's AgentPort share. Follow-up: Space-owned computers for
  members' own runs.
- The migration is written, not applied. It is applied by the normal staging deploy path.

## Not done yet

- Ruling: the "own computer" switch for each project sits in the Space settings **Computer** panel
  (`SpaceComputerPanel`), not on the project page. Why: it spends the Space's plan allowance and is a Space
  admin decision. Cost if wrong: add a read-only badge plus a link from project settings.
- Creating the shared computer automatically for a new Space.
- Hiding other accounts' processes (`/proc` `hidepid=2`) on the template image.

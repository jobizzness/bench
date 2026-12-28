# A separate, approved key for each phone and machine

Plan for #236. Nothing here is built. Line numbers are from `main` at 0934fd2;
#234, #235, #237-#241 are changing some of these files now, so check them again
before starting.

## The decision

Today one Google sign-in opens everything. Every machine keeps that sign-in in
`~/.bench/firebase.json`, any specialist there can read it, and it is enough to
run commands on every other machine that is listening.

**Proposal:** each phone, browser and machine makes its own key. A machine runs
a relayed command only if it is signed by a key the developer approved *on that
machine*. The Google sign-in still finds machines and carries traffic. It no
longer gives permission to do anything.

**Recommendation: build it**, in five tickets, after the seven fixes in progress
merge. Specialists have a full shell and read untrusted web pages, so one misled
specialist reaching every machine is a realistic case, and #48 needs the same
pairing. If every machine is equally trusted and a code per phone per machine
sounds worse than that risk, accepting it is reasonable too. In that case do
only the README part of ticket 5.

Protection starts when ticket 5 is switched on. Tickets 1-4 alone stop nothing.

## How it works

### Keys

- Signing: ECDSA P-256 with SHA-256, signature as raw `r||s` (64 bytes). It has
  the widest browser support and Go's standard library has it. Checked on this
  machine: a signature made through WebCrypto verifies through `node:crypto`
  with `dsaEncoding: "ieee-p1363"`.
- Each device also makes a P-256 ECDH pair at the same time. It is exchanged at
  pairing and **not used**. It exists so #48 does not make everyone pair again.
- Browser: non-extractable keys in IndexedDB, one set per address the cockpit is
  opened at. Machine: `~/.bench/device.json`, mode 0600.
- `device.json` also keeps the machine id for each account. Today "Turn off
  remote" deletes the id with the sign-in and the next sign-in makes a new one
  (`controller.ts:173`), which would break every pairing.
- Key id: the SHA-256 of the public signing key, base64url.

### The approved list

`~/.bench/approved-devices.json`, mode 0600, on each machine, per account:

```
{ v: 1, uid, mode: "open" | "approved-only",
  devices: [{ keyId, kind: "cockpit" | "machine", name, signPub, sealPub,
              machineId?, approvedAt, lastUsedAt }] }
```

Never in Firestore, where the shared sign-in could rewrite it. Never in
`/api/settings`, which can be saved over the relay. A file that exists but
cannot be read means **refuse every relayed command** and say so in Settings; it
must not fall back to "open". A missing file on an existing install means "open".

### A signed command

The command document gains three string fields: `signed`, `keyId`, `sig`.

```
signed = JSON.stringify({ v: 1, machineId, id, at, method, path, body })
sig    = sign("bench-command-v1\n" + signed)
```

The receiver verifies the exact string it was given, then parses that string and
uses **only** what is in it. It never reads the outer `method`, `path` or `body`
of a signed command. This avoids having to agree on a canonical form. `id` must
equal the document's id, and `machineId` this machine's.

Clients keep writing the outer fields too, so a daemon rolled back to an older
version still works. That doubles the document, so the client must refuse a
command over Firestore's 1 MB limit with a clear sentence.

### What the receiver checks, in order

1. Signature, by a key on the approved list.
2. `machineId` and `id` match.
3. `at` is within 10 minutes of now, **either way**. #238 covers old commands
   only; a future-dated one would outlive the replay list.
4. Not seen before. Ids go to `~/.bench/seen-commands.json` *before* the command
   runs and stay until `at` + 10 minutes, so a restart does not reopen the
   window. Today's list is in memory (`doneCommands` in `bridge.ts`). If the daemon dies
   in between, the command is lost rather than run twice: the phone reports no
   answer. This also covers most of #161.
5. The kind of key may call this route:
   - `machine`: `GET /api/peers/tabs` and `POST /api/peers/inbox`, nothing else.
   - `cockpit`: the allow list from #235, minus those two.
6. For the inbox, `machine.id` in the body equals the key's own `machineId`. The
   name shown is the one stored at pairing, not the Firestore document's.
7. The existing checks: loopback-only, shared specialists only (#234).

In "open" mode, an unsigned command or one from an unknown key is treated as
today. A known key with a bad signature, or a route its kind may not call, is
refused in both modes. Refusals for want of approval carry
`code: "device-not-approved"`, so the cockpit offers pairing instead of an error.

### Pairing

A code is shown on the machine and typed on the new device. Showing the code is
the approval, so there is no second "Approve?" step.

**A phone or browser**
1. On the machine: Settings → Remote → "Add a phone or browser", or
   `bench remote pair phone` over SSH. It shows a code such as `K7QM-2XRD-9FTB`.
2. On the phone: the machine's card says "This phone is not approved on Laptop".
   Tap it and type the code.
3. Both screens show the other's name. The code is spent.

**A machine:** `bench remote pair machine` on the first, then
`bench remote pair with <machine> <code>` on the second, or the same in Settings.
One code approves both directions, as `machine` keys only.

**Underneath**
- 12 characters of Crockford base32 from a secure random source: 60 bits. It
  lasts 10 minutes, works once, is held in memory, and only one is live at a time.
- The device writes `users/{uid}/machines/{id}/pairing/{requestId}` with
  `request` (target machine id, kind, name, both public keys, own machine id if a
  machine) and `mac = HMAC-SHA256(code, "bench-pair-request-v1\n" + request)`.
- The machine checks the MAC and that the kind is the one it was asked to add,
  stores the device, and answers with its own public keys and a MAC under
  `bench-pair-answer-v1` that covers the request too. The device checks that
  before trusting them. Both documents are then deleted.
- **Why not a short code or "do these digits match?"** The shared sign-in can read
  the request. Six digits can be guessed offline in moments, letting an attacker
  swap in its own key. Sixty bits cannot be guessed in 10 minutes.
- **Why not a QR code?** On iPhone the camera opens Safari, which I believe keeps
  storage separate from the installed app, so the wrong one would be paired.
- Wrong MACs are ignored, not counted against the code, or any machine could
  burn the developer's code.
- Making a code, listing, forgetting and changing the mode are loopback-only
  routes (`loopback-only.ts`). They must be refused over the relay and from a
  cockpit opened over the LAN.
- A machine with nothing shared does not listen (`bridge.ts:275`). While a code is
  live, the daemon must read `pairing` itself every 2 seconds: at most 300 reads.
- Add `pairing` to both cleanup lists: `machine.ts:65` and `wipe()` in `bridge.ts`.

### Attachments

A signed message only names its files. The sign-in can delete a file in Storage
and put another at the same path (`storage.rules:30` allows create and delete),
and the daemon downloads whatever is there (`files.ts:75`). So the client adds
each file's SHA-256 to the message, and the daemon refuses one that differs.
Checking it whenever present is enough: it cannot be removed from a signed body.

## Moving existing installs without a lockout

1. Updated machines start in "open". Nothing changes and nothing stops working.
2. Settings shows "Any device signed in to your account can control this machine",
   the approved devices, and when a command last came from an unapproved one.
3. The developer pairs each phone and machine, at their own pace.
4. **"Approved devices only"** is switched on per machine, on that machine, by the
   developer. No date does it for them. With no approved cockpit it warns first
   that no phone will be able to reach the machine.
5. A machine turning remote on for the first time after ticket 5 starts in
   "approved-only" and shows a code straight away.

**The way back in is always the machine itself**: its local cockpit and
`bench remote …` never use the relay, so they work whatever the list says. Away
from the machine, with no approved device and no SSH, there is no way in. That is
the cost of the design. Pair two devices before switching it on.

## Losing a device

| Step | Stops |
|---|---|
| On each machine: Settings → Forget, or `bench remote forget <device>` | It controlling that machine. Immediate, but only in "approved-only" |
| End the account's Firebase sessions | It reading shared threads and reports |
| Replace the Anthropic keys in Profile, and the OpenRouter key if that machine held one | It spending on them |

- Forgetting works per machine. There is no central list to update, by design.
- Ending sessions probably signs out every device and machine, which then sign in
  again. Pairings survive, because they do not depend on the sign-in.
- Clearing browser data also loses the key. The phone shows as not approved: pair
  it again and forget the old entry.

## What #48 (encryption) can share

Shared: pairing, both key pairs, the approved list, `forget`, and the point where
every command is wrapped. #48 then seals the `signed` string.

Left for #48:
- Shared threads are written once and read by many devices, so they need a
  content key wrapped for each one, and a new key when a device is forgotten.
- Provider keys (`key-sync.ts:117`). #236 lists them; I moved them here because
  they need encryption, not signatures.
- Signed answers and mirrors, which encryption between paired keys provides.

## Build order

One ticket each, one pull request each, every step safe to ship alone. File them
only once this is approved. All are blocked by #234, #235, #237, #238 and #239,
which change the same files.

Every ticket is verified with its own tests, then
`pnpm typecheck && pnpm build && pnpm test`
(`tests/antigravity-models.test.ts` already has one failure on `main`).

### 1. Keys, the signed format and the approved list
**Evidence:** a command names no author (`command-runner.ts:11-17`).
**Touches:** new `src/shared/signed-command.ts`, `src/daemon/remote/device-key.ts`,
`src/daemon/remote/approved-devices.ts`; the machine id in `controller.ts`.
- [ ] Sign and verify with one shared module in Node and the browser.
- [ ] `tests/fixtures/signed-commands.json` holds good and bad examples, for the Go
      daemon (#206) to test against.
- [ ] Changing any signed field, or one byte of the string, fails verification.
- [ ] Remote off, then on with the same account, keeps the machine id. Another
      account gets a new id and an empty approved list.
- [ ] Files are 0600. A damaged approved list refuses; it does not read as "open".

**Out of scope:** any change to which commands run.

### 2. The receiver checks signatures
**Evidence:** `command-runner.ts` runs whatever passes the route checks. #236 has
the reproductions.
**Touches:** `command-runner.ts`, new `src/daemon/remote/authorise.ts` and
`src/daemon/remote/seen-commands.ts`.
- [ ] In "approved-only", unsigned, unknown, altered, stale, future-dated, replayed
      and wrong-machine commands are each refused, with a test for each.
- [ ] A replay straight after a restart is refused.
- [ ] A `machine` key is refused `/message`, `/dispatch`, `/answer`,
      `/api/sessions` and `/api/settings`, with a test for each, in both modes.
- [ ] A `machine` key cannot claim another machine's id in the inbox.
- [ ] A signed command whose outer fields differ runs what was signed.
- [ ] In "open", existing relay tests pass unchanged.

**Out of scope:** any way to turn "approved-only" on outside a test.

### 3. Pairing, and machines signing to each other
**Evidence:** `peers.ts:169-170` accepts the sender's claim of which machine it is.
**Touches:** new `src/daemon/remote/pairing.ts`; `controller.ts`, `machine.ts`,
`bridge.ts`, `loopback-only.ts`, `server.ts`, `cli/bench.ts`, `ask` in `peers.ts`.
- [ ] Two daemons over the fake Firestore pair with one code, then exchange a
      signed message and a reply.
- [ ] Wrong, used and expired codes fail; so does a phone code used for a machine.
- [ ] 100 bad requests do not stop the real one.
- [ ] A request or answer altered in Firestore is refused.
- [ ] Pairing works with nothing shared, and leaves no documents behind.
- [ ] Every new route is refused over the relay and from a LAN address.

**Manual:** two real machines. **Out of scope:** browsers.

### 4. The cockpit pairs and signs
**Evidence:** `sendCommand` (`remote-transport.ts:36`) is the one place the cockpit
writes commands.
**Touches:** `remote-transport.ts`, `storage-upload.ts`, `files.ts`; new
`src/client/device-key.ts`; small separate components for the code, the device
list and "not approved here".
- [ ] After pairing, every relayed command is signed, reports included.
- [ ] `device-not-approved` opens the pairing step and keeps what was typed.
- [ ] A file swapped after sending is refused, and the agent is told so.
- [ ] Without WebCrypto (a cockpit over plain `http://` on the LAN), it says other
      machines need the hosted cockpit. Its own machine works as before.

**Manual, before building the rest:** on a real iPhone and an Android phone, with
the app installed, make a key, close it, reopen it a day later, and sign. If the
key does not survive, stop and rethink this ticket.
**Out of scope:** new devices approved by an already approved phone.

### 5. The switch, the defaults and the documentation
**Evidence:** the README and the setting do not say what one sign-in can do.
**Touches:** Settings, `server.ts`, `cli/bench.ts`, `README.md`.
- [ ] "Approved devices only" works per machine, from that machine only, with the
      warning described above.
- [ ] New installs start closed; existing ones do not change by themselves.
- [ ] Each approved device shows its name, kind and last use, and can be forgotten.
- [ ] The README covers pairing, losing a device, and the limits below.
- [ ] #236's reproductions, run against a closed machine, all fail.

**Manual:** on two machines and one phone, pair, close, forget the phone, and
confirm it is refused. **Out of scope:** removing "open" mode. File that once every
machine is closed.

## What it still would not protect against

- **Specialists on one machine from each other.** They share a user, and can read
  that machine's key, approve devices on it, or use its local cockpit.
- **A desktop browser is weaker than a phone.** Its key is on a disk specialists
  may be able to read, and the local cockpit is served from files they can edit.
  Approving a machine's own browser on a second machine may therefore give a
  determined specialist there cockpit rights on the second. Pair phones freely,
  desktop browsers only where needed. The pairing screen should say this.
- **Reading.** The sign-in still reads shared threads, reports and provider keys
  until #48.
- **False information.** A compromised machine can still write a fake roster,
  thread or answer, and a developer may act on it. It can also replace a stored
  provider key with its own. #48's job.
- **Disruption.** It can still delete commands or spend the Firestore quota.
- **Other routes between machines:** Git access, SSH keys, cloud logins, and code
  merged into Bench itself or deployed to the hosted cockpit.
- **A stolen, unlocked phone**, until it is forgotten on each machine.
- **An approved machine** can still send peer messages, within #238's limits.

## Rejected

- **A separate Firebase sign-in per machine, enforced by Firestore rules.** It would
  also limit reading, which this does not. But it needs a token-minting service,
  trusts the cloud to enforce the rule, and does nothing for #48. Worth
  revisiting if #48 is dropped.
- **One shared secret on all devices.** Any machine could still act as the phone.
- **A date after which unsigned commands stop.** It locks out whoever missed it.

## Where I am unsure

1. **iPhone storage.** I believe an installed web app keeps its keys and a site in
   Safari can lose them after a week unused. Not checked: ticket 4 tests it first.
2. **Ending Firebase sessions.** From memory, removing a device in the Google
   account does not end its Firebase session, and only an administrator can.
   Web search was not available to confirm. Settle it before writing ticket 5's
   lost-device steps.
3. **Phone clocks.** Ten minutes either way comes from #238. A phone further out is
   refused everywhere, so the error must name the clock.
4. **The Go daemon (#209).** If its relay (#206) starts before ticket 2, build
   tickets 2 and 3 there instead of twice.
5. **Merge effects.** The runner is being rewritten by #234, #235 and #238. The
   order of checks holds; where they sit may not.

## What would make this plan wrong

- The iPhone check fails: phones would pair again and again.
- The developer often adds devices while away from their machines. Then an
  approved phone must be able to approve another, which also lets a stolen phone
  add a lasting accomplice. It is left out for that reason.
- The machines already share SSH keys. A misled specialist would then have an
  easier route, and this would protect little.

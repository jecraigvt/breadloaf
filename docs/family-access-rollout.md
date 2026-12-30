# Family email access and site repairs

Approved family emails replace the initial PIN with a one-use sign-in link. A
relative normally opens their bookmark and arrives immediately on a remembered
device. On a new device, they enter their own email, select **Send sign-in link**,
open the email, and confirm **Open Breadloaf Hill**. There is no site password.

Links expire after 20 minutes. Opening a link alone does not consume it, so email
security scanners do not invalidate it. Confirming it creates a 365-day device
session that renews during use. The database stores verifiers rather than the
secrets carried by links or cookies. A forwarded, unused link can admit its
recipient as that person; family members should not forward sign-in emails.

## Approved addresses and caretakers

Jeremy authorized the existing family directory as the initial approved list.
The additive rollout migration normalizes email casing and approves only unique
valid addresses belonging to eligible adults. Missing or shared addresses,
minors, deceased people, and nonclaimable profiles remain unapproved. A partial
unique index prevents two approved profiles sharing the same address.

Jeremy's existing curator profile needs the address he supplied. Provision it
after the migration using the operator script with the verified profile ID and
address; the script preserves roles and revokes earlier sessions if the email
changes. Do not place personal addresses or secrets in migration SQL.

Relatives without an approved address choose **Request family access**. That
saves a request and emails approved caretakers. A caretaker associates the request
with an adult directory profile and approves the address in `/access`; the
relative then requests a sign-in link. The request itself grants no access.

`/access` also lets people forget their own remembered devices. Caretakers can
approve or revoke family access. Changes serialize and recheck the acting
caretaker's session before writing, preserving an eligible caretaker. A caretaker
cannot change their own sign-in email or remove their own caretaker access through
the page. Another caretaker, or an authorized operator using the provisioning
script, handles recovery. Face taps and typed names provide attribution only.

## Routine upgrades must preserve family access

Access continuity is a release requirement. A routine application or dependency
upgrade must preserve approved relatives' profile IDs, individual sign-in emails,
caretaker and board roles, and unexpired remembered-device sessions. Seed and
migration code must preserve those live records. New enrollments and ordinary
session renewal may be additive; natural expiry remains distinct from revocation.

Keep the deployed `AUTH_SECRET` stable and explicitly configured. Existing device
verifiers depend on it, so changing the secret can sign everyone out even when
their session rows still appear active. Preserve the canonical HTTPS `APP_URL`,
the `www` redirect, and the cookie contracts: `breadloaf_session` with the `v3.`
prefix, `breadloaf_identity`, the 365-day renewable lifetime, and production
`.breadloafhill.com` scope with path `/`, HttpOnly, Secure, and SameSite=Lax.
Retain the host-only cookie cleanup needed to replace older proxied cookies.
An authentication migration, key rotation, email or role change, or deliberate
device revocation needs its own reviewed access plan and recovery checks.

Use `scripts/family-access-continuity.cjs` as the read-only pre/post release gate.
Run it against the intended database with the configuration and source revision
being checked. It reads `DATABASE_URL` and the other settings from the process
environment; it does not load `.env` itself. Load credentials through the existing
protected operator environment, without printing or placing them in arguments.
The commands read family access metadata and never approve people, revoke devices,
issue links, or send mail.

Choose unique release-specific filenames in an operator-protected directory
outside the checkout. Preserve these private files across container replacement:

```powershell
$accessBefore = Join-Path $env:USERPROFILE '.breadloaf-private\access-before-RELEASE.json'
$accessAfter = Join-Path $env:USERPROFILE '.breadloaf-private\access-after-RELEASE.json'

# Before the upgrade, using the existing deployment's configuration and source.
node scripts/family-access-continuity.cjs snapshot --output "$accessBefore"

# After the upgrade, using the new deployment's configuration and source.
node scripts/family-access-continuity.cjs snapshot --output "$accessAfter"
node scripts/family-access-continuity.cjs verify --baseline "$accessBefore"
```

The gate compares the secret fingerprint, origin and cookie/source contracts,
recovery configuration, approved identities and address hashes, roles, and active
verified sessions. It accepts added enrollments, session renewal, and sessions
that expired naturally between checks. Lost approval, changed addresses or roles,
missing or shortened sessions, and configuration changes fail verification with
a nonzero exit status. Resolve a routine-upgrade regression before continuing
the rollout. Review intentional access changes separately and retain their
before/after evidence; replacing the baseline is not an approval mechanism.

Readiness requires an explicit `APP_URL=https://breadloafhill.com`; a default
origin must not hide missing configuration needed for proxied cookie scope.
Verified sessions use the same exact stored-email comparison as runtime access,
and duplicate approved address hashes fail verification as an additional check
alongside PostgreSQL's approved-address unique index.
Recovery readiness also rejects surrounding whitespace in stored approved email
addresses: fresh-link database lookup cannot match those values, even when a
remembered device still works. An optional aggregate preserves compatibility
with existing version-1 baselines without exposing the addresses.

The CLI accepts both `--output PATH` and `--output=PATH` (and the equivalent
`--baseline` forms). Unknown or repeated options, extra positional arguments,
missing values, and incompatible options fail before any database query.
`snapshot` without options reports counts only and creates no baseline; use an
explicit `--output` private path or `--json` when capturing release evidence.

Snapshots omit plaintext names and emails, credentials, links, and session tokens
or verifiers, but their comparison fingerprints and record IDs remain private.
Keep snapshot files and `snapshot --json` output out of source control and public
CI logs. Existing baseline files are never overwritten by the script.

The gate always reports `mailDeliveryVerified: false`. Configuration readiness
does not prove Gmail delivery or browser access. Keep an existing authorized
remembered device through the release and verify direct navigation. When a real
family recovery test is authorized, verify the requested person's email receipt,
same-device confirmation, remembered navigation, and expected permissions using
the deployed site. Use synthetic profiles and mocked mail for automated checks.

## Activation sequence

1. Preserve an encrypted PostgreSQL and original-file snapshot before deployment.
   Follow [archive recovery](archive-recovery.md) and [Drive backups](archive-drive.md).
2. Integrate the verified branch into current GitHub `main`; Railway's connected
   `breadloaf-app` service deploys `main`. Inspect the actual deployment and migration
   results. Do not upload an uncommitted local tree.
3. Provision Jeremy's supplied email on his existing curator profile. Verify the
   directory's approved adults and missing/shared-address list.
4. Set `APP_URL=https://breadloafhill.com` and
   `FAMILY_EMAIL_SIGN_IN_ENABLED=true`. Retain the current `AUTH_SECRET`. Configure
   the property mailbox's separate Gmail HTTPS connection following
   [site mail operation](gmail-site-mail.md) and [mail authorization](gmail-send-authorization.md).
   Railway Hobby blocks outbound SMTP. Set all three `GMAIL_SEND_*` credentials
   together; keep `GMAIL_APP_PASSWORD` for Mail Room IMAP intake. The local test
   SMTP setting must never be set on Railway.
5. Send the requested first sign-in link to Jeremy and verify delivery. Confirm
   sign-in, remembered navigation, caretaker settings, and forgetting a disposable
   device. No test record or paid AI request is needed on production.
6. Retire PIN fallback after email recovery is verified. Preserve the previous
   calendar signing value in `CALENDAR_FEED_SECRET` before removing `FAMILY_PINS`,
   so existing subscribed calendar URLs remain valid. Calendar feed tokens are
   independent read-only credentials.
7. Configure the strong scoped `SITE_MAINTENANCE_TOKEN` on the web service and the
   isolated Railway scheduler, then activate its `SITE_HOUSEKEEPING_ENABLED` lane.
   Follow [the durable scheduler settings](../cron/README.md). Its 15-minute cron
   calls the operation endpoint without a family session or repository activity.
   Inspect the first completed run and actual mailbox/calendar state. The GitHub
   housekeeping workflow retains its existing token/gate for manual diagnostics;
   it has no automatic schedule.

The site remains private when production access configuration is absent.
Emergency, Guide, Weather, install icons, and the existing public cocktail guide
are available before family sign-in. Private original files pass through the
retained-file access handler, including old `/uploads/...` links.

## Reliable family workflows

Visit dates are calendar dates, normalized to UTC storage and displayed consistently
in every location. Calendar and Rooms save locally first, expose pending Google
synchronization, and support editing and room assignment. Room overlaps require
explicit sharing. Durable deletion tombstones prevent Google from recreating a
deleted visit; reconciliation preserves history outside its fetched window.
Google outages no longer block homepage entry or chat.

Pantry inventory is retired without deleting its records. The shopping list remains,
shows request dates, and confirms or rolls back changes. Seasonal checklist reset
archives a complete run transactionally; failures cannot erase the prior season.
Maintenance requires the actual work date and normalizes categories. The expense
ledger reports recorded spending and payers; Jeremy has not defined a reimbursement
policy, so the site and Bucky do not infer amounts owed.

Mail Room scans independently of browser visits, retains originals before advancing
its UID cursor, and retries saved messages using leases. Gmail-authenticated known
senders can create family records. Unknown or unverified messages go to `/mail-room`
for curator review. Approval is for that message, not permanent sender permission.
`MAIL_ROOM_ALLOW_ALL` cannot authorize automatic writes. Old receipts without
retained originals stay completed; review Gmail and the archive before reimporting
them. Sign-in and other site notifications are ignored without retaining their
credential-bearing originals.

Archive search ignores case, supports additional pages, and excludes restricted
records from both results and counts. Original-file containment, safe download
types, bounded public link fetching, verified role checks, and mutation-origin
checks apply on the server. Bucky cannot update private documents through IDs,
change positions through unverified identity claims, or continue writing pantry stock.

The homepage places ordinary tasks first, shows recent or intentionally pinned
notices, and defers resized photographs. Emergency includes 911, the address, official
contacts, and a printable card. Actual property repair providers still need family
confirmation; the page does not manufacture their phone numbers.

## Verification and operation

Ordinary CI exercises unit/API contracts, real PostgreSQL concurrency and rollback
cases, TypeScript, lint, and production builds. Local browser checks use fake email
delivery and disposable profiles/visits/documents. Production providers are disabled
in these tests. The local Bucky task was repaired and restarted using its existing
credentials and policies.

CI includes a production-mode PostgreSQL integration check that carries the actual
remembered cookie into a fresh application process, verifies access and board
attribution with the same secret, and confirms that explicit revocation and a
changed secret reject the old cookie. The loopback browser check
`scripts/verify-family-signin-ui.ts` mocks every auth/mail endpoint and exercises
the sign-in, confirmation, expired-link, request-access, and recovery paths. Its
mocked delivery is UI evidence, not a real Gmail delivery test.

On December 30, 2026, the tested dependency lockfile passed a clean `npm ci` and
reported zero known advisories in both full `npm audit` and
`npm audit --omit=dev` checks. CI runs `npm audit --audit-level=high` to fail on
high or critical dependency findings. These results describe the advisory data
available at the check time; they do not establish that every application path
is secure. Apply supported patches and review dependency reachability, keeping
major upgrades and access-contract migrations separately planned.

Deployment, actual Gmail delivery, Google Calendar integration, and independent
backup activation must each be verified separately from local code completion.

Outbound mail shares a PostgreSQL-backed 24-hour attempt budget across sign-in,
caretaker requests, and Bucky notifications. `GMAIL_SEND_DAILY_BUDGET` defaults to
100 and accepts integers from 1 to 100. Failed live attempts consume a slot;
local fake SMTP does not. A delivery failure returns an honest error and invalidates
that sign-in link. A budget rejection returns 429 instead of claiming mail is on
its way. See the mail runbook for grant recovery and delivery checks.

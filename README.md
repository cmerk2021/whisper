# Whisper

**Whisper** is a self-hostable, open-source anonymous confessions bot for Discord, with a built-in web dashboard.

Members submit confessions with a button or `/confess`. Whisper posts them as embeds, with an optional discussion thread, and nobody sees who wrote them. If a confession breaks the rules, server moderators can reveal its author. Every reveal is recorded in an audit log.

- 🤫 Anonymous confessions through a **Confess** button panel or `/confess`, with optional images
- 🧵 A discussion thread for each confession (optional)
- ✅ Optional approval queue, blocked-word filter, cooldowns and a daily cap
- 🔐 Authors encrypted at rest (AES-256-GCM). Reveals are audited.
- 🚫 Block authors without learning who they are
- 🖥️ A web dashboard (dark and light themes) with an overview, approval queue, confession browser, moderation log and guided setup
- 🐳 A single Docker container backed by SQLite. No telemetry, no phone-home.

---

## Contents

- [Privacy model](#privacy-model)
- [Discord developer portal setup](#discord-developer-portal-setup)
- [Quick start (Docker Compose)](#quick-start-docker-compose)
- [Environment variables](#environment-variables)
- [Commands](#commands)
- [Settings reference](#settings-reference)
- [How reveal and audit work](#how-reveal-and-audit-work)
- [Backups](#backups)
- [FAQ](#faq)
- [Development](#development)
- [Release process](#release-process)
- [License](#license)

---

## Privacy model

In plain terms:

- **Other members cannot see who wrote a confession.** The bot posts the confession itself. Replies from Whisper are ephemeral, so only the author sees them.
- **Moderators can find out who wrote one.** "Moderators" means members with **Administrator**, or with a role you list under *Moderator roles*. Whisper is an anonymity tool *among members*, not *from the server staff*. The confess panel says so explicitly.
- **Every reveal is logged** with who revealed which confession, how, and when. The revealed author is *never* written to the log.
- **The author's user ID is encrypted** with AES-256-GCM before it is stored. The ciphertext is bound to its server and confession number, so it can't be copied onto another row. Someone who steals the database file without your `ENCRYPTION_KEY` cannot learn who wrote anything.
- **Blocks and rate limits use a keyed hash** (HMAC-SHA256 of server + user, using a key derived from `ENCRYPTION_KEY`). The block list shows only the first 8 characters of each hash. Nobody, including admins, can see who a block entry belongs to. Rate-limit entries are deleted after 24 hours.
- **Rejected and deleted confessions keep no content and no author.** The row stays only so the numbering doesn't repeat.
- **Retention (optional):** with *Retention* set to N days, Whisper permanently erases the encrypted author of every confession older than N days. Those confessions can no longer be revealed, or blocked by number.
- **Images** are checked by their actual bytes, then re-encoded so all metadata is removed (EXIF, GPS, camera info, ICC profiles). They are uploaded under a random file name. The original file name or URL is never stored or shown, and nothing is kept on disk. The copy hosted on Discord is the only copy.
- **Image links** are downloaded over HTTPS only. Links that point to private or internal network addresses are refused (SSRF protection).
- Whisper only uses the `Guilds` gateway intent. It cannot read message content or your member list.

What is stored (SQLite, in `/data`):

| Data | Stored as |
| --- | --- |
| Confession text | Plain text (it is posted publicly anyway). Cleared on reject or delete. |
| Confession author | AES-256-GCM ciphertext. Cleared on reject, delete or retention. |
| Block list, rate limits | Keyed HMAC hashes |
| Reveal audit log | Revealer ID, confession number, method, time |
| Dashboard sessions | A hash of the session token, your Discord user ID, name and server list, and an encrypted OAuth token. Expire after at most 7 days. |

---

## Discord developer portal setup

1. Go to <https://discord.com/developers/applications> and click **New Application**. Name it (for example, "Whisper").
2. **General Information**: copy the **Application ID**. This is `DISCORD_CLIENT_ID`.
3. **Bot**:
   - Click **Reset Token** and copy the token. This is `DISCORD_TOKEN`. Keep it secret.
   - Leave all **Privileged Gateway Intents** *off*. Whisper doesn't need any.
   - If you want to be the only one who can invite the bot, turn off **Public Bot**.
4. **OAuth2**:
   - Copy the **Client Secret**. This is `DISCORD_CLIENT_SECRET`.
   - Under **Redirects**, add your dashboard's callback URL, **exactly**:
     ```
     <PUBLIC_URL>/auth/callback
     ```
     For example, `https://whisper.example.com/auth/callback`, or `http://localhost:3000/auth/callback` for local testing.
5. **Invite the bot**: once Whisper is running, log in to the dashboard and click **Invite the bot**. The invite link asks for the `bot` and `applications.commands` scopes and only these permissions:
   View Channels, Send Messages, Embed Links, Attach Files, Create Public Threads, Send Messages in Threads, Manage Messages, Manage Threads, Read Message History.

---

## Quick start (Docker Compose)

```bash
mkdir whisper && cd whisper
curl -O https://raw.githubusercontent.com/cmerk2021/whisper/main/docker-compose.yml
curl -o .env https://raw.githubusercontent.com/cmerk2021/whisper/main/.env.example

# Generate an encryption key and put it in .env as ENCRYPTION_KEY=...
openssl rand -base64 32

# Fill in DISCORD_TOKEN, DISCORD_CLIENT_ID, DISCORD_CLIENT_SECRET, PUBLIC_URL, ENCRYPTION_KEY
nano .env

docker compose up -d
docker compose logs -f
```

Then:

1. Open `PUBLIC_URL` (default `http://localhost:3000`) and log in with Discord.
2. Click **Invite the bot** and add it to your server.
3. Open the server and pick a **Confession channel** (and a **Moderator channel** if you want the approval queue). Pick your **Moderator roles**, then **Save**.
4. Click **Post / refresh confess panel**.

Slash commands are registered globally when the bot starts. On a brand-new application they can take a few minutes to appear in Discord.

**Running it publicly:** put Whisper behind a reverse proxy with HTTPS (Caddy, nginx or Traefik), set `PUBLIC_URL=https://…`, and set `TRUST_PROXY=1`. Cookies are automatically marked `Secure` when `PUBLIC_URL` uses https.

### Docker image

`docker-compose.yml` uses `ghcr.io/cmerk2021/whisper:latest`. The `cmerk2021` part is the GitHub owner that publishes the image. **If you run your own fork**, replace it with your GitHub user or organization name (lowercase). The release workflow in your fork publishes to `ghcr.io/<you>/whisper`. You can also build locally:

```bash
docker build -t whisper .
# then set `image: whisper` in docker-compose.yml
```

The image is multi-arch (`linux/amd64`, `linux/arm64`), runs as a non-root user, and has a `HEALTHCHECK` that calls `GET /healthz`.

---

## Environment variables

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `DISCORD_TOKEN` | ✅ | | Bot token |
| `DISCORD_CLIENT_ID` | ✅ | | Application ID |
| `DISCORD_CLIENT_SECRET` | ✅ | | OAuth2 client secret (dashboard login) |
| `PUBLIC_URL` | ✅ | | Public URL of the dashboard, with no trailing slash. The redirect URI is `PUBLIC_URL/auth/callback`. |
| `ENCRYPTION_KEY` | ✅* | | 32 bytes, as base64 or 64 hex characters. Generate with `openssl rand -base64 32`. **Back it up.** |
| `ENCRYPTION_KEY_FILE` | | | Read the key from a file instead (for example, a Docker secret). Used if `ENCRYPTION_KEY` is empty. |
| `DATABASE_PATH` | | `/data/whisper.db` | SQLite file location |
| `PORT` | | `3000` | HTTP port |
| `HOST` | | `0.0.0.0` | Bind address |
| `TRUST_PROXY` | | `false` | `true`, `false`, or the number of proxy hops. Set this to `1` behind a single reverse proxy. |
| `LOG_LEVEL` | | `info` | `debug`, `info`, `warn` or `error`. Logs never contain confession text or authors. |
| `SOURCE_URL` | | this repo | The "Source code" link in the dashboard footer (see [License](#license)) |

---

## Commands

Commands only work inside servers. All moderator replies are ephemeral.

| Command | Who | What it does |
| --- | --- | --- |
| `/confess [message] [image]` | Everyone | Submits a confession. Without `message`, it opens a form. |
| **Confess** button | Everyone | Opens the confession form. It has an optional image URL field when images are enabled. |
| `/getconfession id:<n>` | Moderators | Replies "Confession #N was submitted by @user (username)" and logs the reveal |
| **Apps → Reveal Confessor** (right-click a confession message) | Moderators | Same as above, logged with method `context_menu` |
| `/blockauthor id:<n>` | Moderators | Blocks the author of #N **without** showing who it is |
| `/unblockauthor id:<n>` | Moderators | Reverses `/blockauthor` |
| `/block user:@user` / `/unblock user:@user` | Moderators | Blocks or unblocks a specific user |
| `/deleteconfession id:<n>` | Moderators | Deletes the message and its thread, then erases the stored text and author |

**Moderators** are members with Administrator, or with one of the server's *Moderator roles*. Whisper checks this itself on **every** command, button and dashboard action. It doesn't rely on Discord's command permission settings. That's why the moderator commands are visible to everyone: non-moderators who try them just get a private "You don't have permission" message.

Blocked users see only: *"You are not able to submit confessions in this server."*

---

## The dashboard

Log in with Discord and pick a server. The sidebar has two groups:

- **Workspace**: *Overview* (statistics, pending confessions, recent activity and a server health check that verifies the channels, the bot's channel permissions, moderator roles and the Confess panel), *Confessions* (search, status filters, sorting, and a detail panel with history and actions), *Approval Queue*, *Moderation* (a timeline of approvals, rejections, deletions, reveals and blocks) and *Blocked Authors*.
- **Management**: the settings, split into *General*, *Submission*, *Moderation*, *Privacy*, *Permissions* and *Threads*, plus *Blocked Words* and the *Reveal Audit Log*.

A new server shows a **Setup Guide** that walks through the confession channel, moderation, privacy and moderator roles, then posts the Confess panel. Settings pages warn about unsaved changes before you leave. The dashboard works without JavaScript; with it, actions run without full page reloads.

## Settings reference

All settings are per server and edited in the dashboard. Anyone with **Manage Server** can change settings. Only moderators can reveal, block, approve or delete.

| Setting | Default | Notes |
| --- | --- | --- |
| Confession channel | | A text channel in the server. Required before anyone can confess. |
| Moderator channel | | The approval queue posts here. Required if *Require approval* is on, or if the filter action is *queue*. |
| Title template | `Anonymous Confession #{number}` | `{number}` is replaced with the confession number |
| Color | `#5865F2` | Embed color |
| Footer | | Optional embed footer |
| Threads | on | Creates a public thread on each confession |
| Auto-archive | 24 hours | 1 hour, 24 hours, 3 days or 1 week |
| Require approval | off | Confessions wait in the moderator channel until someone approves them |
| Blocked-word action | reject | `reject` discards the confession. `queue` sends it to the approval queue, flagged. |
| Allow images | off | PNG, JPEG, GIF or WebP, up to 8 MB. Animation is kept. |
| Cooldown | 60 s | Minimum time between one user's confessions. 0 = off. Maximum 24 h. |
| Daily cap | 10 | Confessions per user in a rolling 24 hours. 0 = unlimited. |
| Retention | forever | Erase confession authors after N days (1–3650) |
| Moderator roles | none | Roles that can reveal, block, approve and delete, in addition to Administrators |

**Blocked words** (dashboard → *Blocked Words*): plain entries match whole words, ignoring case. They are matched after Unicode normalization, so fullwidth letters and zero-width characters don't get around them. Regex entries are checked for patterns that could freeze the bot (for example, nested quantifiers like `(a+)+`, backreferences and lookarounds) and are rejected if unsafe. The page has a test box.

**Numbering:** every confession gets the next number for its server, including rejected ones. Numbers are never reused, so gaps are normal.

---

## How reveal and audit work

1. When someone confesses, Whisper encrypts their user ID with a key derived from `ENCRYPTION_KEY`. The server ID and confession number are used as authenticated data.
2. A moderator reveals the author in one of three ways: `/getconfession`, the **Reveal Confessor** context menu, or **Reveal author** in a confession's detail panel in the dashboard (after a confirmation prompt that explains the audit trail). Whisper checks that the person is a moderator, decrypts the ID, and shows the result only to that moderator.
3. Before the result is shown, Whisper writes an audit row: **who revealed**, **which confession number**, **method** (`command`, `context_menu` or `web`) and **time**. The author is not part of the row.
4. Anyone with Manage Server can view the log under *Reveal Audit Log*, filterable by confession, moderator and method. Admins can use it to spot abuse of the reveal feature.

`/blockauthor` and the dashboard's **Block author** decrypt the author only in memory, to compute the block hash. Nothing is shown and nothing is written to the audit log, because nobody learns the identity.

Reveals and blocks by number fail with a clear message once the author has been erased, whether by rejection, deletion or retention.

---

## Backups

You need **both** of these:

1. **The `/data` volume**, which holds the SQLite database.
2. **Your `ENCRYPTION_KEY`**, stored somewhere safe and *separate* from the database backup.

Without the key, a restored database still works for posting, but no past confession can ever be revealed, and existing blocks stop matching. If someone gets *both* the database and the key, they can decrypt every stored author.

An example backup of the named volume:

```bash
docker compose exec whisper node -e "require('better-sqlite3')('/data/whisper.db').backup('/data/backup.db').then(()=>console.log('ok'))"
docker compose cp whisper:/data/backup.db ./whisper-backup-$(date +%F).db
```

---

## FAQ

**Is it really anonymous?**
From other members, yes. From server moderators, no, by design: moderators can reveal an author when a confession breaks the rules. The audit log makes those reveals visible to the rest of the staff. If you host Whisper, you hold the key and could decrypt authors too.

**What happens when the bot is kicked or leaves a server?**
Nothing is deleted. The server's settings, confessions, blocks and audit log stay in the database, so re-inviting the bot restores everything. To remove a server's data, delete its rows from the database, or set a short retention period before removing the bot.

**I lost my `ENCRYPTION_KEY`.**
Past authors can't be recovered. Generate a new key to keep going. New confessions will work, but old ones can't be revealed and the block list needs rebuilding.

**Can I rotate the key?**
Not automatically yet. Rotating the key makes existing authors and blocks unreadable, just like losing it.

**Slash commands don't show up.**
Global commands can take a few minutes to appear the first time. Also check that the bot was invited with the `applications.commands` scope. The dashboard's invite button does this.

**"Login with Discord failed".**
The redirect URI in the developer portal must exactly match `PUBLIC_URL/auth/callback`, including http vs https and the port.

**The dashboard says the bot is missing permissions.**
The settings page checks the bot's permissions in the channels you picked and lists what's missing. Fix the channel overrides for the bot's role.

**Does Whisper support DMs, anonymous replies, multiple confession channels or stats?**
No. These are deliberately out of scope.

---

## Development

```bash
npm install
cp .env.example .env   # set DATABASE_PATH=./data/whisper.db for local runs
npm run dev            # tsx watch
npm run typecheck
npm test
npm run build && npm start
```

The code in `src/` is organized by area:

```
src/
  config/   env parsing (zod)
  crypto/   AES-GCM, HKDF, HMAC helpers
  db/       SQLite schema, migrations and queries
  bot/      discord.js client, commands, interaction handlers, confession service
  web/      Express dashboard: OAuth, sessions, CSRF, routes, settings validation
    views/  server-rendered pages; ui.ts and icons.ts hold shared components
  jobs/     retention and cleanup
  util/     SSRF-safe fetch, image sanitizing, blocked-word matcher, rate limits, authorization
public/     dashboard CSS/JS and icons (no inline scripts or styles: strict CSP)
test/       vitest
```

---

## Release process

1. Update `version` in `package.json` and commit.
2. Tag and push:
   ```bash
   git tag v1.2.3
   git push origin v1.2.3
   ```
3. `.github/workflows/release.yml` builds `linux/amd64` and `linux/arm64` images and pushes them to `ghcr.io/<owner>/whisper` with the tags `1.2.3`, `1.2`, `1` and `latest`.
4. The first time, make the package public: GitHub → your profile → **Packages** → *whisper* → **Package settings** → **Change visibility**.

CI (`.github/workflows/ci.yml`) runs the typecheck, the tests and a Docker build on every pull request and every push to `main`.

---

## License

[GNU AGPL-3.0](LICENSE). If you run a modified version as a network service, you must offer its users the source. Set `SOURCE_URL` to your fork so the dashboard footer links to it.

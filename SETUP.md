# Setting up Phoenix Eye

One-off steps to switch on uploads, sign-ups and processing. Everything here is free at
the club's size. Secrets go straight into GitHub's secrets screen, never into this
repository or a chat; the deploy workflow copies them to Cloudflare.

## Already done

- Cloudflare (club Gmail account): R2 switched on, bucket **nhcc-nets**, service address
  **https://nhcc-nets.newbyhallcc.workers.dev**.
- Cloudflare budget alerts to the club Gmail: at $0.01, $1 and $5 of projected spend
  (on top of Cloudflare's default $10/$20/$50/$100 alert).
- The login-email script in the club Gmail (`setup/mail-relay.gs`).
- A Cloudflare API token, saved in GitHub as `CLOUDFLARE_API_TOKEN` (with
  `CLOUDFLARE_ACCOUNT_ID`), so GitHub can deploy the storage service.

## 1. GitHub Pages (the app)

Repository **Settings → Pages**: Source **Deploy from a branch**, branch **main**, folder
**/docs**, **Save**. The app appears at https://newbyhallcricketclub.github.io/NHCC-Nets/

## 2. A GitHub token so uploads can start processing

GitHub only gives these to people's accounts, not to organisations. It doesn't link
anything: it's a key that can do one thing, start workflows in NHCC-Nets. If the club has
its own GitHub account (e.g. registered to the club Gmail), make it there so it doesn't
depend on one person; otherwise your own is fine.

**Settings → Developer settings → Personal access tokens → Fine-grained tokens →
Generate new token**: resource owner **newbyhallcricketclub**, **Only select repositories
→ NHCC-Nets**, Repository permissions **Actions: Read and write** (nothing else), the
longest expiry offered (put a renewal reminder in the calendar). If the organisation asks
for approval, approve it under the organisation's **Settings → Personal access tokens →
Pending requests**. Copy the token.

## 3. GitHub secrets and variable

Repository **Settings → Secrets and variables → Actions**.

**Secrets** tab → New repository secret, one each:

| Name | Value |
|---|---|
| `NETS_SECRET` | a long random string (40+ characters, e.g. from a password generator) |
| `MAIL_URL` | the mail script's web app URL |
| `MAIL_KEY` | the `MAIL_KEY` string from the mail script's Script properties |
| `COACHES` | emails of people who can upload and tag, separated by commas |
| `GH_DISPATCH_TOKEN` | the token from step 2 |

**Variables** tab → New repository variable: `NETS_API` =
`https://nhcc-nets.newbyhallcc.workers.dev`

## 4. Deploy

**Actions → Deploy storage service → Run workflow**. It publishes the storage service and
copies the secrets across. Run it again whenever you change one of the secrets.

## 5. Try it

Open the app, **Sign up** with an email listed in `COACHES`, and check the 6-digit code
arrives from the club Gmail (look in junk the first time).

## How it runs after that

- At nets the recorder keeps clips on the phone. After the session, a coach taps
  **Upload** (best on WiFi).
- As soon as the upload finishes, GitHub is told to process it (about 5 minutes for 200
  balls, plus a minute or two to start). If it didn't start, the tagging page shows a
  **Process now** button; it can also be run from **Actions → Process nets sessions**.
- A coach confirms names on the tagging page; clips then appear in each player's
  **My clips**. Saving tags also starts a short run that learns everyone's look.

## Storage and charges

- R2 storage is free up to 10 GB. The tagging page shows how much is used, and the coaches
  are emailed when it passes 80%, 90% and 100%.
- Clips where nobody was named are deleted automatically four weeks after the session
  (a daily job in Cloudflare; it can be switched off on the tagging page).
- To free more space, delete old sessions from the tagging page (the privacy notice says
  clips go at the end of each season).
- Cloudflare's own budget alert emails the club Gmail as soon as there's any charge.

# Setting up NHCC Nets

One-off steps to switch on uploads, sign-ups and automatic processing. Everything here is
free at the club's size. Nothing secret goes in this repository or in chat: secrets go
straight into GitHub's secrets screen.

## 1. GitHub Pages (the app)

Repository **Settings → Pages**: Source **Deploy from a branch**, branch **main**, folder
**/docs**, **Save**. The app appears at https://newbyhallcricketclub.github.io/NHCC-Nets/

## 2. Cloudflare storage

In the Cloudflare dashboard (logged in with the club Gmail):

1. **R2 Object Storage**: switch it on. Cloudflare asks for a card even on the free
   allowance; nothing is charged under 10 GB of storage.
2. Create a bucket named **nhcc-nets**.
3. **My Profile → API Tokens → Create Token → Create Custom Token**, with these
   permissions: *Account · Workers Scripts · Edit* and *Account · Workers R2 Storage · Edit*.
   Copy the token.
4. Note the **Account ID** (on the right of the Workers & Pages overview page).

## 3. Login emails from the club Gmail

1. Signed in to the club Gmail, go to https://script.google.com → **New project**.
2. Replace the code with the contents of `setup/mail-relay.gs`, and save.
3. **Project Settings → Script properties → Add**: name `MAIL_KEY`, value: a long random
   string you make up (40+ characters). Keep it for step 4.
4. **Deploy → New deployment → Web app**: Execute as **Me**, Who has access **Anyone**.
   Authorise it when asked, then copy the **Web app URL**.

## 4. GitHub secrets

Repository **Settings → Secrets and variables → Actions → New repository secret**:

| Name | Value |
|---|---|
| `CLOUDFLARE_API_TOKEN` | the token from 2.3 |
| `CLOUDFLARE_ACCOUNT_ID` | the account ID from 2.4 |
| `NETS_SECRET` | another long random string you make up (40+ characters) |
| `COACHES` | emails of people who can upload and tag, separated by commas |
| `MAIL_URL` | the web app URL from 3.4 |
| `MAIL_KEY` | the same string as in 3.3 |

Then **Actions → Deploy storage service → Run workflow**. Its log shows the service's
address (ending `workers.dev`). Under **Secrets and variables → Actions → Variables**, add
a variable `NETS_API` with that address, so the processing job can find it, and the app's
`docs/js/config.js` gets the same address in `API_BASE`.

## How it runs after that

- At nets the recorder keeps clips on the phone. After the session, a coach taps
  **Upload** (best on WiFi).
- Every 30 minutes GitHub checks for finished uploads and processes them (about 5
  minutes for 200 balls). The tagging page shows each session's progress.
- A coach confirms names on the tagging page. Clips then appear in each player's
  **My clips**, and the next run learns everyone's look for better suggestions.
- GitHub pauses scheduled jobs in repositories with no activity for 60 days; if that
  happens before next winter, re-enable it from the Actions tab.

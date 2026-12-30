# Setting up NHCC Nets

One-off steps to switch on uploads, sign-ups and processing. Everything here is free at
the club's size. Secrets go straight into Cloudflare's and GitHub's own screens, never
into this repository or a chat.

The storage service lives in the club's Cloudflare account (logged in with the club
Gmail) at **https://nhcc-nets.newbyhallcc.workers.dev**. Claude deploys it through the
Cloudflare connector; the steps below are the parts only a person can do.

## 1. GitHub Pages (the app)

Repository **Settings → Pages**: Source **Deploy from a branch**, branch **main**, folder
**/docs**, **Save**. The app appears at https://newbyhallcricketclub.github.io/NHCC-Nets/

## 2. Switch on R2 storage

Cloudflare dashboard → **R2 Object Storage** → switch it on. Cloudflare asks for a card
even on the free allowance; nothing is charged under 10 GB of storage. Then Claude creates
the **nhcc-nets** bucket and deploys the storage service.

## 3. Login emails from the club Gmail

On a device signed in to the club Gmail (not a work laptop):

1. On GitHub open `setup/mail-relay.gs`, tap **Raw** and copy it all.
2. https://script.google.com → **New project**. Replace the code with the copied text,
   name the project *NHCC Nets mail*, save.
3. **Project Settings → Script properties → Add**: name `MAIL_KEY`, value a long random
   string (40+ characters, e.g. from a password generator). Keep it for step 5.
4. **Deploy → New deployment → Web app**: Execute as **Me**, Who has access **Anyone**,
   **Deploy**. Authorise with the club account (on "Google hasn't verified this app":
   **Advanced → Go to NHCC Nets mail → Allow**; it's your own script). Copy the
   **Web app URL**.

## 4. A GitHub token so uploads can start processing

GitHub (your account) → **Settings → Developer settings → Personal access tokens →
Fine-grained tokens → Generate new token**: resource owner **newbyhallcricketclub**,
**Only select repositories → NHCC-Nets**, Repository permissions **Actions: Read and
write** (nothing else), the longest expiry offered (put a renewal reminder in your
calendar). If the organisation asks for approval, approve it under the organisation's
**Settings → Personal access tokens → Pending requests**. Copy the token.

## 5. Secrets for the storage service (Cloudflare)

Cloudflare dashboard → **Workers & Pages → nhcc-nets → Settings → Variables and
Secrets → Add**, type **Secret**, one each:

| Name | Value |
|---|---|
| `NETS_SECRET` | a new long random string (different from MAIL_KEY); keep it for step 6 |
| `MAIL_KEY` | the string from 3.3 |
| `MAIL_URL` | the web app URL from 3.4 |
| `GH_TOKEN` | the token from step 4 |
| `COACHES` | emails of people who can upload and tag, separated by commas |

## 6. GitHub (so processing can reach the storage)

Repository **Settings → Secrets and variables → Actions**:

- **Secrets** tab → New repository secret: `NETS_SECRET`, the same string as in step 5.
- **Variables** tab → New repository variable: `NETS_API` =
  `https://nhcc-nets.newbyhallcc.workers.dev`

## 7. Try it

Open the app, **Sign up** with an email listed in `COACHES`, and check the 6-digit code
arrives from the club Gmail (look in junk the first time).

## How it runs after that

- At nets the recorder keeps clips on the phone. After the session, a coach taps
  **Upload** (best on WiFi).
- As soon as the upload finishes, GitHub is told to process it (about 5 minutes for 200
  balls, plus a minute or two to start).
- If it didn't start, the tagging page shows a **Process now** button. It can also be
  run from the repository's **Actions** tab → Process nets sessions → Run workflow.
- A coach confirms names on the tagging page; clips then appear in each player's
  **My clips**. Saving tags also starts a short run that learns everyone's look.

## Updating the storage service

Changes to `worker/` are deployed by Claude through the Cloudflare connector. To let
GitHub deploy them by itself instead, add `CLOUDFLARE_API_TOKEN` (Cloudflare token from
the "Edit Cloudflare Workers" template) and `CLOUDFLARE_ACCOUNT_ID` as repository
secrets; the "Deploy storage service" workflow then runs on every change. If you do, add
the step 5 values as GitHub secrets too (`GH_DISPATCH_TOKEN` for the GitHub token), as
that workflow copies them across on each deploy.

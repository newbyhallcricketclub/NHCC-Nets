# Stream consents

Records who has agreed to a Newby Hall match being live streamed, following the ECB's
photo, video and live streaming guidance, and tells the stream overlay whether it may show
the picture. It runs as `nhcc-stream` in the club's Cloudflare account, separately from the
nets app. This repository holds only the code: names and answers stay in Cloudflare.

A match can be streamed only when the opposition, umpires and scorers agreed at least 48
hours before the start, everyone in both teams has said yes (a parent or carer for
under-18s), and someone has done the check at the toss on the day.

- `src/pack.js`: the policy, privacy notice, ground notice and consent wording. If the
  meaning changes, change `NOTICE_VERSION` too.
- `src/index.js`: the rules and records. `check()` decides whether a match is cleared.
- Tests: `node stream/test/consent.test.mjs`. Try it locally: `node stream/test/local.mjs`.

**To go live:** add a GitHub secret `STREAM_ADMINS` (emails that can run it, separated by
commas; without it, the `COACHES` list is used), then run **Actions > Deploy stream
consents**. Nothing deploys by itself.

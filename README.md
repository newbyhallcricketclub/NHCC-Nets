# NHCC Nets

Video, bowling speed and pitch maps from club nets, for Newby Hall Cricket Club.
A phone or iPad on a tripod behind the bowler's stumps saves a short clip of every ball.
After the session the clips are processed, a coach confirms who bowled and batted, and
each player (or a junior's parent) can watch their own balls back.

It runs on iPhone, iPad and Android as a web app: no app store, nothing to pay.

## What's here

| Folder | What it is |
|---|---|
| `docs/` | The web app, served by GitHub Pages: recorder, tagging page and "My clips" |
| `processing/` | The processing engine (Python): ball tracking, speed, bounce, grouping players |

No footage, names or tags are ever stored in this repository. Clips, results and the
players list will live in the club's private storage, behind a login.

## At nets

1. Tripod about 4 m behind the bowler's stumps, about 1.3–1.5 m up, phone upright,
   pointing straight down the pitch with both sets of stumps in view.
2. Open the app, **Record nets**, enter the net name and pitch length, **Start camera**.
3. With the net empty, tap the bottom and top of the near stumps, then the far stumps.
   A magnifier helps you place each mark.
4. **Start recording**. A clip is saved each time a bowler runs in. **Record now** catches
   anything it misses; **Delete last** removes a false start.
5. **End** when you're done. Clips stay on the phone until they're uploaded.

Keep the phone on charge or a power bank: the screen stays on for the whole session.

## How processing works

For each clip (`processing/nets/`):

- **Bowler**: found by comparing each frame with the empty background.
- **Ball**: small moving blobs away from people, joined into a flight path.
- **Speed and bounce**: the path is fitted with a 3D flight model (gravity and air drag)
  through a camera model built from the stump taps. Speed comes from the real distance
  the ball covers after release, wherever the bowler lets go; the bounce point gives the
  length and line for the pitch map.
- **Players**: colour signatures of kit and build (head and hair, shirt, trousers), not
  faces. Lookalike bowlers are grouped; batters are split into stints. Names are suggested
  from earlier weeks and the coach confirms; confirmed tags teach the next session.

On the sample clips the speeds came within 3 mph of Fulltrack's. About 4–5 seconds per
clip, so a 200-ball session takes roughly 5 minutes on GitHub's free machines.

```
pip install -r processing/requirements.txt          # plus ffmpeg
cd processing
python -m nets process <session folder> [--library players.json]
python -m nets learn <session folder> --library players.json --tags tags.json
python tests/test_flight.py                          # synthetic checks, no footage needed
```

A session folder is what the recorder produces: `session.json` (net, pitch length, stump
taps, clip list), `clips/` and `empty.jpg`. Results go to `out/` (`results.json`, viewing
copies with the ball's path drawn on, thumbnails).

## Still to come

- Private storage and logins (Cloudflare): uploads from the recorder, emailed login codes,
  each player sees only their own clips, juniors through a parent's email.
- Processing starting automatically on GitHub Actions when an upload finishes.

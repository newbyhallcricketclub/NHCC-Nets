# Phoenix Eye

Newby Hall Cricket Club's nets video app. Behind the scenes the repository, storage service and
bucket keep their original `nhcc-nets` names, so links and installed copies carry on working.

Video, bowling speed and pitch maps from club nets, for Newby Hall Cricket Club.
A phone or iPad on a tripod behind the bowler's stumps saves a short clip of every ball.
After the session the clips are processed, a coach confirms who bowled and batted, and
each player (or a junior's parent) can watch their own balls back.

It runs on iPhone, iPad and Android as a web app: no app store, nothing to pay.

## What's here

| Folder | What it is |
|---|---|
| `docs/` | The web app, served by GitHub Pages: recorder (finds the stumps itself), sign-up, tagging, "My clips", privacy notice |
| `processing/` | The processing engine (Python): ball tracking, speed, bounce, grouping players |
| `worker/` | The club's private storage and logins (a Cloudflare Worker with an R2 bucket) |
| `setup/` | The small script that sends login codes from the club Gmail |
| `.github/workflows/` | Tests, processing (started when an upload finishes), deploying the Worker |

No footage, names or tags are ever stored in this repository. Clips, results and the
players list live in the club's private storage, behind a login. Setup steps: `SETUP.md`.

## Who sees what

- People **sign up** (name, email, agreeing to the Phoenix Eye privacy notice). Parents sign up
  juniors. Only signed-up people appear in the tagging list.
- Every clip is kept, but a clip can only be watched by someone **tagged in it**: the
  bowler or the batter (a junior's clips by the parent who signed them up). So a tagged
  batter also sees the untagged bowler in their clip, and the other way round.
- Clips where no ball was found (batters walking in, people walking past) are held back;
  a coach can keep any that were real balls, or hide clips that weren't.
- Coaches (emails listed in the `COACHES` secret) upload and tag, and can see everything.
- Players can upload their own **solo bowling machine sessions**. Those are named by
  themselves (the machine as bowler, the uploader's player as batter) once processed,
  and only the player who uploaded one (or a coach) can add to it or delete it.
- Videos are served through links that only open that clip and expire after 12 hours.

## Staying free

R2 storage is free up to 10 GB. The tagging page shows how much is used, coaches are
emailed as it passes 80%, 90% and 100%, clips with nobody named are deleted four weeks
after the session (a daily Cloudflare job; switchable on the tagging page), and old
sessions can be deleted from the tagging page. A Cloudflare budget alert also emails the club Gmail at the first charge.

## At nets

1. Measure the stumps out to the pitch length with a tape. Tripod about 4 m behind the
   bowler's stumps, as high as it goes, a little to one side so the bowler doesn't block
   the far end, phone upright and pointing down the pitch.
2. Open the app, **Record nets**, enter the net name and pitch length, **Start camera**.
   Line the stumps up roughly in the two boxes on screen and clear the net.
3. The app looks for the stumps and marks the bottom and top of the near middle stump, and
   the far middle stump once you've entered the distance. Measure from the near middle stump
   to the spot under the phone and enter it. Blue strip and stump outlines are drawn from the
   marks: check they sit on the real ones. Tap near a mark to move it, tap any it couldn't
   find (a magnifier helps), or **Find stumps** to look again. (The measured distance is what
   makes the speeds reliable: a small slip on the tiny far stumps doesn't matter.)
4. **Start recording**. A clip is saved each time a bowler runs in. **Record now** catches
   anything it misses; **Delete last** removes a false start. The blue strip stays on
   faintly: if it no longer lines up, the tripod has moved, so tap **Recalibrate** and tap
   the stumps again. Clips from then on use the new setup.
5. **End** when you're done. Clips stay on the phone until a coach taps **Upload**
   (best on WiFi). Processing starts as soon as the upload finishes, and the session
   appears on the tagging page about 10 minutes later. If it didn't start, the tagging
   page has a **Process now** button.

Keep the phone on charge or a power bank: the screen stays on for the whole session.

### With a bowling machine

**Record nets** has a **Bowlers | Bowling machine** choice (the home page's *Solo net with a
bowling machine* link opens it ready chosen). Set up as above with the tripod behind the
machine. After the stumps, tapping where the ball comes out of the machine is optional. While
recording, the phone runs two overlapping 8.5-second recordings, started 3.5 seconds apart,
and has three ways to tell a ball has gone:

- **The mouth** (if tapped): a small, quick flicker in a narrow strip from the machine's
  mouth towards the far stumps, with nothing big moving.
- **The ball in flight**: in a sharper close-up of the air over the pitch (from 1.5 m in front
  of the stumps to just past halfway, worked out from the stumps setup), a small patch that
  differs from the frames either side and moves towards the far stumps for four frames,
  slowing as it goes. Nothing new is followed in the batter's box.
- **Sound**: a short, sharp sound well above the hall's usual level that dies away again
  (the machine firing, or the bat). The microphone is analysed on the phone and never
  recorded; clips have no sound.

Triggers within 1.5 seconds of each other count as one ball, timed by the most precise. A
recording with a ball is kept, with the moment and the trigger noted; the rest are thrown
away. Every ball lands in a recording with at least 1.5 seconds before it and 3.5 after. Phones that can't run two
recordings at once fall back to back-to-back clips. When uploading, the batter is chosen
(a coach can choose "several batters" instead).

Processing uses the noted moment instead of looking for a bowler (searching from up to a
second earlier for a sound or a ball first seen in flight). It starts the clip just before the ball, looks for a ball heading for the far stumps (it often climbs the
picture, as it leaves the machine below the camera), finds the bounce from the first sharp
upward turn, and fits the flight from the machine's height. Machine clips where no ball is
found are held back, like clips with bowlers.

## How processing works

For each clip (`processing/nets/`):

- **Bowler**: found by comparing each frame with the empty background.
- **Ball**: small moving blobs away from people, joined into a flight path.
- **Speed and bounce**: the path is fitted with a 3D flight model (gravity and air drag)
  through a camera model built from the stump taps. Speed comes from the real distance
  the ball covers after release, wherever the bowler lets go; the bounce point gives the
  length and line for the pitch map.
- **At the stumps**: the fitted flight is carried on to the batter's stumps, giving the
  line there and whether it would have hit them (a prediction once the batter has played it).
- **Batter close-up**: a second, smaller video cropped steadily around the batter, centred
  on where the picture differs from the empty net. Where the batter stands beside the
  stumps also gives a first guess at whether they bat right- or left-handed.
- **Body position**: Google's MediaPipe pose model finds the batter's head, shoulders, hips
  and feet as the ball arrives (and a moment before). From that: the head's distance from
  the line of the ball, how far it moved across, and whether it stayed inside the feet. The
  processing workflow downloads the model (a fixed version, checked against its fingerprint)
  into `processing/models/`; without it, body position is left out.
- **Players**: colour signatures of kit and build (head and hair, shirt, trousers), not
  faces. Lookalike bowlers are grouped; batters are split into stints. Names are suggested
  from earlier weeks and the coach confirms; confirmed tags teach the next session.

On the sample clips the speeds came within 3 mph of Fulltrack's. About 4–5 seconds per
clip, so a 200-ball session takes roughly 5 minutes on GitHub's free machines.

```
pip install -r processing/requirements.txt          # plus ffmpeg
# optional, for body position: the pose model the workflow uses
mkdir -p processing/models && curl -L -o processing/models/pose_landmarker_full.task https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task
cd processing
python -m nets process <session folder> [--library players.json]
python -m nets learn <session folder> --library players.json --tags tags.json
python -m pytest tests                              # synthetic checks, no footage needed
```

A session folder is what the recorder produces: `session.json` (net, pitch length, stump
taps and tripod distance, clip list, with per-clip setups after a Recalibrate), `clips/` and
`empty.jpg` (plus `empty-2.jpg`… after a Recalibrate). Results go to `out/` (`results.json`, viewing
copies with the ball's path drawn on, thumbnails).

## Tests

```
python processing/tests/test_flight.py     # speed and bounce on synthetic flights
python processing/tests/test_machine.py    # a made-up bowling machine clip, end to end
node docs/test/machine.test.mjs            # the machine recorder: overlapping clips, spotting the ball
node worker/test/api.test.mjs              # sign-up, logins, uploads, tags, who sees what
node worker/test/local.mjs                 # run the Worker locally with in-memory storage
```

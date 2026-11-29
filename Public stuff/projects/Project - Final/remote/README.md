# Talking to jim from an iPhone

An iPhone can't act as a Bluetooth or USB speaker or microphone for the UNO Q,
so the phone talks to jim over the network instead. There are two ways:

| | Jim Remote page | "Talk to Jim" Shortcut |
|---|---|---|
| Open with | https://iliketocode2.github.io/jim-remote/ | "Hey Siri, talk to Jim" |
| Speech to text | Safari's speech recognition, hold to talk | Siri dictation |
| Path to jim | MQTT `wss://test.mosquitto.org:8081` (same broker as jim's `ws://…:8080`) | HTTP `POST http://<jim>:8095/ask` ([ask_server.py](../unoq_app/python/ask_server.py)) |
| Works on | any network | same network as jim (or jim on the phone's hotspot) |
| jim's voice | Will's voice clips for fixed phrases, iPhone voice for the rest | Siri's voice |
| Setup | none | build once: [SHORTCUT.md](SHORTCUT.md) |

jim's brain is the same for both: a command from the page or the Shortcut goes
through the same queue, planner and skills as one typed into MQTT.

## Camera view

The **Camera** button shows what jim's webcam sees, with a dashed square
marking what the recognition model looks at (the centre crop). The frames come
over MQTT, because a github.io page can't load plain-HTTP images from jim's
home network:

- While the panel is open, the page publishes "on" to `ME193/q/will/cam/watch`
  every 5 s.
- jim then publishes 320×240 JPEGs (about 7 KB each, 3 per second) to
  `ME193/q/will/cam`, and stops 15 s after the last "on", so closing the tab
  stops the feed.
- When jim can't send frames, it says why on `ME193/q/will/cam/info`.
- The broker is public, so anyone subscribed to that topic sees the frames
  while the view is open.

The app owns the camera (Linux allows one reader), and the video feed,
"what am I holding?" and the photo collector share its frames. That ownership
is what fixed the collector's "no camera connected": it used to open the camera
as a second program.

## Why the page needs the encrypted broker port

Safari only allows the microphone on HTTPS pages, and an HTTPS page can only
open encrypted websockets (`wss://`). test.mosquitto.org serves the same
broker on 8080 (`ws://`, which jim uses, as the assignment says) and 8081
(`wss://`, which the page uses), so they see the same topics.

## Will's voice

[render_phrases.py](render_phrases.py) renders jim's fixed phrases ("I am
done.", "Let me think.", "I'm not sure.", ...) with the Chatterbox voice clone
from the `video_scripts` project, checks each with Whisper (all 12 matched
1.00), and writes `site/clips/*.mp3` and `site/phrases.json`. The page plays a
clip when a reply matches a phrase, or starts with one ("Sorry, I can't do
that: <reason>" = clip + iPhone voice for the reason).

## Publishing

The page lives in its own public repo, `iliketocode2/jim-remote` (GitHub
Pages from `main`), so nothing else from this project is public. To update it:

```bash
cp -r "Public stuff/projects/Project - Final/remote/site/." "C:/Users/goldm/GitHub Projects/jim-remote/"
cd "C:/Users/goldm/GitHub Projects/jim-remote" && git add -A && git commit -m "..." && git push
```

## Tested so far

- Page ↔ broker ↔ a stand-in for jim (desktop Chromium): commands go out,
  replies, the per-command summary and `/status` come back, and the clips play
  in the right order. This includes the case where the speech engine never
  says it finished, which happens on iOS and used to silence the page.
- Barge-in (desktop, fake recogniser and fake audio with realistic timing):
  pressing talk cancels the phone voice and pauses the clip in the same
  instant, the mic opens 200 ms later, nothing plays while the button is
  held, and replies that arrive meanwhile play after release. `/stop` plays
  only the "Stopped." clip.
- iPhone round 2 found two problems: the mic sometimes never started, and some
  replies weren't spoken. Fixes, tested on desktop with iOS-like fakes:
  - Speech recognition runs in short sessions that restart while the button
    is held, and words carry over between them.
  - A mic that hasn't confirmed it started after 1.5 s is abandoned and
    retried. The first version of this fix waited forever for the dead mic
    to report that it had ended; the test caught that.
  - Clips play through Web Audio, which is resumed on every tap. A clip that
    still can't play within 600 ms is said with the phone voice, so no reply
    is skipped.
  - `navigator.audioSession` is set back to "playback" after each recording,
    so sound comes out of the loudspeaker instead of the earpiece.
  - `?debug=1` shows an event log on the page.
- `/ask`: offline tests over real HTTP (tests/test_offline.py), and against
  the real jim: "I am done" in 26 s.
- **Not yet:** the microphone on a real iPhone, and both paths against the
  real jim (it was offline while these were built).

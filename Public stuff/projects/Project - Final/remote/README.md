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
- `/ask`: offline tests over real HTTP (tests/test_offline.py).
- **Not yet:** the microphone on a real iPhone, and both paths against the
  real jim (it was offline while these were built).

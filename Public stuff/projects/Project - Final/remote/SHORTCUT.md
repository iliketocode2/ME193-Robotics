# "Talk to Jim": an iOS Shortcut

Say **"Hey Siri, talk to Jim"**, speak a command, and Siri reads jim's answer.
It takes about 2 minutes to build. iOS only imports signed shortcut files, so
you build it yourself in the Shortcuts app.

## What you need

- jim running the app (it listens on port **8095**).
- The phone and jim **on the same network.** At home that's the Fios Wi-Fi.
  In class, put jim on your iPhone's hotspot, because campus Wi-Fi usually
  blocks devices from talking to each other.
- jim's IP address on that network. `/status` doesn't show it, so run
  `python tools/deploy.py --cmd "hostname -I"` and use the address that
  doesn't start with 172. On the hotspot it usually looks like `172.20.10.x`
  (pick the one that isn't a Docker address: Docker uses `172.17.` and
  `172.18.`).

Check it first: open `http://<jim-ip>:8095/health` in Safari on the phone.
It should say `ok`.

## Build it

1. Open **Shortcuts**, tap **+**, and name the shortcut **Talk to Jim**. Siri
   uses the name as the phrase.
2. Add **Dictate Text**. Set *Stop Listening* to **After Pause**.
3. Add **Get Contents of URL**:
   - URL: `http://<jim-ip>:8095/ask`
   - Tap *Show More*. Method: **POST**. Request Body: **JSON**.
   - Add a field: key `text`, type **Text**, value **Dictated Text** (pick it
     from the variables above the keyboard).
4. Add **Speak Text** and set it to speak **Contents of URL**.

The first run asks for permission to use the local network. Allow it.

## Using it

- "Hey Siri, talk to Jim." Then: *"what am I holding?"*, *"write Hi on the
  LED matrix"*, *"this is my HC-SR04 sensor"*.
- It waits until jim has finished (usually 15-30 s) and reads everything jim
  said. If jim takes longer than 150 s, it says it's still working.
- Say *"slash status"* and Siri types `/ status`, which jim won't understand.
  For status, use the Jim Remote page's button, or make a second shortcut
  that skips Dictate Text and sends the text `/status`.

## If it fails

| What happens | Why / fix |
|---|---|
| "Could not connect to the server" | Wrong IP, or the phone isn't on jim's network. Check `/health` in Safari. |
| Nothing for a long time, then a timeout | jim's model is warming up (about 3 minutes after the LLM restarts). Try `/health`, then again a bit later. |
| Siri reads "I didn't catch that" | Dictation came back empty. Speak right after the beep. |

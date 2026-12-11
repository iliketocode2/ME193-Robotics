# How Jim works: voice-over script

Video: `how_jim_works.mp4` (1:18). The script is 168 spoken words, which comes to about 67 seconds at 150 words per minute. Each line starts at the time shown and fits its scene with at least half a second to spare. Spoken words count numbers and letters the way you say them ("MQTT" is four, "16.9" is four).

| Start | Scene | Window | Say | Spoken words | Seconds at 150 wpm |
| --- | --- | --- | --- | --- | --- |
| 0:00 | Title | 5 s | Meet Jim: a language model running on an Arduino UNO Q. | 12 | 4.8 |
| 0:05 | Meet Jim | 5.5 s | The model, Qwen3, runs right on the board. No cloud. | 11 | 4.4 |
| 0:10.5 | MQTT | 6.5 s | Commands arrive over MQTT, from a laptop, the instructor or a phone. | 15 | 6.0 |
| 0:17 | Fast path | 6 s | A strict rule matches this one in about a millisecond. No model needed. | 13 | 5.2 |
| 0:23 | Skills | 6 s | "Hi" appears on the matrix, and "I am done" goes to fred. | 12 | 4.8 |
| 0:29 | Language model | 10 s | No rule matches, so the model plans. It reads 17 new tokens; a grammar keeps the JSON valid. 16.9 seconds. | 23 | 9.2 |
| 0:39 | Checks | 4.5 s | Code checks the plan after the model writes it. | 9 | 3.6 |
| 0:43.5 | Smile | 3.5 s | It passes, and the matrix smiles. | 6 | 2.4 |
| 0:47 | Refusal | 4 s | Jim can't do this, so it says why. | 8 | 3.2 |
| 0:51 | Design | 9 s | Jim also designs robots. Code checks power, torque, tipping and pins. A drone fails, so Jim offers the closest build. | 20 | 8.0 |
| 1:00 | Built around Jim | 8 s | Every robot is built around Jim. In the car, a power bank runs Jim; batteries run the motors. | 18 | 7.2 |
| 1:08 | Phone app | 6 s | The phone app lists parts, sizes printed parts and names parts by camera. | 13 | 5.2 |
| 1:14 | End | 4 s | Planned on the board. Checked before it runs. | 8 | 3.2 |

Notes for recording:

- The 16.9 seconds, 17 new tokens and 1,315 cached tokens come from the board's log of the "show me something happy on the matrix please" command, saved in `llm/bench/results/live_session_show_happy.jsonl`.
- The strict rule's ~1 ms is from the v5 rescore in the project README.
- The design scene says on screen that running a design on Jim hasn't been tested on the board yet. Don't say it works.
- The battery line is about the default car. The turret and the arm power their servos from a bench supply.
- The phone screenshots are demo mode, which the screen also shows.

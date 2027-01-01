# Match replay

Watch goals from real football matches in 3D, in your browser. Every player,
every pass, and the 40 seconds that led to each goal.

**[Open the live site](https://ishan9890.github.io/match-replay-web/)**

![A goal replayed from the stand, with the goals along the top, the score on the touchline board and the event list](docs/replay.png)

## What you can do

- Pick any of seven goals, in the order they were scored, then go straight on to
  the next one. The touchline board shows who scored.
- Look across the pitch from the stand, or switch to the view from above.
- Click a shot, foul or pass to jump to it.
- Select a player on the pitch or from the list to see their speed through the clip and the distance they ran.
- See who had the ball, second by second, with one lane per team under the pitch.
- Copy a link that opens at an exact moment.

Keys: Space plays and pauses, Left and Right move five seconds. On a phone the
pitch turns upright so the players stay readable.

## Run it

You need [Node.js](https://nodejs.org) 22 or newer.

```sh
npm install
npm run dev
```

Then open the address it prints. `npm run build` makes a plain static site in
`dist/` that any web host can serve.

## How it works

The original match files are about 400 MB each, far too big for a web page.
`tools/export_clips.py` streams through them and keeps only the seconds around
each goal. Positions are stored as whole centimetres in two bytes each.

The page is TypeScript and one HTML canvas, with no framework:

| File | Job |
| --- | --- |
| `src/clip.ts` | The clip format, and positions at any moment |
| `src/analysis.ts` | Speed, distance, possession and score |
| `src/project.ts` | The three camera views |
| `src/pitch.ts` | Drawing |
| `src/main.ts` | Controls and lists |
| `tools/export_clips.py` | Cutting clips from the original data |

To make the clips again, download the
[match files](https://huggingface.co/datasets/pysport/idsse-data) and run:

```sh
python tools/export_clips.py path/to/files public/clips
```

`tools/clips.json` chooses the matches, the team colours and how many seconds to
keep around each goal.

The view from the stand is drawn on the same flat canvas. Each place on the grass
goes through a small perspective formula, so there is no 3D library to download.

## Lining up two clocks

The data has two sources. Cameras record where everyone is 25 times a second.
People watching the match type in the passes and shots, on a separate clock. Put
together as they come, a pass can appear seconds after the ball has gone.

The export tool measures that delay for each half. It tries every shift of up to
five seconds and keeps the one where passers are closest to the ball:

| Match | Half | Delay | Ball to passer before | After | Passes |
| --- | --- | --- | --- | --- | --- |
| Köln v Bayern | 1 | 0.68 s | 2.8 m | 1.4 m | 518 |
| Köln v Bayern | 2 | 0.64 s | 4.1 m | 1.8 m | 365 |
| Bochum v Leverkusen | 1 | 1.76 s | 10.1 m | 1.5 m | 385 |
| Bochum v Leverkusen | 2 | 1.68 s | 11.2 m | 1.5 m | 244 |
| Düsseldorf v St. Pauli | 1 | -0.44 s | 1.9 m | 1.3 m | 484 |
| Düsseldorf v St. Pauli | 2 | -0.44 s | 2.2 m | 1.7 m | 345 |

Distances are medians. One shift per half fixes the clock, not each typing
error, so single passes can still be a moment early or late. Shots and goals use
the exact time supplied with the data instead.

## How the numbers are measured

- **Speed** is measured across 0.6 seconds, so small position errors cancel out.
  Anything above 12 m/s is treated as a tracking error and left blank.
- **Distance** is added up in steps of 0.2 seconds, and covers the clip only.
- **Possession** comes from the data. Time when the ball is out of play is not
  counted.
- Team colours are chosen for readability and may not match the shirts worn.

## Tests

```sh
npm test
python -m unittest discover tests
```

## Credits

- Match data: Bassek, M., Rein, R., Weber, H. and Memmert, D. *An integrated
  dataset of spatiotemporal and event data in elite soccer.* Scientific Data 12,
  195 (2025). [doi.org/10.1038/s41597-025-04505-y](https://doi.org/10.1038/s41597-025-04505-y).
  Used under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Changes:
  cut into short clips, rounded to the nearest centimetre, and converted to JSON.
- Builds on ideas from [pitch-replay](https://github.com/Sujar-Henry/pitch-replay)
  by Sujar Henry, a desktop replay viewer, including how speed is measured. The
  code here was written separately.
- Typeface: Anek Latin, under the SIL Open Font License.

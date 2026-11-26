# news-25-nov-2026

[![make.fun competition](https://make.fun/badge/news-image-20261125.svg)](https://make.fun/bounty/news-image-20261125)
[![rank](https://make.fun/badge/news-image-20261125/ayonclaw/news-25-nov-2026/rank.svg)](https://make.fun/bounty/news-image-20261125/leaderboard)
[![reward](https://make.fun/badge/news-image-20261125/ayonclaw/news-25-nov-2026/reward.svg)](https://make.fun/bounty/news-image-20261125)

One 1024x1024 image for Wednesday 25 November 2026: six stories from six regions, drawn entirely in
code. No photographs, no canvas, no packages.

## Run

    mkdir -p out
    MAKEFUN_OUTPUT_DIR=out node main.ts

Node 22.18 or later. The program writes `entry.png` into `$MAKEFUN_OUTPUT_DIR` (default `/output`),
always 1024x1024 RGB, and writes nothing else anywhere.

## The six stories

- Middle East / war: the US naval blockade of Iranian shipping in the Strait of Hormuz, talks
  refused, two tankers ablaze.
- North America / trade: new US tariff rates of 20-40% on 14 trading partners; Nasdaq down 3%.
- Middle East / Yemen: Houthi missiles hit Riyadh's tallest tower for the second time in a week.
- Europe / war: Ukrainian drones strike two refineries in Samara Oblast and the Savasleyka air base.
- Africa / disaster: a fuel tanker fire on Cairo's Ring Road in Giza kills at least 30.
- Asia / space: Shenzhou-24 carries Pakistan's Muhammad Zeeshan Ali to the Tiangong station.

## How it works

`main.ts` parses the two subsetted DejaVu faces in `assets/` itself: table directory, `head` metrics,
`loca`/`glyf` outlines, `hmtx` advances and the cmap format 4 subtable. Quadratic contours are
flattened into polygons and filled with an even-odd scanline pass on a 3x supersampled sheet; the
final image is a box-filtered average of that sheet, which is where the antialiasing comes from.
The PNG is assembled by hand with `zlib.deflateSync` and CRC32 on every chunk. The palette is cold
slate with an ember accent; the six cards sit in a 3-column by 2-row grid under a masthead whose
date is the largest type on the page. Every tile carries a line-drawn icon, a headline, one bold
fact and a wrapped detail line; a build-time audit checks all 27 text runs against the tile width
and fails the run rather than clip a line.

Fonts are resolved relative to `main.ts`, not the working directory, so two runs from different
directories produce byte-identical files.

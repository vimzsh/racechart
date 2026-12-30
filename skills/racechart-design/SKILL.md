---
name: racechart-design
description: >-
  Design and render a ranked bar chart, comparison table, animated HTML race
  or short MP4 from CSV data with the neutral racechart renderer. Use whenever
  the user asks for a chart, leaderboard, comparison or bar-chart race, or
  wants a different look for one.
---

# racechart-design - ask first, then render and verify

For a recurring style, first use [racechart-personalize](../racechart-personalize/SKILL.md).
If `.racechart/` in the user's project contains an approved profile, reuse its
settings and skip questions already answered. Ask only for missing chart facts.

One JSON config is one design. The renderer draws bars/tables from theme
tokens only: there are no logos, images, characters or effects to configure,
and the CSV never carries colors.

## 1. Ask the user (before writing any config)

Ask these, briefly, and wait for answers. Offer sensible defaults beside each
so the user can accept the whole set with one reply:

1. **Data**: which file or values? One row per `date,name,value`. Same unit
   throughout? Nonnegative? Any series to exclude?
2. **Message**: what should the viewer notice? (Leads the title.)
3. **Output**: still PNG, two-moment table, scrubbable HTML, MP4 - or several?
4. **Size**: `16:9`, `9:16` (vertical), `1:1`, `4:5`, or custom width/height?
5. **Theme**: `neutral` (light default) or `midnight` (dark), `signal` (audio meter), or a custom
   theme file - background mood, bar radius (square vs pill), ranks on/off,
   gridlines on/off, palette families?
6. **Text**: title, eyebrow (unit/context line), source credit line.
7. **Race settings** (video/HTML): duration, `top` (how many rows), a
   `highlight` series, value format (`number`/`compact`/`currency`/`percent`),
   annotations, intro/outro cards, end hold?
8. **Exact moment** (still): `--at <date>` to freeze, or the final state?

If the user answers only some, fill the rest with the defaults above and say
so in one line. Never invent data, credits or a title that asserts a claim
the numbers do not support.

## 2. Write the config

Start from the closest file in `examples/` (`image.json`, `table.json`,
`video.json`) and change only what the answers require. One config per output
that differs.

Rules that keep the picture honest:

- Colors come from the theme (or config `palette`/`colors`). Never add a
  `color` column to the CSV - the loader ignores it.
- Keep the source credit in `source`; keep upstream data credit intact when
  reusing derived datasets, and check redistribution terms before publishing
  data you did not collect.
- `highlight` names one series to stand out; every other bar goes neutral.
- Config keys the renderer does not have (logos, backgrounds, effects) are
  rejected - remove them rather than leaving dead keys.
- A custom theme is a JSON file in `./themes/<name>.json` (or copy one from
  `themes/`): `colors{bg,fg,muted,faint,dim}`, `palette`, `accent`, fonts,
  `barRadius`, `meter` (segmented bars), `showRanks`, `showGridlines`, weights. Unknown keys fail at
  load with the valid list.

```json
{
  "top": 6, "valueFormat": "number", "width": 1920, "height": 1080,
  "title": "A lead of just 20 rides", "theme": "neutral",
  "eyebrow": "Bike routes / Annual trips",
  "source": "Racechart / Fictional bike network"
}
```

## 3. Render a small proof first

Never render the full-size video first. Prove at small size, e.g. a copy of
the config with `"width": 640, "height": 360, "duration": 3, "fps": 15`:

```sh
npm ci --ignore-scripts   # once
npm run build
node dist/cli.js image <data.csv> --config <proof.json> --at <date> -o proof.png
node dist/cli.js table <data.csv> --config <proof.json> -o proof-table.png
node dist/cli.js build <data.csv> --config <proof.json> -o proof.html
node dist/cli.js video <data.csv> --config <proof.json> -o proof.mp4
```

## 4. Verify the proof (do not skip)

- Open/inspect the PNG: title, date, names, values and credit all present and
  readable; no clipped names, overlapping labels or empty bars.
- Check the numbers independently of the renderer: pick the frozen date and
  confirm leader and values against the CSV (e.g. `--at 2015` on
  `examples/bikes.csv`: Summit 5,230 over Harbor 5,210).
- For a table, confirm both columns are exact observations from the CSV, not
  interpolated frames, and that change = last − first.
- Theme check: render the same data and config with the other built-in theme
  and confirm only colors/background/radius change - same values, same order.
- HTML: confirm it is one self-contained file (no external scripts) and the
  scrubber appears. MP4: confirm duration/resolution with `ffprobe`.
- Run `npm test` after any code or theme change.

## 5. Render the real outputs and report

Render at the agreed size with the real config, then report: exact commands,
output paths, size/duration, the frozen date or table dates used, and any
limits (silent MP4, interpolation between observations, data redistribution
status). If a proof check fails, fix the config (usually title length, `top`,
or value width) and re-prove before rendering full size.

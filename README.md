<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="banner-dark.svg">
    <img src="banner-light.svg" alt="Racechart" width="100%">
  </picture>
</h1>

Turn a CSV into a bar chart race, freeze the moment two rows swap places, or compare the first and last year in a table. Run everything locally. No account or API key required.

![Six fictional bike routes change places from 2014 to 2024. Beacon starts last and finishes first.](docs/race.gif)

## Try it

Start with **Node.js 22+ and npm**. The HTML player needs nothing else to build. For PNG output install Chrome or Chromium; for MP4 also install FFmpeg with `libx264`. Set `RACECHART_CHROME` to your browser executable if discovery fails.

```sh
git clone https://github.com/vimzsh/racechart.git
cd racechart
npm ci --ignore-scripts
npm test
node dist/cli.js build examples/bikes.csv --config examples/video.json -o bikes.html
```

Open `bikes.html` in a browser to pause, scrub and replay. The file embeds the chart data and fonts, so check what it contains before sharing. Only render trusted local data, themes and configs. Run as a normal user: Chromium's sandbox is disabled when running as root. Existing output files are replaced.

With all prerequisites installed, `npm run examples` generates all four outputs in `renders/`. Or pick one recipe below.

### 1. Animate a decade

```sh
node dist/cli.js video examples/bikes.csv --config examples/video.json -o bikes.mp4
```

The silent MP4 interpolates between annual counts. Set `duration`, `fps`, `top` and `hold` in [video.json](examples/video.json) to change the pace, number of rows and final pause.

### 2. Freeze the close finish

![Summit beats Harbor by 20 rides in 2015.](docs/photo-finish.png)

```sh
node dist/cli.js image examples/bikes.csv --config examples/image.json --at 2015 -o finish.png
```

Try `--at 2014` to see Harbor in front.

### 3. Compare two years

![The 2014 and 2024 trip counts and the change for each bike route.](docs/decade.png)

```sh
node dist/cli.js table examples/decade.csv --config examples/table.json -o decade.png
```

Use a CSV with two dates. Change is the last count minus the first, not a percentage.

## Use your own data and design

Use one row per date and series, with stable names and nonnegative numbers in the same unit:

```csv
date,name,value
2014,Harbor,4800
2014,Summit,4300
2015,Harbor,5210
2015,Summit,5230
```

Change `title`, `eyebrow` and `source` in a copy of the example config. Set `theme` to `neutral`, `midnight` or `signal`, or copy `themes/neutral.json` to `themes/studio.json`, change its `name` to `studio`, edit the palette and set `"theme": "studio"` in your config. Keep colors out of the CSV: the renderer ignores a `color` column.

The optional [design skill](skills/racechart-design/SKILL.md) guides an assistant through choosing a visual style, rendering a small proof and checking it against your data before the full render.

### Make it your own

Point your agent at [racechart-personalize](skills/racechart-personalize/SKILL.md) with a brief like “I write a cycling newsletter. Can you show me a print version and something like the meters on a mixing desk?” Pick a proof and let the agent save the settings in your project. Another agent with the same skill can reuse those files. No service or account is involved.

![Signal: bike routes as audio levels with a yellow leader](docs/signal.png)

Try the meter style without an agent:

```sh
node dist/cli.js image examples/bikes.csv --config examples/signal.json --at 2015 -o signal.png
node dist/cli.js video examples/bikes.csv --config examples/signal.json -o signal.mp4
```

In a theme, `meter: true` segments the track and marks the value with a white line (the theme foreground). `leaderAccent: true` gives the current leader the accent color. Neither changes the data or timing.

## Under the hood

[Timeline](src/core/timeline.ts) computes the transitions. The [canvas renderer](assets/runtime.js) draws the same frames for the [standalone player](assets/player.js) and [video capture](src/output/capture.ts). Capture streams frames from a local browser to FFmpeg over loopback. Rendering works offline after installation.

## License

[MIT](LICENSE) for code and [fictional example data](examples/DATA.md). Geist and Poppins are distributed under their respective [Geist](themes/fonts/Geist-OFL.txt) and [Poppins](themes/fonts/Poppins-OFL.txt) SIL Open Font Licenses.

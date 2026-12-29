#!/usr/bin/env node
import { isRaceError, term } from './core/errors.js';
import { parseArgs } from 'node:util';
import { resolve, dirname } from 'node:path';
import { mkdtempSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfigFile, validateConfig } from './core/config.js';
import { buildRace } from './core/build.js';
import { cmdImage } from './commands/image.js';
import { cmdBuild } from './commands/build.js';
import { findChrome } from './output/snapshot.js';
import { captureVideo, hasEncoder } from './output/capture.js';

const usage = 'racechart <image|table|video|build> input.csv [--config style.json] [--at YEAR] [-o output]';
async function main() {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: {
    out: {type:'string',short:'o'}, config:{type:'string'}, at:{type:'string'}, help:{type:'boolean',short:'h'}
  }});
  if (values.help) { console.log(usage); return 0; }
  const [cmd, input] = positionals;
  if (!cmd || !input || positionals.length !== 2 || !['image','table','video','build'].includes(cmd)) throw Error(usage);
  const still = cmd === 'image' || cmd === 'table';
  if (!still && values.at != null) throw Error('--at is for images and tables');
  const cfg = values.config ? loadConfigFile(values.config).config : {};
  validateConfig(cfg);
  const out = resolve(values.out ?? `${cmd}.${still?'png':cmd==='video'?'mp4':'html'}`);
  if ([input, values.config].some(p => p && resolve(p) === out)) throw Error('Output must differ from input');
  const dir = mkdtempSync(join(dirname(out), '.racechart-'));
  const file = join(dir, still?'frame.png':cmd==='video'?'race.mp4':'race.html');
  try {
    const config = {...cfg};
    const flags = {out:file, at:values.at, quiet:true};
    let code = 0;
    if (still) code = await cmdImage(input, config, flags, cmd==='table'?'table':undefined);
    else if (cmd==='build') code = await cmdBuild(input, config, flags);
    else {
      const chrome = findChrome();
      if (!chrome || !hasEncoder()) throw Error('Install Chromium and FFmpeg with libx264');
      const {data} = await buildRace(input, config);
      for (const warning of data.warnings) console.error(warning);
      await captureVideo(data, {chrome, out:file, hold:cfg.hold ?? 1, intro:cfg.intro, outro:cfg.outro});
    }
    if (!code) { renameSync(file,out); console.error(`Wrote ${out}`); }
    return code;
  } finally { rmSync(dir,{recursive:true,force:true}); }
}
main().then(code => {process.exitCode=code;}).catch(err => {
  console.error(term(err.message));
  if (isRaceError(err) && err.hint) console.error(term(err.hint));
  process.exitCode = 1;
});

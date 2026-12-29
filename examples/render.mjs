import { mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
mkdirSync('renders', {recursive:true});
for (const [mode, csv, style, output, ...extras] of [
  ['image','bikes','image','photo-finish.png','--at','2015'],
  ['table','decade','table','decade.png'],
  ['build','bikes','video','bikes.html'],
  ['video','bikes','video','bikes.mp4']
]) execFileSync(process.execPath, ['dist/cli.js', mode, `examples/${csv}.csv`, '--config', `examples/${style}.json`, '-o', `renders/${output}`, ...extras], {stdio:'inherit'});

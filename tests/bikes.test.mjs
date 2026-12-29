import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {buildRace} from '../dist/core/build.js';
import {renderStandaloneHTML} from '../dist/output/html.js';
import {filmFrames} from '../dist/output/composition.js';
import {validateConfig} from '../dist/core/config.js';
import {loadTheme, builtinThemeNames} from '../dist/core/themes.js';
const style = JSON.parse(readFileSync('examples/video.json','utf8'));
const {data} = await buildRace('examples/bikes.csv',{...style});
test('observed leaders and endpoint values survive interpolation',()=>{
  const leader = f => data.series[f.values.indexOf(Math.max(...f.values))].name;
  assert.deepEqual([...new Set(data.frames.map(leader))],['Harbor','Summit','Willow','Beacon']);
  const annual = new Map();
  for (const row of readFileSync('examples/bikes.csv','utf8').trim().split('\n').slice(1)) {
    const [year,name,v] = row.split(',');
    if (!annual.has(year) || +v > annual.get(year).value) annual.set(year,{name,value:+v});
  }
  assert.deepEqual([...new Set([...annual.values()].map(r=>r.name))],['Harbor','Summit','Willow','Beacon']);
  assert.equal(Math.max(...data.frames[0].values),4800);
  assert.equal(Math.max(...data.frames.at(-1).values),16400);
  assert.equal(filmFrames(data,style),436);
});
test('player is self-contained and has no vendor timeline dependency',()=>{
  const html = renderStandaloneHTML(data);
  assert.doesNotMatch(html,/<script[^>]+src=/i);
  assert.match(html,/race-scrub/);
  const runtime = readFileSync('assets/runtime.js','utf8');
  assert.doesNotMatch(runtime,/gsap|__timelines|drawBody|castBodies|brandLogo/i);
  // `paint` lists only the series swapping places: drawing it alone would
  // drop every non-swapping bar from those frames
  assert.match(runtime,/shown\.slice\(\)/);
  assert.doesNotMatch(runtime,/frame\.paint\.length \? frame\.paint\.slice/);
});
test('table inputs are the two exact observations, not projected frames',()=>{
  const lines = name => readFileSync('examples/'+name+'.csv','utf8').trim().split('\n');
  assert.deepEqual(lines('decade'), lines('bikes').filter(s=>/^(date|2014|2024),/.test(s)));
});
test('example CSVs carry no color column',()=>{
  for (const name of ['bikes','decade']) {
    assert.equal(readFileSync(`examples/${name}.csv`,'utf8').split('\n')[0], 'date,name,value');
  }
});
test('theme switching changes colors and background on identical data, frames unchanged', async ()=>{
  const light = (await buildRace('examples/bikes.csv',{...style, theme:'neutral'})).data;
  const dark = (await buildRace('examples/bikes.csv',{...style, theme:'midnight'})).data;
  assert.equal(light.themeName,'neutral');
  assert.equal(dark.themeName,'midnight');
  assert.notEqual(light.theme.colors.bg, dark.theme.colors.bg);
  assert.deepEqual(dark.frames, light.frames);
  assert.deepEqual(dark.series.map(s=>s.name), light.series.map(s=>s.name));
  const same = light.series.filter((s,i)=>s.color===dark.series[i].color);
  assert.ok(same.length <= 1, `expected palettes to differ, same colors: ${same.map(s=>s.name)}`);
});
test('a color field in the data does not override the theme palette', async ()=>{
  const rows = [
    {date:'2020', name:'Alpha', value:10, color:'#123456'},
    {date:'2020', name:'Beta', value:20, color:'#123456'},
    {date:'2021', name:'Alpha', value:15, color:'#123456'},
    {date:'2021', name:'Beta', value:25, color:'#123456'},
  ];
  const withColor = (await buildRace('examples/bikes.csv',{theme:'neutral', duration:2, fps:10}, {rows})).data;
  const without = (await buildRace('examples/bikes.csv',{theme:'neutral', duration:2, fps:10}, {rows: rows.map(({color, ...r})=>r)})).data;
  assert.deepEqual(withColor.series.map(s=>s.color), without.series.map(s=>s.color));
  assert.ok(!withColor.series.some(s=>s.color==='#123456'));
});
test('only the neutral built-in themes ship',()=>{
  assert.deepEqual(builtinThemeNames(), ['neutral','midnight']);
  assert.equal(loadTheme('neutral').name,'neutral');
  assert.equal(loadTheme('midnight').name,'midnight');
  for (const gone of ['day','night','solid','vercel-dark']) assert.throws(()=>loadTheme(gone), /unknown theme/);
});
test('removed branding and effect config keys are rejected, not silently ignored',()=>{
  for (const bad of [{brandLogo:'x.png'},{brandLogoDark:'x.png'},{brand:'acme'},{brands:{A:'acme'}},{brandLogos:false},{strictLogos:true},{logos:{A:{src:'a.png'}}},{logosAuto:true},{background:{src:'bg.png'}},{confetti:false},{gifWidth:800}]) {
    assert.throws(()=>validateConfig(bad), /unknown key/, JSON.stringify(bad));
  }
});
test('a theme file asking for cast, depth or panel is rejected at load',()=>{
  const dir = mkdtempSync(join(tmpdir(), 'rc-theme-'));
  const prev = process.cwd();
  try {
    mkdirSync(join(dir,'themes'));
    writeFileSync(join(dir,'themes','probe.json'), JSON.stringify({name:'probe', cast:true}));
    process.chdir(dir);
    assert.throws(()=>loadTheme('probe'), /unknown key 'cast'/);
    writeFileSync(join(dir,'themes','probe.json'), JSON.stringify({name:'probe', depth:12}));
    assert.throws(()=>loadTheme('probe'), /unknown key 'depth'/);
  } finally {
    process.chdir(prev);
    rmSync(dir,{recursive:true,force:true});
  }
});

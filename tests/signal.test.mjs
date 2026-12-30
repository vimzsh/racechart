import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {buildRace} from '../dist/core/build.js';

test('signal changes the display without changing ranks, scale or values', async () => {
  const config = JSON.parse(readFileSync('examples/signal.json', 'utf8'));
  const race = theme => buildRace('examples/bikes.csv', {...config, theme});
  const {data: base} = await race('neutral');
  const {data} = await race(config.theme);
  assert.equal(data.theme.meter, true);
  assert.equal(base.theme.meter, undefined);
  assert.deepEqual(data.frames, base.frames);
});

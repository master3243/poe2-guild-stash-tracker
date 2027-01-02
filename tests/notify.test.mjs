import assert from 'node:assert/strict';
import test from 'node:test';
import { parseLog } from '../site/model.mjs';
import { amountText, nextUpdate } from '../src-exporter/notify.mjs';

const market = { rates: { exalted: 100 }, items: { 'Exalted Orb': [0.01, 'Currency', 0], 'Divine Orb': [1, 'Currency', 0] }, bases: {},
  uniques: [['Dawn', 'Iron Ring', 2], ['Dusk', 'Old Boots', 0.0001]].map(([n, b, p]) => ({ n, b, c: 'x', p, q: 20, t: 0, i: 'x', l: 1, w: 1, h: 1, a: [], m: [], f: '' })) };
const start = Date.UTC(2026, 0, 1);
const read = (...rows) => parseLog('Date,Id,League,Account,Action,Stash,Item,X,Y\n' + rows.map(([minute, who, action, item, x = 0], index) =>
  `${new Date(start + minute * 60_000).toISOString()},${index + 1},L,${who},${action},T,"${item}",${x},0`).join('\n') + '\n');
const at = minute => start + minute * 60_000;

test('the first run only remembers where the log ends', () => {
  const log = read([0, 'a', 'added', 'Divine Orb']);
  assert.deepEqual(nextUpdate(log, undefined, market, at(500)), { id: '1' });
  assert.deepEqual(nextUpdate(log, 'gone', market, at(500)), { id: '1' });
  assert.equal(nextUpdate([], undefined, market), null);
});

test('an update waits for an hour and for something new', () => {
  const log = read([0, 'a#1234', 'added', '10× Divine Orb'], [5, 'a#1234', 'modified', '13× Divine Orb'], [6, 'b_c#9', 'modified', '11× Divine Orb'], [7, 'b_c#9', 'added', '50× Exalted Orb', 1]);
  assert.equal(nextUpdate(log, '1', market, at(60)), null);
  assert.equal(nextUpdate(log, '4', market, at(500)), null);
  assert.deepEqual(nextUpdate(log, '1', market, at(61)), { id: '4', text: `Contributions since <t:${start / 1000}:f>\na **+3 div**\nb\\_c **−1.5 div**` });
});

test('uniques are counted when their number changed', () => {
  const log = read([0, 'z', 'added', 'Dawn Iron Ring'], [1, 'a', 'added', 'Dawn Iron Ring', 1], [1, 'a', 'added', 'Dusk Old Boots', 2],
    [2, 'b', 'removed', 'Dawn Iron Ring'], [3, 'c', 'added', 'Dusk Old Boots', 3],
    [4, 'd', 'removed', 'Dusk Old Boots', 2], [5, 'd', 'added', 'Dusk Old Boots', 4], [6, 'd', 'added', 'Divine Orb', 5]);
  assert.deepEqual(nextUpdate(log, '1', market, at(90)).text.split('\n').slice(1),
    ['a **+2 div, +2 uniques**', 'd **+1 div**', 'c **+1 unique**', 'b **−2 div, −1 unique**']);
});

test('moving things around is not an update', () => {
  const log = read([0, 'a', 'added', 'Divine Orb'], [1, 'b', 'removed', 'Divine Orb'], [2, 'b', 'added', 'Divine Orb', 3]);
  assert.equal(nextUpdate(log, '1', market, at(90)), null);
});

test('an update needs prices and fits in one message', () => {
  const rows = [[0, 'a', 'added', 'Divine Orb']];
  for (let index = 1; index <= 250; index++) rows.push([1, `member-with-a-long-name-${index}`, 'added', 'Divine Orb', index]);
  const log = read(...rows);
  assert.throws(() => nextUpdate(log, '1', null, at(90)), /prices/);
  const { text } = nextUpdate(log, '1', market, at(90));
  assert.ok(text.length <= 2000);
  const more = Number(/\nand (\d+) more$/.exec(text)[1]);
  assert.equal(text.split('\n').length - 2 + more, 250);
});

test('amounts use the units of the site', () => {
  assert.deepEqual([2.34, -12.6, 0.5, -0.004, 0.0001, 0].map(value => amountText(value, 100)), ['+2.3 div', '−13 div', '+50 ex', '−0.4 ex', null, null]);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { parseLog } from '../site/model.mjs';
import { amountText, nextUpdate, table } from '../src-exporter/notify.mjs';

const market = { rates: { exalted: 100 }, items: { 'Exalted Orb': [0.01, 'Currency', 0], 'Divine Orb': [1, 'Currency', 0] }, bases: {},
  uniques: [['Dawn', 'Iron Ring', 2], ['Dusk', 'Old Boots', 0.0001]].map(([n, b, p]) => ({ n, b, c: 'x', p, q: 20, t: 0, i: 'x', l: 1, w: 1, h: 1, a: [], m: [], f: '' })) };
const start = Date.UTC(2026, 0, 1);
const read = (...rows) => parseLog('Date,Id,League,Account,Action,Stash,Item,X,Y\n' + rows.map(([minute, who, action, item, x = 0], index) =>
  `${new Date(start + minute * 60_000).toISOString()},${index + 1},L,${who},${action},T,"${item}",${x},0`).join('\n') + '\n');
const shown = ({ card }) => card.description.split('```')[1].trim().split('\n');
const at = minute => start + minute * 60_000;

test('the first run only remembers where the log ends', () => {
  const log = read([0, 'a', 'added', 'Divine Orb']);
  assert.deepEqual(nextUpdate(log, undefined, market, at(500)), { id: '1' });
  assert.deepEqual(nextUpdate(log, 'gone', market, at(500)), { id: '1' });
  assert.equal(nextUpdate([], undefined, market), null);
});

test('an update waits for the chosen time, an hour by default, and for something new', () => {
  const log = read([0, 'a#1234', 'added', '10× Divine Orb'], [5, 'a#1234', 'modified', '13× Divine Orb'], [6, 'b_c#9', 'modified', '11× Divine Orb'], [7, 'b_c#9', 'added', '50× Exalted Orb', 1]);
  assert.equal(nextUpdate(log, '1', market, at(60)), null);
  assert.equal(nextUpdate(log, '4', market, at(500)), null);
  assert.equal(nextUpdate(log, '1', market, at(61), 90), null);
  assert.equal(nextUpdate(log, '1', market, at(16), 15).id, '4');
  const { id, card } = nextUpdate(log, '1', market, at(61));
  assert.equal(id, '4');
  assert.equal(card.description, `Since <t:${start / 1000}:f>\n\`\`\`\nPlayer     Value\n────────────────\na         +3 div\nb_c     −1.5 div\n\`\`\``);
  assert.equal(card.footer, undefined);
});

test('uniques are counted when their number changed', () => {
  const log = read([0, 'z', 'added', 'Dawn Iron Ring'], [1, 'a', 'added', 'Dawn Iron Ring', 1], [1, 'a', 'added', 'Dusk Old Boots', 2],
    [2, 'b', 'removed', 'Dawn Iron Ring'], [3, 'c', 'added', 'Dusk Old Boots', 3],
    [4, 'd', 'removed', 'Dusk Old Boots', 2], [5, 'd', 'added', 'Dusk Old Boots', 4], [6, 'd', 'added', 'Divine Orb', 5]);
  assert.deepEqual(shown(nextUpdate(log, '1', market, at(90))), [
    'Player   Value  Uniques', '───────────────────────', 'a       +2 div       +2', 'b       −2 div       −1', 'c                    +1', 'd       +1 div']);
});

test('moving things around is not an update', () => {
  const log = read([0, 'a', 'added', 'Divine Orb'], [1, 'b', 'removed', 'Divine Orb'], [2, 'b', 'added', 'Divine Orb', 3]);
  assert.equal(nextUpdate(log, '1', market, at(90)), null);
});

test('an update needs prices and fits in one card', () => {
  const rows = [[0, 'a', 'added', 'Divine Orb']];
  for (let index = 1; index <= 250; index++) rows.push([1, `member-with-a-long-name-${index}`, 'added', 'Divine Orb', index]);
  const log = read(...rows);
  assert.throws(() => nextUpdate(log, '1', null, at(90)), /prices/);
  const { card } = nextUpdate(log, '1', market, at(90));
  assert.equal(shown({ card }).length, 27);
  assert.equal(shown({ card })[2], 'member-with-a…  +1 div');
  assert.equal(card.footer.text, 'and 225 more');
  assert.ok(card.description.length <= 4096);
});

test('items without a price are mentioned', () => {
  const log = read([0, 'z', 'added', 'Doom Ring'], [1, 'a', 'added', 'Divine Orb', 1], [1, 'a', 'added', 'Gloom Ring', 2], [2, 'a', 'added', '3× Odd Shard', 3],
    [3, 'a', 'removed', 'Doom Ring'], [4, 'b', 'removed', 'Gloom Ring', 2], [5, 'c', 'removed', '3× Odd Shard', 3], [6, 'c', 'added', '3× Odd Shard', 4]);
  assert.deepEqual(shown(nextUpdate(log, '1', market, at(90))), [
    'Player   Value     NA', '─────────────────────', 'a       +1 div  +4/−1', 'b                  −1']);
});

test('amounts are in divines from a tenth up', () => {
  assert.deepEqual([2.344, -12.6, 0.5, 0.1, -0.0999, 0.05, -0.004, 0.0001, 0].map(value => amountText(value, 342)),
    ['+2.34 div', '−12.6 div', '+0.5 div', '+0.1 div', '−34 ex', '+17 ex', '−1.4 ex', null, null]);
});

test('wide letters keep the columns straight', () => {
  assert.equal(table(['Player', 'Value'], [['한국', '+1'], ['abc', '+20']]), 'Player  Value\n─────────────\n한국       +1\nabc       +20');
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { parseLog } from '../site/model.mjs';
import { amountText, nextUpdate } from '../src-exporter/notify.mjs';

const market = { rates: { exalted: 100 }, items: { 'Exalted Orb': [0.01, 'Currency', 0], 'Divine Orb': [1, 'Currency', 0] }, bases: {},
  uniques: [['Dawn', 'Iron Ring', 2], ['Dusk', 'Old Boots', 0.0001]].map(([n, b, p]) => ({ n, b, c: 'x', p, q: 20, t: 0, i: 'x', l: 1, w: 1, h: 1, a: [], m: [], f: '' })) };
const start = Date.UTC(2026, 0, 1);
const read = (...rows) => parseLog('Date,Id,League,Account,Action,Stash,Item,X,Y\n' + rows.map(([minute, who, action, item, x = 0], index) =>
  `${new Date(start + minute * 60_000).toISOString()},${index + 1},L,${who},${action},T,"${item}",${x},0`).join('\n') + '\n');
const shown = ({ text }) => text.split('\n').slice(1, -1);
const at = minute => start + minute * 60_000;

test('the first run only remembers where the log ends', () => {
  const log = read([0, 'a', 'added', 'Divine Orb']);
  assert.deepEqual(nextUpdate(log, undefined, market, { now: at(500) }), { id: '1' });
  assert.deepEqual(nextUpdate(log, 'gone', market, { now: at(500) }), { id: '1' });
  assert.equal(nextUpdate([], undefined, market), null);
});

test('an update waits for the chosen time, an hour by default, and for something new', () => {
  const log = read([0, 'a#1234', 'added', '10× Divine Orb'], [5, 'a#1234', 'modified', '13× Divine Orb'], [6, 'b_c#9', 'modified', '11× Divine Orb'], [7, 'b_c#9', 'added', '50× Exalted Orb', 1]);
  assert.equal(nextUpdate(log, '1', market, { now: at(60) }), null);
  assert.equal(nextUpdate(log, '4', market, { now: at(500) }), null);
  assert.equal(nextUpdate(log, '1', market, { now: at(61), minutes: 90 }), null);
  assert.equal(nextUpdate(log, '1', market, { now: at(16), minutes: 15 }).id, '4');
  const { id, text } = nextUpdate(log, '1', market, { now: at(61), link: 'https://x.test/#view=activity' });
  assert.equal(id, '4');
  assert.equal(text, `**Guild update:**\n**a:** \`+3div\`\n**b\\_c:** \`−1.5div\`\n[Website](<https://x.test/#view=activity>)`);
});

test('uniques are counted when their number changed', () => {
  const log = read([0, 'z', 'added', 'Dawn Iron Ring'], [1, 'a', 'added', 'Dawn Iron Ring', 1], [1, 'a', 'added', 'Dusk Old Boots', 2],
    [2, 'b', 'removed', 'Dawn Iron Ring'], [3, 'c', 'added', 'Dusk Old Boots', 3],
    [4, 'd', 'removed', 'Dusk Old Boots', 2], [5, 'd', 'added', 'Dusk Old Boots', 4], [6, 'd', 'added', 'Divine Orb', 5]);
  assert.deepEqual(shown(nextUpdate(log, '1', market, { now: at(90) })),
    ['**a:** `+2div` `+2 uniques`', '**b:** `−2div` `−1 unique`', '**c:** `+1 unique`', '**d:** `+1div`']);
});

test('moving things around is not an update', () => {
  const log = read([0, 'a', 'added', 'Divine Orb'], [1, 'b', 'removed', 'Divine Orb'], [2, 'b', 'added', 'Divine Orb', 3]);
  assert.equal(nextUpdate(log, '1', market, { now: at(90) }), null);
});

test('an update needs prices and fits in one message', () => {
  const rows = [[0, 'a', 'added', 'Divine Orb']];
  for (let index = 1; index <= 250; index++) rows.push([1, `member-with-a-long-name-${index}`, 'added', 'Divine Orb', index]);
  const log = read(...rows);
  assert.throws(() => nextUpdate(log, '1', null, { now: at(90) }), /prices/);
  const { text } = nextUpdate(log, '1', market, { now: at(90) });
  assert.ok(text.length <= 2000);
  const more = Number(/\n-# and (\d+) more\n\[Website\]/.exec(text)[1]);
  assert.equal(shown({ text }).length - 1 + more, 250);
});

test('items without a price are mentioned', () => {
  const log = read([0, 'z', 'added', 'Doom Ring'], [1, 'a', 'added', 'Divine Orb', 1], [1, 'a', 'added', 'Gloom Ring', 2], [2, 'a', 'added', '3× Odd Shard', 3],
    [3, 'a', 'removed', 'Doom Ring'], [4, 'b', 'removed', 'Gloom Ring', 2], [5, 'c', 'removed', '3× Odd Shard', 3], [6, 'c', 'added', '3× Odd Shard', 4]);
  assert.deepEqual(shown(nextUpdate(log, '1', market, { now: at(90) })), ['**a:** `+1div` `+4/−1 NA`', '**b:** `−1 NA`']);
});

test('a change of unknown size is listed', () => {
  const log = read([0, 'z', 'added', 'Divine Orb'], [1, 'a', 'modified', '50× Exalted Orb', 1], [2, 'b', 'added', 'Gloom Ring', 2], [3, 'b', 'modified', '9× Odd Shard', 3], [4, 'c', 'modified', '55× Exalted Orb', 1]);
  assert.deepEqual(shown(nextUpdate(log, '1', market, { now: at(90) })), ['**a:** `? NA`', '**b:** `+1/? NA`', '**c:** `+5ex`']);
});

test('amounts are in divines from a tenth up', () => {
  assert.deepEqual([2.344, -12.6, 0.5, 0.1, -0.0999, 0.05, -0.004, 0.0001, 0].map(value => amountText(value, 342)),
    ['+2.34div', '−12.6div', '+0.5div', '+0.1div', '−34ex', '+17ex', '−1.4ex', null, null]);
});

test('the thieves feed only has what was taken and not put back', () => {
  const thieves = (...rows) => nextUpdate(read([0, 'z', 'added', '20× Divine Orb'], ...rows), '1', market, { now: at(90), thieves: true });
  assert.equal(thieves([1, 'a', 'added', 'Divine Orb', 1]), null);
  assert.equal(thieves([1, 'a', 'removed', '20× Divine Orb'], [2, 'a', 'added', '20× Divine Orb', 4]), null);
  assert.equal(thieves([1, 'a', 'modified', '9× Odd Shard', 3]), null);
  const update = thieves(
    [1, 'a', 'modified', '15× Divine Orb'], [2, 'a', 'modified', '18× Divine Orb'], [2, 'a', 'added', '50× Exalted Orb', 1],
    // What was put in first doesn't hide what is taken later.
    [3, 'b', 'added', '5× Divine Orb', 2], [4, 'b', 'modified', '1× Divine Orb', 2],
    [5, 'c', 'added', 'Dusk Old Boots', 3], [6, 'd', 'removed', 'Dusk Old Boots', 3],
    [7, 'e', 'added', 'Doom Ring', 5], [8, 'f', 'removed', 'Doom Ring', 5]);
  assert.match(update.text, /^\*\*Thief update:\*\*\n/);
  assert.deepEqual(shown(update), ['**a:** `−2div`', '**b:** `−4div`', '**d:** `−1 unique`', '**f:** `−1 NA`']);
});

test('the thieves feed waits too, and mentions even the cheapest item', () => {
  const cheap = { ...market, items: { ...market.items, Scrap: [0.00001, 'Currency', 0] } };
  const log = read([0, 'z', 'added', '5× Scrap'], [1, 'a', 'modified', '4× Scrap']);
  assert.equal(nextUpdate(log, '1', cheap, { now: at(60), thieves: true }), null);
  assert.deepEqual(shown(nextUpdate(log, '1', cheap, { now: at(61), thieves: true })), ['**a:** `−<0.1ex`']);
  assert.deepEqual(nextUpdate(log, undefined, cheap, { now: at(61), thieves: true }), { id: '2' });
});

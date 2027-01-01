import assert from 'node:assert/strict';
import test from 'node:test';
import { bestGemLevel, collection, contributions, createCatalog, netByName, ownership, parseCopiedItem, parseLog, parseStack, replay, sessions, tabLayout } from '../site/model.mjs';

const head = '\uFEFFDate,Id,League,Account,Action,Stash,Item,X,Y\r\n';
let nextId = 10;
const row = (minute, who, action, tab, item, x = 0, y = 0) =>
  `${new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString()},${nextId++},L,${who},${action},${tab},"${item}",${x},${y}`;
const read = (...rows) => parseLog(head + rows.reverse().join('\r\n') + '\r\n');
const held = slots => Object.fromEntries(slots.map(slot => [`${slot.tab}:${slot.x},${slot.y}:${slot.name}`, slot.qty]));

const market = {
  league: 'L', leaguePath: 'l', rates: { exalted: 100, chaos: 10 },
  items: { 'Exalted Orb': [0.01, 'Currency', 1], 'Divine Orb': [1, 'Currency', 0, 5, 'currency/divine-orb'] },
  uniques: [
    { n: 'Dusk', b: 'Old Boots', c: 'Boots', p: 0.5, q: 9, t: 0, i: 'x', l: 16, w: 2, h: 2, a: [], m: ['+1'], f: '' },
    { n: 'Dusk', b: 'Fine Old Boots', c: 'Boots', p: 2, q: 9, t: 0, i: 'x', l: 40, w: 2, h: 2, a: [], m: ['+1'], f: '' },
    { n: 'Dawn', b: 'Iron Ring', c: 'Ring', p: 0.1, q: 9, t: 0, i: 'x', l: 1, w: 1, h: 1, a: [], m: [], f: '', u: 'unique-accessories/dawn-iron-ring' },
  ],
  bases: { 'Exalted Orb': ['StackableCurrency', 'a', 1, 1], 'Emerald Ring': ['Ring', 'r', 1, 1], Ring: ['Ring', 'r', 1, 1], 'Old Boots': ['Boots', 'b', 2, 2] },
};

test('price pages open the exact item', () => {
  const { item } = createCatalog(market);
  assert.equal(item('Divine Orb').page, 'https://poe.ninja/poe2/economy/l/currency/divine-orb');
  assert.equal(item('Dawn Iron Ring').page, 'https://poe.ninja/poe2/economy/l/unique-accessories/dawn-iron-ring');
  assert.equal(item('Emerald Ring').page, null);
  // Prices saved by an older build have no pages.
  assert.equal(createCatalog({ ...market, leaguePath: undefined }).item('Divine Orb').page, null);
});

test('stack sizes', () => {
  assert.deepEqual(parseStack('10× Exalted Orb'), { qty: 10, name: 'Exalted Orb' });
  assert.deepEqual(parseStack('1,234× Exalted Orb'), { qty: 1234, name: 'Exalted Orb' });
  assert.deepEqual(parseStack('Exalted Orb'), { qty: 1, name: 'Exalted Orb' });
});

test('replay keeps totals and works out each change', () => {
  const { events, slots } = replay(read(
    row(0, 'a', 'added', 'T', '10× Exalted Orb'), row(1, 'a', 'modified', 'T', '30× Exalted Orb'), row(2, 'b', 'modified', 'T', '25× Exalted Orb')));
  assert.deepEqual(events.map(event => event.delta), [10, 20, -5]);
  assert.deepEqual(held(slots), { 'T:0,0:Exalted Orb': 25 });
});

test('movements in the same second follow their ids', () => {
  const { slots } = replay(read(row(0, 'a', 'added', 'T', 'Divine Orb'), row(0, 'a', 'removed', 'T', 'Divine Orb'), row(0, 'a', 'added', 'T', 'Divine Orb', 3)));
  assert.deepEqual(held(slots), { 'T:3,0:Divine Orb': 1 });
});

test('a stack older than the log has an unknown change', () => {
  const { events, slots } = replay(read(row(0, 'a', 'modified', 'T', '50× Exalted Orb'), row(1, 'a', 'modified', 'T', '60× Exalted Orb')));
  assert.deepEqual(events.map(event => [event.delta, event.known]), [[0, false], [10, true]]);
  assert.equal(ownership(events, slots, createCatalog(market).value).series.at(-1).worth, 0.6);
});

test('worth is split by who put things in', () => {
  const { value } = createCatalog(market);
  const split = (...rows) => {
    const { events, slots } = replay(read(...rows));
    return ownership(events, slots, value).series.map(point => {
      assert.ok(Math.abs(point.worth - [...point.parts.values()].reduce((sum, worth) => sum + worth, 0)) < 1e-9);
      return Object.fromEntries([...point.parts].map(([who, worth]) => [who, Math.round(worth * 1000) / 1000]));
    });
  };
  const given = [row(0, 'a', 'added', 'T', '6× Divine Orb'), row(1, 'b', 'added', 'T', '2× Divine Orb', 1)];
  // c takes 4 of the 8 from a and b alike, and returning them much later undoes it.
  assert.deepEqual(split(...given, row(2, 'c', 'modified', 'T', '2× Divine Orb'), row(900, 'c', 'modified', 'T', '7× Divine Orb')),
    [{ a: 6 }, { a: 6, b: 2 }, { a: 3, b: 1 }, { a: 6, b: 2, c: 1 }]);
  // b takes their own share first.
  assert.deepEqual(split(...given, row(2, 'b', 'modified', 'T', '4× Divine Orb')).at(-1), { a: 6, b: 0 });
  // Stock from before the log belongs to nobody.
  assert.deepEqual(split(row(0, 'a', 'removed', 'T', '3× Divine Orb'), row(1, 'a', 'modified', 'T', '4× Divine Orb', 1), row(2, 'a', 'modified', 'T', '6× Divine Orb', 1)),
    [{ '': 4 }, { '': 4 }, { '': 6 }]);
  const { events, slots } = replay(read(...given));
  assert.deepEqual([...ownership(events, slots, value).pools.get('Divine Orb')], [['a', 6], ['b', 2]]);
});

test('unique tabs share slot numbers', () => {
  const { slots } = replay(read(row(0, 'a', 'added', 'U', 'Dusk Old Boots'), row(1, 'a', 'added', 'U', 'Dawn Iron Ring')));
  assert.equal(slots.length, 2);
});

test('moving an item keeps the first owner and nets to nothing', () => {
  const { events, slots } = replay(read(row(0, 'a', 'added', 'T', 'Divine Orb'), row(5, 'b', 'removed', 'T', 'Divine Orb'), row(6, 'b', 'added', 'T', 'Divine Orb', 4)));
  assert.equal(slots[0].by, 'a');
  assert.deepEqual([...netByName(events.filter(event => event.who === 'b'))], []);
  const [latest] = sessions(events);
  assert.equal(latest.who, 'b');
  assert.equal(latest.net.size, 0);
});

test('contributions split what came in from what went out', () => {
  const { events } = replay(read(
    row(0, 'a', 'added', 'T', '5× Divine Orb'),
    row(1, 'a', 'removed', 'T', '5× Divine Orb'), row(2, 'a', 'added', 'T', '5× Divine Orb', 2),
    row(60, 'a', 'modified', 'T', '3× Divine Orb', 2), row(61, 'b', 'added', 'T', '50× Exalted Orb', 3),
    row(120, 'b', 'modified', 'T', '1× Divine Orb', 2)));
  const { value } = createCatalog(market);
  const [a, b] = contributions(sessions(events), value);
  assert.deepEqual([a.who, a.in, a.out, a.visits], ['a', 3, 0, 2]);
  assert.deepEqual([b.who, b.in, b.out], ['b', 0.5, 2]);
  assert.deepEqual([...b.taken], [['Divine Orb', -2]]);
  const onlyExalted = contributions(sessions(events), value, name => name === 'Exalted Orb');
  assert.deepEqual(onlyExalted.map(row => [row.who, row.in, row.out]), [['b', 0.5, 0], ['a', 0, 0]]);
});

test('an item taken and returned on a later visit does not count as taken', () => {
  const { events } = replay(read(
    row(0, 'a', 'added', 'T', 'Dusk Old Boots'), row(76, 'a', 'removed', 'T', 'Dusk Old Boots'), row(153, 'a', 'added', 'T', 'Dusk Old Boots')));
  const visits = sessions(events);
  assert.equal(visits.length, 3);
  const [a] = contributions(visits, createCatalog(market).value);
  assert.deepEqual([a.in, a.out, [...a.added], a.taken.size], [0.5, 0, [['Dusk Old Boots', 1]], 0]);
});

test('a long break starts a new session', () => {
  const { events } = replay(read(row(0, 'a', 'added', 'T', 'Divine Orb'), row(50, 'a', 'added', 'T', 'Divine Orb', 1)));
  assert.equal(sessions(events).length, 2);
});

test('catalog reads rarities', () => {
  const catalog = createCatalog(market);
  const rarity = name => catalog.item(name).rarity;
  assert.equal(rarity('Dusk Old Boots'), 'unique');
  assert.equal(rarity('Tainted Emerald Ring of the Meteor'), 'magic');
  assert.equal(rarity('Doom Grip Emerald Ring'), 'rare');
  assert.equal(catalog.item('Doom Grip Emerald Ring').title, 'Doom Grip');
  assert.equal(rarity('Exalted Orb'), 'currency');
  assert.equal(rarity('Old Boots'), 'normal');
  assert.equal(catalog.value('Exalted Orb', 50), 0.5);
  assert.equal(createCatalog(null).value('Exalted Orb', 50), 0);
});

test('collection counts a unique once across its bases', () => {
  const catalog = createCatalog(market);
  const { slots } = replay(read(row(0, 'a', 'added', 'U', 'Dusk Fine Old Boots')));
  const entries = collection(catalog, slots);
  assert.equal(entries.length, 2);
  const dusk = entries.find(entry => entry.name === 'Dusk');
  assert.equal(dusk.held.length, 1);
  assert.equal(dusk.full, 'Dusk Fine Old Boots');
  assert.equal(dusk.price, 0.5);
});

test('copied items', () => {
  const copied = parseCopiedItem('Item Class: Boots\r\nRarity: Unique\r\nDusk\r\nOld Boots\r\n--------\r\nEvasion: 1');
  assert.equal(copied.name, 'Dusk Old Boots');
  assert.equal(parseCopiedItem('Rarity: Currency\nExalted Orb\n--------\nStack Size: 1,025/20').qty, 1025);
  assert.equal(parseCopiedItem('hello'), null);
});

test('tab layouts and gem levels', () => {
  const rarity = name => createCatalog(market).item(name).rarity;
  const at = (x, y, name) => ({ x, y, name });
  assert.equal(tabLayout([at(0, 0, 'Divine Orb'), at(46, 0, 'Exalted Orb')], rarity), 'slots');
  assert.equal(tabLayout([at(0, 11, 'Divine Orb')], rarity), 'grid12');
  assert.equal(tabLayout([at(13, 2, 'Divine Orb')], rarity), 'grid24');
  assert.equal(tabLayout([at(83, 1, 'Uncut Skill Gem (Level 3)')], rarity), 'gems');
  assert.equal(tabLayout([at(0, 0, 'Dusk Old Boots')], rarity), 'uniques');
  assert.equal(bestGemLevel(46), 12);
  assert.equal(bestGemLevel(1), 1);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { bestGemLevel, classWeapons, collection, contributions, createCatalog, gearGroup, marketMoves, netByName, ownership, parseCopiedItem, parseLog, parseStack, replay, sessions, suits, tabLayout } from '../site/model.mjs';
import { dollarPrices, reusable, weekInDivines } from '../src-market/build.mjs';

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
  assert.equal(slots[0].since, events[0].time);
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

test('returning something never earns credit, whatever the period', () => {
  const day = 24 * 60;
  const { value } = createCatalog(market);
  const run = (...rows) => {
    const { events, slots } = replay(read(...rows));
    const credit = from => contributions(sessions(events.filter(event => event.time >= Date.UTC(2026, 0, 1 + from))), value)
      .flatMap(item => [...item.added, ...item.taken].map(([, delta]) => [item.who, delta])).sort();
    const holders = [...ownership(events, slots, value).pools.values()].flatMap(pool => [...pool].filter(([, qty]) => qty)).sort();
    return { credit, holders, slots };
  };
  const dusk = 'Dusk Old Boots';
  // x puts it in, y borrows it for ten days.
  const loan = run(row(0, 'x', 'added', 'T', dusk), row(day, 'y', 'removed', 'T', dusk), row(11 * day, 'y', 'added', 'T', dusk, 4));
  assert.deepEqual([loan.credit(0), loan.credit(5), loan.holders], [[['x', 1]], [], [['x', 1]]]);
  assert.equal(loan.slots[0].since, Date.UTC(2026, 0, 1));
  // Someone who puts in and takes out again gets nothing in any period.
  const back = run(row(0, 'y', 'added', 'T', '5× Divine Orb'), row(8 * day, 'y', 'removed', 'T', '5× Divine Orb'));
  assert.deepEqual([back.credit(0), back.credit(5), back.holders], [[], [], []]);
  // x and y each put one in and z takes one: both keep their credit and share what is left.
  const both = run(row(0, 'x', 'added', 'T', dusk), row(1, 'y', 'added', 'T', dusk, 3), row(day, 'z', 'removed', 'T', dusk));
  assert.deepEqual([both.credit(0), both.holders], [[['x', 1], ['y', 1], ['z', -1]], [['x', 0.5], ['y', 0.5]]]);
  // Only the part that was not returned counts.
  const some = run(row(0, 'x', 'added', 'T', '10× Divine Orb'), row(day, 'z', 'modified', 'T', '4× Divine Orb'), row(9 * day, 'z', 'modified', 'T', '8× Divine Orb'));
  assert.deepEqual([some.credit(0), some.credit(5), some.holders], [[['x', 10], ['z', -2]], [], [['x', 8]]]);
  // Borrowing something from before the log and returning it is no gift either.
  const old = run(row(0, 'y', 'removed', 'T', dusk), row(3 * day, 'y', 'added', 'T', dusk));
  assert.deepEqual([old.credit(0), old.holders, old.slots[0].since], [[], [['', 1]], 0]);
});

test('shards that became an orb were put in, not taken', () => {
  const full = { ...market, items: { ...market.items, 'Chance Shard': [0.1, 'Currency', 0], 'Orb of Chance': [1, 'Currency', 0] } };
  const { value } = createCatalog(full);
  const run = (...rows) => {
    const { events, slots } = replay(read(...rows));
    const { series, pools } = ownership(events, slots, value);
    const stock = slots.reduce((sum, slot) => sum + value(slot.name, slot.qty), 0);
    assert.ok(Math.abs(series.at(-1).worth - stock) < 1e-9);
    return {
      credit: contributions(sessions(events), value).flatMap(item => [...item.added, ...item.taken].map(([name, delta]) => [item.who, name, delta])).sort(),
      holders: [...pools].flatMap(([name, pool]) => [...pool].filter(([, qty]) => qty > 1e-9).map(([who, qty]) => [who, name, Math.round(qty * 1000) / 1000])).sort(),
      net: sessions(events).map(session => [session.who, ...session.net].flat()), held: held(slots),
    };
  };
  const shards = (qty, minute, who, action) => row(minute, who, action, 'T', `${qty}× Chance Shard`, 1);
  const orb = (qty, minute, who, action) => row(minute, who, action, 'T', `${qty}× Orb of Chance`, 2);
  // 5 and 5 make an orb with nothing left over, and both members own half of it.
  const even = run(shards(5, 0, 'a', 'added'), shards(5, 60, 'b', 'removed'), orb(1, 60, 'b', 'added'));
  assert.deepEqual(even.credit, [['a', 'Chance Shard', 5], ['b', 'Chance Shard', 5]]);
  assert.deepEqual(even.holders, [['a', 'Orb of Chance', 0.5], ['b', 'Orb of Chance', 0.5]]);
  assert.deepEqual([even.net[0], even.held], [['b', 'Chance Shard', 5], { 'T:2,0:Orb of Chance': 1 }]);
  // 7 and 8 leave 5, with the orb logged first and added to a stack of 3.
  const over = run(orb(3, 0, 'a', 'added'), shards(7, 0, 'a', 'added'), orb(4, 60, 'b', 'modified'), shards(5, 60, 'b', 'modified'));
  assert.deepEqual(over.credit, [['a', 'Chance Shard', 7], ['a', 'Orb of Chance', 3], ['b', 'Chance Shard', 8]]);
  assert.deepEqual(over.held, { 'T:2,0:Orb of Chance': 4, 'T:1,0:Chance Shard': 5 });
  // The way the game logs it: the orb, the old shards, then what was left over.
  const game = run(shards(7, 0, 'a', 'added'), orb(1, 60, 'b', 'added'), shards(7, 60, 'b', 'removed'), shards(2, 60, 'b', 'added'));
  assert.deepEqual(game.credit, [['a', 'Chance Shard', 7], ['b', 'Chance Shard', 5]]);
  assert.deepEqual(game.held, { 'T:2,0:Orb of Chance': 1, 'T:1,0:Chance Shard': 2 });
  assert.deepEqual(game.holders, [['a', 'Orb of Chance', 0.7], ['b', 'Chance Shard', 2], ['b', 'Orb of Chance', 0.3]]);
  // Shards that really leave, or an orb that comes a while later, count as before.
  const taken = run(shards(5, 0, 'a', 'added'), shards(5, 60, 'b', 'removed'), orb(1, 61, 'b', 'added'));
  assert.deepEqual(taken.credit, [['a', 'Chance Shard', 5], ['b', 'Chance Shard', -5], ['b', 'Orb of Chance', 1]]);
  const other = run(shards(5, 0, 'a', 'added'), shards(5, 60, 'b', 'removed'), orb(1, 60, 'c', 'added'));
  assert.deepEqual(other.credit, [['a', 'Chance Shard', 5], ['b', 'Chance Shard', -5], ['c', 'Orb of Chance', 1]]);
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

test('a class hides the weapons of the others and nothing else', () => {
  assert.equal(Object.keys(classWeapons).length, 10);
  assert.deepEqual(['Bow', 'Quiver', 'Spear', 'Flail', 'Helmet', 'Tower Shield', 'Ring'].filter(kind => suits('Ranger', kind)), ['Bow', 'Quiver', 'Helmet', 'Tower Shield', 'Ring']);
  assert.ok(suits('', 'Spear'));
  assert.deepEqual(['Staff', 'Focus', 'Amulet'].map(gearGroup), ['Weapons', 'Armour', 'Everything else']);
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
  // Uniques missing from the price list look rare; sharing a slot tells them apart.
  const unlisted = name => (name === 'Dusk Old Boots' ? 'unique' : 'rare');
  assert.equal(tabLayout([at(3, 0, 'Dusk Old Boots'), at(3, 0, 'Unheard Of Ring')], unlisted), 'uniques');
  assert.equal(tabLayout([at(3, 0, 'Dusk Old Boots'), at(4, 1, 'Unheard Of Ring')], unlisted), 'grid12');
  assert.equal(bestGemLevel(46), 12);
  assert.equal(bestGemLevel(1), 1);
});

test('only recent prices made by the same code are reused', async () => {
  const { createHash } = await import('node:crypto');
  const { readFile } = await import('node:fs/promises');
  const builder = createHash('sha256').update(await readFile(new URL('../src-market/build.mjs', import.meta.url))).digest('hex').slice(0, 12);
  const now = Date.UTC(2026, 0, 1, 12);
  const made = minutes => ({ builder, at: new Date(now - minutes * 60_000).toISOString() });
  assert.deepEqual([1, 59, 60, 200].map(minutes => reusable(made(minutes), now)), [true, true, false, false]);
  assert.equal(reusable({ ...made(1), builder: 'other' }, now), false);
  assert.equal(reusable({ builder }, now), false);
  assert.equal(reusable(null, now), false);
});

test('the dollar price of a divine is read for the right league', () => {
  const listing = 'x:{title:"New League Hardcore > Divine Orb",q:1,display_price:"0.12",display_currency:"USD"},{title:"New League Standard > Divine Orb",q:0,display_price:"0.035",display_currency:"USD"}';
  const shop = '<div data-poe2-orb="divine_orb"><h2>Divine Orb</h2><div data-unit="0.064" data-pack="100"></div></div> New League';
  assert.deepEqual(dollarPrices([listing, shop], 'New League'), [0.035, 0.064]);
  assert.deepEqual(dollarPrices([listing, shop], 'Next League'), []);
  assert.deepEqual(dollarPrices([listing.replaceAll('USD', 'EUR'), undefined], 'New League'), []);
});

test('a week of prices is turned into divines', () => {
  const line = (id, maxVolumeCurrency, ...data) => ({ id, maxVolumeCurrency, sparkline: { data } });
  const money = new Map([line('chaos', 'divine', 0, 50, 100), line('divine', 'chaos', 0, -33, -50), line('exalted', 'chaos', 0, 0, -50)].map(item => [item.id, item]));
  assert.deepEqual(weekInDivines(line('a', 'divine', 1, null, 3), money), [1, null, 3]);
  // Half the chaos, but each chaos is worth twice as much.
  assert.deepEqual(weekInDivines(line('b', 'chaos', 0, null, -50), money), [0, null, 0]);
  assert.deepEqual(weekInDivines(line('c', 'exalted', 0, 0, 100), money), [0, 50, 100]);
  assert.deepEqual(weekInDivines(money.get('divine'), money), []);
  assert.deepEqual(weekInDivines(line('d', 'shell', 5), money), [null]);
  // Two currencies that are each measured in the other lead nowhere.
  const loop = new Map([line('x', 'y', 1), line('y', 'x', 1)].map(item => [item.id, item]));
  assert.deepEqual(weekInDivines(loop.get('x'), loop), [null]);
});

const DAY = 86_400_000;
const near = (actual, wanted) => assert.ok(Math.abs(actual - wanted) < 1e-6, `${actual} is not ${wanted}`);
const weekMarket = () => createCatalog({ at: new Date(100 * DAY).toISOString(), rates: { exalted: 100 }, items: {
  'Divine Orb': [1, 'Currency', null, 99], Up: [8, 'Currency', 700, 99, '', [100, 200, 300, 400, 500, 600, 700]], Down: [1, 'Currency', -50, 99, '', [0, 0, 0, 0, 0, 0, -50]],
  Rare: [5, 'Currency', 80, 1, '', [80]], Jump: [5, 'Currency', 2000, 99, '', [2000]], Flat: [1, 'Currency', null, 99],
  'Regal Shard': [1, 'Currency', 100, 99, '', [100, 100, 100, 100, 100, 100, 100]], 'Regal Orb': [8, 'Currency', 700, 99, '', [100, 200, 300, 400, 500, 600, 700]] } });
const ago = (days, name, delta, more) => ({ time: (100 - days) * DAY, name, delta, ...more });
const stock = amounts => Object.entries(amounts).map(([name, qty]) => ({ name, qty }));
const adds = moves => near(moves.before + moves.flow + moves.change, moves.now);

test('prices only count while an item was there', () => {
  const catalog = weekMarket();
  // "Up" costs 1 a week ago and one more each day.
  const all = marketMoves(catalog, stock({ 'Divine Orb': 10, Up: 2, Down: 4, Rare: 1, Jump: 1, Flat: 1, Unknown: 1 }), []);
  near(all.before, 10 + 2 + 8 + 11); near(all.flow, 0); near(all.change, 14 - 4); near(all.now, 10 + 16 + 4 + 11); adds(all);
  assert.deepEqual([all.days.map(Math.round), all.left], [[2, 2, 2, 2, 2, 2, -2], 3]);

  // Put in two and a half days ago, at 5.5 each.
  const late = marketMoves(catalog, stock({ Up: 2 }), [ago(2.5, 'Up', 2)]);
  near(late.before, 0); near(late.flow, 11); near(late.change, 5); near(late.now, 16); adds(late);
  late.days.forEach((value, index) => near(value, [0, 0, 0, 0, 1, 2, 2][index]));
  near(late.part, 5 / 11);

  // Here from before, one taken out after three days, and all gone at the end.
  const gone = marketMoves(catalog, [], [ago(20, 'Up', 2), ago(4, 'Up', -1), ago(1, 'Up', -1)]);
  near(gone.before, 2); near(gone.change, 6 + 3); near(gone.flow, -4 - 7); near(gone.now, 0); adds(gone);
  assert.deepEqual(gone.rows.map(row => [row.name, row.qty, Math.round(row.change)]), [['Up', 0, 9]]);

  const none = marketMoves(catalog, [], []);
  assert.deepEqual([none.before, none.flow, none.change, none.now, none.part], [0, 0, 0, 0, 0]);
  assert.equal(marketMoves(createCatalog(null), stock({ Up: 1 }), [ago(1, 'Up', 1)]).now, 0);
});

test('any period adds up, and shards that became an orb stop counting', () => {
  const catalog = weekMarket();
  const events = [ago(30, 'Up', 1), ago(5, 'Up', 3), ago(3, 'Up', -2), ago(0.2, 'Down', 4), ago(-0.1, 'Up', 1)];
  const slots = stock({ Up: 3, Down: 4 });
  for (const range of [[-Infinity, Infinity], [60 * DAY, Infinity], [94 * DAY, 96.5 * DAY], [80 * DAY, 90 * DAY], [99.5 * DAY, Infinity]]) adds(marketMoves(catalog, slots, events, range));
  const middle = marketMoves(catalog, slots, events, [94 * DAY, 96.5 * DAY]);
  near(middle.before, 2); near(middle.now, 4 * 4.5); near(middle.flow, 9);
  near(marketMoves(catalog, slots, events, [-Infinity, Infinity]).before, 0);

  const made = marketMoves(catalog, stock({ 'Regal Orb': 1, 'Regal Shard': 2 }), [ago(20, 'Regal Shard', 7), ago(1, 'Regal Orb', 0, { made: 1 }), ago(1, 'Regal Shard', 3, { crafted: 'Regal Orb' }), ago(1, 'Regal Shard', 2)]);
  near(made.before, 3.5); near(made.now, 10); near(made.change, 3.5 + 1); near(made.flow, 7 - 5); adds(made);
});

// Turns the movement log into what the guild owns. No DOM and no network here.

const MINUTE = 60_000;
const SESSION_GAP = 20 * MINUTE;

export function csvRows(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  text = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      if (quoted && text[i + 1] === '"') {
        field += '"';
        i++;
      } else {
        quoted = !quoted;
      }
    } else if (!quoted && (c === ',' || c === '\n')) {
      row.push(c === '\n' ? field.replace(/\r$/, '') : field);
      field = '';
      if (c === '\n') {
        rows.push(row);
        row = [];
      }
    } else {
      field += c;
    }
  }
  if (quoted) throw new Error('Invalid CSV.');
  if (field || row.length) rows.push([...row, field]);
  return rows;
}

export function parseStack(text) {
  const match = /^(\d[\d,.\s]*)[×x]\s+(.+)$/.exec(text);
  return match ? { qty: Number(match[1].replace(/\D/g, '')), name: match[2] } : { qty: 1, name: text };
}

export function parseLog(text) {
  const [head, ...rows] = csvRows(text);
  const at = Object.fromEntries(['Date', 'Id', 'League', 'Account', 'Action', 'Stash', 'Item', 'X', 'Y']
    .map(name => [name, head?.indexOf(name) ?? -1]));
  if (Object.values(at).includes(-1)) throw new Error('The upload is missing stash columns.');
  return rows.map(row => ({
    id: row[at.Id], time: Date.parse(row[at.Date]), league: row[at.League], who: row[at.Account],
    action: row[at.Action], tab: row[at.Stash], ...parseStack(row[at.Item]), x: Number(row[at.X]) || 0, y: Number(row[at.Y]) || 0,
  })).sort((a, b) => a.time - b.time || (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
}

export function parseStash(text) {
  if (!text.startsWith('{')) return { log: parseLog(text), guildMotto: '' };
  const { csv, guild_motto: guildMotto = '' } = JSON.parse(text);
  if (typeof csv !== 'string' || typeof guildMotto !== 'string') {
    throw new Error('The encrypted stash data has an invalid format.');
  }
  return { log: parseLog(csv), guildMotto };
}

// The game turns every ten of these into an orb by itself. Adding 5 shards to
// 7 is logged, within the same second, as an added orb, 7 shards taken, and
// then the 2 that were left over being added.
const shardOrbs = {
  'Transmutation Shard': 'Orb of Transmutation', 'Chance Shard': 'Orb of Chance', 'Regal Shard': 'Regal Orb',
  "Artificer's Shard": "Artificer's Orb", 'Alchemy Shard': 'Orb of Alchemy',
};
const SHARDS = 10;
const CRAFT_GAP = 1000;

// Finds those pairs and corrects them: the member put in the shards it took to
// reach ten (`crafted` names the orb), and nobody put in the orb (`made`).
function findCrafts(events) {
  events.forEach((event, index) => {
    const orb = shardOrbs[event.name];
    if (!orb || event.delta >= 0 || event.delta <= -SHARDS) return;
    const fits = other => other && other.name === orb && other.delta === 1 && !other.made && other.who === event.who &&
      other.tab === event.tab && other.league === event.league;
    const near = other => other && Math.abs(other.time - event.time) <= CRAFT_GAP;
    for (let step = 1; near(events[index - step]) || near(events[index + step]); step++) {
      const made = [events[index - step], events[index + step]].find(other => near(other) && fits(other));
      if (!made) continue;
      Object.assign(event, { action: 'added', delta: SHARDS + event.delta, known: true, crafted: orb });
      Object.assign(made, { action: 'crafted', delta: 0, made: 1 });
      return;
    }
  });
}

// The log gives the stack size after each change, so replaying it gives the
// current contents and the size of every change. Unique tabs reuse one slot
// number for many items, so a slot is only unique together with an item name.
//
// `kept` is the part of a change its member never undid. Taking an item and
// putting it back, or the reverse, leaves nothing, however long it took.
export function replay(log) {
  const keyOf = entry => JSON.stringify([entry.league, entry.tab, entry.x, entry.y, entry.name]);
  const sizes = new Map();
  const events = log.map(entry => {
    const key = keyOf(entry);
    const before = sizes.get(key);
    if (entry.action === 'removed') {
      sizes.delete(key);
      return { ...entry, delta: -(before ?? entry.qty), known: before !== undefined };
    }
    sizes.set(key, entry.qty);
    // A change to a stack that was there before the log began has no known size.
    const known = before !== undefined || entry.action === 'added';
    return { ...entry, delta: known ? entry.qty - (before ?? 0) : 0, known };
  });
  findCrafts(events);

  const slots = new Map();
  const away = new Map();
  const open = new Map();
  const at = (map, key) => map.get(key) ?? map.set(key, []).get(key);
  events.forEach((event, index) => {
    const entry = log[index];
    const key = keyOf(entry);
    const hand = JSON.stringify([entry.who, entry.name]);
    const before = slots.get(key);
    if (entry.action === 'removed') {
      slots.delete(key);
      if (!event.crafted) at(away, hand).push(before?.since ?? 0);
    } else {
      // An item that only changed slots or was borrowed keeps its first date.
      // Zero means it was there before the log.
      const since = before?.since ?? (event.made ? entry.time : event.known ? at(away, hand).shift() ?? entry.time : 0);
      slots.set(key, { key, league: entry.league, tab: entry.tab, name: entry.name, qty: entry.qty, x: entry.x, y: entry.y, since, touched: entry.time });
    }
    event.kept = event.delta;
    const moves = at(open, hand);
    while (event.kept && moves.length && moves.at(-1).kept * event.kept < 0) {
      const last = moves.at(-1);
      const undone = Math.min(Math.abs(last.kept), Math.abs(event.kept)) * Math.sign(event.kept);
      last.kept += undone;
      event.kept -= undone;
      if (!last.kept) moves.pop();
    }
    if (event.kept) moves.push(event);
  });
  return { events, slots: [...slots.values()] };
}

// One sitting at the stash, with reshuffling cancelled out.
export function sessions(events) {
  const open = new Map();
  const all = [];
  for (const event of events) {
    let session = open.get(event.who);
    if (!session || event.time - session.end > SESSION_GAP) {
      session = { who: event.who, start: event.time, end: event.time, events: [], net: new Map(), tabs: new Set() };
      open.set(event.who, session);
      all.push(session);
    }
    session.end = event.time;
    session.events.push(event);
    session.tabs.add(event.tab);
    session.net.set(event.name, (session.net.get(event.name) ?? 0) + event.delta);
  }
  for (const session of all) {
    for (const [name, delta] of session.net) if (!delta) session.net.delete(name);
  }
  return all.sort((a, b) => b.end - a.end);
}

export function netByName(events) {
  const net = new Map();
  for (const event of events) net.set(event.name, (net.get(event.name) ?? 0) + event.delta);
  for (const [name, delta] of net) if (!delta) net.delete(name);
  return net;
}

// What each member put in and took out. Only changes they never undid count,
// even when the other half of a loan was on a visit that isn't among these.
export function contributions(visits, value, counts = () => true) {
  const members = new Map();
  for (const visit of visits) {
    const row = members.get(visit.who) ?? { who: visit.who, in: 0, out: 0, added: new Map(), taken: new Map(), visits: 0, net: new Map() };
    members.set(visit.who, row);
    row.visits++;
    for (const { name, kept } of visit.events) if (kept && counts(name)) row.net.set(name, (row.net.get(name) ?? 0) + kept);
  }
  for (const row of members.values()) {
    for (const [name, delta] of row.net) {
      if (!delta) continue;
      row[delta > 0 ? 'added' : 'taken'].set(name, delta);
      row[delta > 0 ? 'in' : 'out'] += Math.abs(value(name, delta));
    }
  }
  return [...members.values()].sort((a, b) => b.in - b.out - (a.in - a.out));
}

const gemPattern = /^Uncut (Skill|Spirit|Support) Gem \(Level (\d+)\)$/;
export function gemInfo(name) {
  const match = gemPattern.exec(name);
  return match && { kind: match[1], level: Number(match[2]) };
}

// Character level needed to use each skill gem level.
const gemLevels = [0, 1, 3, 6, 10, 14, 18, 22, 26, 31, 36, 41, 46, 52, 58, 64, 66, 72, 78, 84, 90];
export const gemRequirement = level => gemLevels[level] ?? 90;
export const bestGemLevel = character => gemLevels.findLastIndex(level => level <= character);

// Tab names are up to the guild, so what is inside decides. Only the game's
// unique tab keeps several items under one slot number, which still gives it
// away when many of its uniques are missing from the price list.
export function tabLayout(items, rarity) {
  const share = test => items.filter(test).length / (items.length || 1);
  if (share(item => gemInfo(item.name)) > 0.8) return 'gems';
  if (share(item => rarity(item.name) === 'unique') > 0.8) return 'uniques';
  const shared = new Set(items.map(item => `${item.x},${item.y}`)).size < items.length;
  if (shared && share(item => ['unique', 'rare', 'magic'].includes(rarity(item.name))) > 0.8) return 'uniques';
  const width = Math.max(...items.map(item => item.x));
  const height = Math.max(...items.map(item => item.y));
  if (height > 0 && width < 24 && height < 24) return width < 12 && height < 12 ? 'grid12' : 'grid24';
  return 'slots';
}

const groups = {
  Currency: 'Currency', Fragments: 'Fragments', Abyss: 'Abyss', UncutGems: 'Uncut gems', LineageSupportGems: 'Lineage gems',
  Essences: 'Essences', SoulCores: 'Soul cores', Idols: 'Idols', Runes: 'Runes', Ritual: 'Omens', Expedition: 'Expedition',
  Delirium: 'Delirium', Breach: 'Breach', Verisium: 'Verisium',
};
const gearClasses = /^(Body Armour|Helmet|Gloves|Boots|TowerShield|CrestShield|Buckler|Targe|Focus|Quiver|Ring|Amulet|Belt|Talisman|Crossbow|Bow|Spear|Flail|Claw|Dagger|Wand|Staff|Warstaff|Sceptre|Jewel|TrapTool|.*(Sword|Axe|Mace)|.*Flask|Relic|TowerAugmentation)$/;
const classNames = {
  TowerShield: 'Tower Shield', CrestShield: 'Crest Shield', TrapTool: 'Trap', Warstaff: 'Quarterstaff', StackableCurrency: 'Currency', SoulCore: 'Socketable',
  MapFragment: 'Fragment', UltimatumKey: 'Trial key', ItemisedSanctum: 'Trial key', UtilityFlask: 'Charm', LifeFlask: 'Life flask',
  ManaFlask: 'Mana flask', TowerAugmentation: 'Tablet', Map: 'Waystone',
};

// Looks an item name up in the market data.
// A price's last seven days. One that is rarely traded, or that grew more than
// tenfold, says little about what the item would have sold for a week ago.
const week = (trend, days = [], thin) => ({ trend, week: days, thin, shaky: trend !== null && (thin || trend > 900 || trend <= -99) });

// What a price was at some time in the last seven days, along straight lines
// between the days. Before that it is the oldest known price, and a price
// without a dependable week stays what it is now.
const DAY = 86_400_000;
function priceHistory(item, name, at) {
  const solid = name === 'Divine Orb' || (item.trend !== null && !item.shaky);
  const oldest = solid ? item.price / (1 + (item.trend ?? 0) / 100) : item.price;
  const days = [oldest];
  for (let index = 1; index < 7; index++) {
    const change = solid ? item.week[index - 1] : null;
    days.push(typeof change === 'number' ? oldest * (1 + change / 100) : days.at(-1));
  }
  days.push(item.price);
  const price = time => {
    const place = Math.max(0, Math.min(7, (time - at) / DAY + 7));
    const index = Math.min(6, Math.floor(place));
    return days[index] + (days[index + 1] - days[index]) * (place - index);
  };
  return { solid, price };
}

// Splits what happened to the worth of some slots over a period into `flow`,
// what went in and out at the price of that moment, and `change`, what prices
// did to things while they were there. Together they lead from `before` to
// `now`. `days` has the change of each of the last seven days, and `rows` the
// change for each item. Everything is in divines, so the divine never moves.
export function marketMoves(catalog, slots, events, [from, to] = [catalog.at - 7 * DAY, Infinity]) {
  const { at } = catalog;
  const held = new Map();
  for (const slot of slots) held.set(slot.name, (held.get(slot.name) ?? 0) + slot.qty);
  const moves = new Map([...held.keys()].map(name => [name, []]));
  for (const event of events) {
    // Shards that became an orb left the stash, whoever gets the credit.
    const delta = event.made ?? event.delta - (event.crafted ? SHARDS : 0);
    if (delta && event.time >= from) moves.set(event.name, [...moves.get(event.name) ?? [], { time: event.time, delta }]);
  }
  const days = Array(7).fill(0);
  const edges = days.map((_, index) => at + (index - 7) * DAY);
  const sum = { before: 0, flow: 0, change: 0, now: 0 };
  const rows = [];
  for (const [name, list] of moves) {
    const item = catalog.item(name);
    const row = { name, qty: held.get(name) ?? 0, item, worth: catalog.value(name, held.get(name) ?? 0), change: 0, solid: false };
    rows.push(row);
    if (!item.price) continue;
    const { solid, price } = priceHistory(item, name, at);
    row.solid = solid;
    let qty = row.qty - list.reduce((total, { delta }) => total + delta, 0);
    let last = price(from);
    sum.before += qty * last;
    const steps = [...list.filter(({ time }) => time < to), ...edges.filter(time => time > from && time < to).map(time => ({ time, delta: 0 }))]
      .sort((a, b) => a.time - b.time);
    for (const { time, delta } of [...steps, { time: to, delta: 0 }]) {
      const next = price(time);
      const change = qty * (next - last);
      row.change += change;
      days[Math.max(0, Math.min(6, Math.ceil((time - at) / DAY + 7) - 1))] += change;
      sum.flow += delta * next;
      qty += delta;
      last = next;
    }
    sum.change += row.change;
    sum.now += qty * last;
  }
  for (const [name, value] of Object.entries(sum)) if (Math.abs(value) < 1e-9) sum[name] = 0;
  // Against what it would all be worth had prices stood still.
  const base = Math.max(sum.before, sum.now - sum.change);
  return { ...sum, rows, days, part: base > 0 ? sum.change / base : 0, left: rows.filter(row => row.worth > 0 && !row.solid).length };
}

export function createCatalog(market) {
  const uniques = new Map();
  const byName = new Map();
  for (const unique of market?.uniques ?? []) {
    uniques.set(`${unique.n} ${unique.b}`, unique);
    byName.set(unique.n, [...byName.get(unique.n) ?? [], unique]);
  }
  for (const variants of byName.values()) variants.sort((a, b) => a.l - b.l || a.p - b.p);
  const bases = market?.bases ?? {};
  const prices = market?.items ?? {};
  const exalted = market?.rates?.exalted ?? null;
  const page = path => path && market.leaguePath ? `https://poe.ninja/poe2/economy/${market.leaguePath}/${path}` : null;
  const baseNames = Object.keys(bases).filter(name => gearClasses.test(bases[name][0])).sort((a, b) => b.length - a.length);
  const cache = new Map();

  function describe(name) {
    const unique = uniques.get(name) ?? uniqueByPrefix(name);
    if (unique) {
      return {
        name, title: unique.n, base: unique.b, rarity: 'unique', group: 'Uniques', kind: unique.c, icon: unique.i, w: unique.w, h: unique.h,
        price: unique.p, page: page(unique.u), ...week(unique.t, unique.d, unique.q < 10), level: unique.l, properties: unique.a, implicit: unique.x ?? [], mods: unique.m, flavour: unique.f,
      };
    }
    let rarity = 'currency';
    let base = bases[name];
    let title = name;
    let baseName = null;
    if (base && gearClasses.test(base[0])) rarity = 'normal';
    if (!base) {
      // "Tainted Emerald Ring of the Meteor" is a magic Emerald Ring.
      const found = baseNames.find(item => ` ${name} `.includes(` ${item} `));
      if (found) {
        base = bases[found];
        baseName = found;
        const [prefix, suffix] = name.split(found).map(part => part.trim());
        rarity = !suffix && prefix.includes(' ') ? 'rare' : 'magic';
        if (rarity === 'rare') title = prefix;
      } else {
        rarity = prices[name] ? 'currency' : 'normal';
      }
    }
    if (gemInfo(name) || /Gem/.test(base?.[0] ?? '')) rarity = 'gem';
    const [kind, art, w = 1, h = 1, text = ''] = base ?? [];
    const [price = null, type, trend = null, volume = 0, path, days] = prices[name] ?? [];
    return {
      name, title, base: rarity === 'rare' ? baseName : null, rarity,
      group: groups[type] ?? (rarity === 'gem' ? 'Uncut gems' : rarity === 'currency' ? 'Other' : 'Gear'),
      kind: kind?.startsWith('Uncut') ? 'Uncut gem' : classNames[kind] ?? kind ?? 'Item',
      icon: art ? `https://repoe-fork.github.io/poe2/${art}.webp` : null,
      w, h, price, page: page(path), ...week(trend, days, price !== null && volume < 2), level: 0, text, mods: [], implicit: [], properties: [],
    };
  }

  function uniqueByPrefix(name) {
    for (const [unique, variants] of byName) {
      if (name === unique || name.startsWith(`${unique} `)) {
        const rest = name.slice(unique.length + 1);
        if (!rest || bases[rest]) return variants[0];
      }
    }
    return null;
  }

  function item(name) {
    if (!cache.has(name)) cache.set(name, describe(name));
    return cache.get(name);
  }

  return { exalted, at: Date.parse(market?.at), byName, item, league: market?.league ?? null, value: (name, qty = 1) => qty * (item(name).price ?? 0) };
}

// Who the contents came from: `pools` has each item's members and amounts now,
// and `series` the stash worth after each movement, at today's prices, with
// `parts` splitting it by member. What was there before the log is under ''.
// Members take their own share of an item first, then an even cut of everyone
// else's. Putting that item back later restores the shares it came from. An orb
// the game made from shards belongs to whoever the shards came from.
export function ownership(events, slots, value) {
  const pools = new Map();
  const owed = new Map();
  const worths = new Map();
  const at = (map, key) => map.get(key) ?? map.set(key, new Map()).get(key);
  const move = (name, who, qty) => {
    at(pools, name).set(who, (at(pools, name).get(who) ?? 0) + qty);
    worths.set(who, (worths.get(who) ?? 0) + value(name, qty));
  };
  const start = new Map();
  for (const slot of slots) start.set(slot.name, (start.get(slot.name) ?? 0) + slot.qty);
  for (const { name, delta, crafted } of events) {
    start.set(name, (start.get(name) ?? 0) - delta + (crafted ? SHARDS : 0));
    if (crafted) start.set(crafted, (start.get(crafted) ?? 0) - 1);
  }
  for (const [name, qty] of start) if (qty > 0) move(name, '', qty);

  const points = [];
  for (const { who, name, delta, crafted, time } of events) {
    const pool = at(pools, name);
    const debts = at(owed, JSON.stringify([who, name]));
    let left = Math.abs(delta);
    if (delta > 0) {
      for (const [giver, qty] of debts) {
        const back = Math.min(left, qty);
        move(name, giver, back);
        debts.set(giver, qty - back);
        left -= back;
      }
      if (left) move(name, who, left);
    } else if (delta < 0) {
      const own = Math.min(left, pool.get(who) ?? 0);
      if (own) move(name, who, -own);
      left -= own;
      const others = [...pool].filter(([giver, qty]) => giver !== who && qty > 0);
      const total = others.reduce((sum, [, qty]) => sum + qty, 0);
      if (left) for (const [giver, qty] of others) {
        const cut = qty * Math.min(1, left / total);
        move(name, giver, -cut);
        debts.set(giver, (debts.get(giver) ?? 0) + cut);
      }
    }
    if (crafted) {
      const shares = [...pool].filter(([, qty]) => qty > 0);
      const total = shares.reduce((sum, [, qty]) => sum + qty, 0);
      for (const [giver, qty] of shares) {
        move(name, giver, -SHARDS * qty / total);
        move(crafted, giver, qty / total);
      }
    }
    const parts = new Map(worths);
    const point = { time, worth: [...parts.values()].reduce((sum, worth) => sum + worth, 0), parts };
    if (points.at(-1)?.time === time) points[points.length - 1] = point;
    else points.push(point);
  }
  return { series: points, pools };
}

// The game lets anyone use any weapon. These are the ones each class is built around.
export const classWeapons = {
  Druid: ['Talisman', 'Staff'], Duelist: ['One Hand Sword', 'Two Hand Sword'], Huntress: ['Spear'], Mercenary: ['Crossbow'],
  Monk: ['Quarterstaff'], Ranger: ['Bow', 'Quiver'], Shadow: ['Dagger', 'Trap'], Sorceress: ['Staff', 'Wand'],
  Warrior: ['One Hand Mace', 'Two Hand Mace'], Witch: ['Wand', 'Sceptre', 'Staff'],
};
const weaponKinds = new Set([...Object.values(classWeapons).flat(), 'One Hand Axe', 'Two Hand Axe', 'Flail', 'Claw']);
const armourKinds = new Set(['Body Armour', 'Helmet', 'Gloves', 'Boots', 'Tower Shield', 'Crest Shield', 'Buckler', 'Targe', 'Focus']);
export const gearGroup = kind => (weaponKinds.has(kind) ? 'Weapons' : armourKinds.has(kind) ? 'Armour' : 'Everything else');
export const suits = (name, kind) => !classWeapons[name] || !weaponKinds.has(kind) || classWeapons[name].includes(kind);

export function collection(catalog, slots) {
  const owned = new Map();
  for (const slot of slots) {
    const item = catalog.item(slot.name);
    if (item.rarity !== 'unique') continue;
    owned.set(item.title, [...owned.get(item.title) ?? [], slot]);
  }
  return [...catalog.byName].map(([name, variants]) => {
    const held = owned.get(name) ?? [];
    const shown = variants.find(variant => held.some(slot => slot.name === `${variant.n} ${variant.b}`)) ?? variants[0];
    return { name, full: `${shown.n} ${shown.b}`, kind: shown.c, level: shown.l, price: Math.min(...variants.map(v => v.p)), held };
  });
}

// Text the game copies with Ctrl+C.
export function parseCopiedItem(text) {
  const lines = text.replace(/\r/g, '').split('\n').map(line => line.trim());
  const rarityAt = lines.findIndex(line => line.startsWith('Rarity: '));
  if (rarityAt < 0) return null;
  const end = lines.findIndex((line, index) => index > rarityAt && line.startsWith('---'));
  const title = lines.slice(rarityAt + 1, end < 0 ? undefined : end).filter(Boolean);
  if (!title.length) return null;
  const rarity = lines[rarityAt].slice(8).toLowerCase();
  const stack = lines.find(line => line.startsWith('Stack Size: '));
  return {
    rarity, name: title.join(' '), title: title[0],
    qty: stack ? Number(stack.slice(12).split('/')[0].replace(/\D/g, '')) : 1,
    unidentified: lines.includes('Unidentified'),
  };
}

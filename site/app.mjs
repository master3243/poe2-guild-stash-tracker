import {
  bestGemLevel, classWeapons, collection, contributions, createCatalog, gearGroup, marketMoves, gemInfo, gemRequirement, netByName, ownership, parseCopiedItem, parseStash, replay, sessions, suits, tabLayout,
} from './model.mjs?v=0.6.28';

const $ = id => document.getElementById(id);
const DATA_POLL = 60_000;
const MARKET_POLL = 30 * 60_000;
const IDLE = 60_000;
const VISIT_GAP = 30 * 60_000;
const memberColors = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef', '#eb6263'];

/* ---------- Small helpers ---------- */

// Text always goes in as text, so names from the log can never become markup.
function h(tag, props, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(props ?? {})) {
    if (value === undefined || value === null || value === false) continue;
    if (name.startsWith('on')) node.addEventListener(name.slice(2), value);
    else if (name === 'vars') for (const [key, item] of Object.entries(value)) node.style.setProperty(key, item);
    else if (name === 'class') node.className = value;
    else node.setAttribute(name, value === true ? '' : value);
  }
  node.append(...children.flat(9).filter(child => child !== null && child !== undefined && child !== false));
  return node;
}

function svg(tag, attributes, ...children) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  node.append(...children);
  return node;
}

const icons = {
  out: 'M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5',
  clipboard: 'M9 3h6v4H9zM15 5h3a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h3',
  eye: 'M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12zM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0z',
  eyeOff: 'M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12zM4 20 20 4',
  chest: 'M4 10a5 5 0 0 1 5-5h6a5 5 0 0 1 5 5v9H4zM4 12h6M14 12h6M10 10h4v5h-4z',
  clock: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17M12 7.5V12l3 2',
  history: 'M3.5 12a8.5 8.5 0 1 0 2.6-6.1L3.5 8.4M3.5 3.8v4.6h4.6M12 7.5V12l3 2',
  chart: 'M3 21h18M6 17v-5M12 17V4M18 17V9',
  calendar: 'M4 6h16v14H4zM4 10.500h16M8 3v4M16 3v4',
  down: 'M6 9l6 6 6-6',
  search: 'M10.5 17a6.500 6.500 0 1 0 0-13 6.500 6.500 0 0 0 0 13zM15.300 15.300 21 21',
  close: 'M5 5l14 14M19 5 5 19',
  list: 'M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01',
};
const icon = name => svg('svg', { class: 'icon', viewBox: '0 0 24 24', 'aria-hidden': 'true' }, svg('path', { d: icons[name] }));

const keyName = 'poe2-guild-stash-tracker:';
const stores = ['localStorage', 'sessionStorage'];
const store = {
  get(name) {
    for (const kind of stores) {
      try {
        const value = window[kind].getItem(keyName + name);
        if (value !== null) return value;
      } catch {
        // Try the next storage if this one is unavailable.
      }
    }
    return null;
  },
  set(name, value) {
    let saved = false;
    for (const kind of stores) {
      try {
        window[kind].setItem(keyName + name, value);
        saved = true;
      } catch {
        // The page still works without storage.
      }
    }
    return saved;
  },
  remove(name) {
    for (const kind of stores) {
      try {
        window[kind].removeItem(keyName + name);
      } catch {
        // Nothing was saved there.
      }
    }
  },
  json(name, fallback) {
    try {
      return JSON.parse(this.get(name)) ?? fallback;
    } catch {
      return fallback;
    }
  },
};

const count = value => value.toLocaleString();
const plural = (value, one, many = `${one}s`) => `${count(value)} ${value === 1 ? one : many}`;
const signed = delta => `${delta > 0 ? '+' : '−'}${count(Math.abs(delta))}`;
// How many items went in or out, as a green or red tag.
const moved = delta => h('span', { class: `moved ${delta > 0 ? 'up' : 'down'}`, title: `${count(Math.abs(delta))} ${delta > 0 ? 'put in' : 'taken out'}` }, signed(delta));
const trim = value => value.toLocaleString(undefined, { maximumFractionDigits: value < 10 ? 1 : 0 });
const share = part => (part > 0 && part < 0.01 ? 'under 1%' : `${Math.round(part * 100)}%`);
const shortName = account => account.replace(/#\d+$/, '');
const day = time => new Date(time).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
const clock = time => new Date(time).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
const moment = time => `${day(time)}, ${clock(time)}`;

function ago(time) {
  const minutes = Math.max(0, Math.round((Date.now() - time) / 60_000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 48 * 60) return `${plural(Math.round(minutes / 60), 'hour')} ago`;
  return `${plural(Math.round(minutes / 1440), 'day')} ago`;
}

const orbs = { ex: ['Exalted Orb', 'exalted'], div: ['Divine Orb', 'divine'] };
function orb(unit) {
  const [name, word] = orbs[unit];
  const { icon } = app.catalog.item(name);
  if (!icon) return ` ${unit}`;
  const image = h('img', { class: 'orb', src: icon, alt: ` ${word}`, title: word });
  image.addEventListener('error', () => image.replaceWith(` ${unit}`), { once: true });
  return image;
}

function amount(divine, signed = false, exact = false) {
  const size = Math.abs(divine);
  const exalted = size * (app.catalog.exalted ?? 0);
  const text = size >= 1 ? (exact && size < 1000 ? size.toLocaleString(undefined, { maximumFractionDigits: 1 }) : trim(size)) : exalted >= 0.1 ? trim(exalted) : 'under 0.1';
  if (signed && text === 'under 0.1') return ['<0.1', 'ex'];
  return [`${divine < 0 ? '−' : signed ? '+' : ''}${text}`, size >= 1 ? 'div' : 'ex'];
}
function money(divine, signed, exact) {
  const [text, unit] = amount(divine, signed, exact);
  return h('span', { class: 'money' }, text, orb(unit));
}
// For places that can only hold text.
const moneyText = divine => amount(divine).join(' ');

// A short note in the corner. One with something to open has a heading and a
// worth, opens wherever it is clicked, and stays longer. It waits while pointed at.
function toast(text, { open, head, price = 0, missed } = {}) {
  let timer;
  const leave = () => { timer = setTimeout(() => { if (note.isConnected) missed?.(); note.remove(); }, open ? 25_000 : 7000); };
  const close = () => { clearTimeout(timer); note.remove(); };
  const note = h('div', { class: `note${open ? ' opens' : ''}`, onpointerenter: () => clearTimeout(timer), onpointerleave: () => { clearTimeout(timer); leave(); },
    onclick: open && (() => { if (note.isConnected) { close(); open(); } }) },
  open ? [
    h('div', { class: 'top-line' }, head, price > 0 && h('span', { class: 'moved price', title: 'Worth at today’s prices' }, money(price, true)),
      h('button', { type: 'button', class: 'linkish close', 'aria-label': 'Dismiss', onclick: close }, '×')),
    h('p', null, text),
    h('button', { type: 'button', class: 'see' }, icon('eye'), 'See it'),
  ] : text);
  $('toasts').append(note);
  leave();
}

async function copy(text, message) {
  try {
    await navigator.clipboard.writeText(text);
    toast(message);
  } catch {
    toast('Your browser blocked copying.');
  }
}

/* ---------- State ---------- */

const app = { key: null, digest: null, market: null, catalog: createCatalog(null), log: [], events: [], slots: [], since: null, guildMotto: '' };
const ui = {
  tab: null, stashFilter: '', show: 'missing', kind: '', role: store.get('class') ?? '', sort: 'price', limit: 60, stashKind: '', stashSort: 'dear', level: Number(store.get('level')) || 30,
  who: '', where: '', direction: '', feedFilter: '', feedLimit: 20, recentLimit: 5, recentNewer: false, money: '',
  market: 'stash', marketType: '', marketSort: 'effect', marketLimit: 25,
};
// One period for the chart and the activity on the overview, another for
// contributions wherever they are shown.
const spans = {
  overview: { period: 'week', days: 1, hours: 0, from: '', to: '' },
  contributions: { period: 'all', days: 1, hours: 0, from: '', to: '' },
};
const watched = new Set(store.json('watch', []));
let me = store.get('me') ?? '';

const watchId = item => (item.rarity === 'unique' ? item.title : item.name);
const fresh = time => app.since !== null && time > app.since;

function recompute() {
  const motto = $('guild-motto');
  motto.textContent = app.guildMotto;
  motto.hidden = !app.guildMotto;
  app.catalog = createCatalog(app.market);
  Object.assign(app, replay(app.log));
  const { catalog, events, slots } = app;
  app.sessions = sessions(events);
  Object.assign(app, ownership(events, slots, catalog.value));
  app.credit = contributions(app.sessions, catalog.value);
  app.moves = marketMoves(catalog, slots, events);
  app.worth = slots.reduce((sum, slot) => sum + catalog.value(slot.name, slot.qty), 0);
  app.collection = collection(catalog, slots);
  app.members = [...new Set(events.map(event => event.who))].map((who, index) => {
    const own = events.filter(event => event.who === who);
    const net = netByName(own);
    return {
      who, color: memberColors[index] ?? '#8d8574', last: own.at(-1).time,
      worth: [...net].reduce((sum, [name, delta]) => sum + catalog.value(name, delta), 0),
    };
  }).sort((a, b) => b.worth - a.worth);
  app.tabs = [...new Set(events.map(event => event.tab))].map(name => {
    const items = slots.filter(slot => slot.tab === name);
    return { name, items, layout: tabLayout(items, item => catalog.item(item).rarity) };
  });
}

// Things count as new since the last time here, which ends after half an hour away.
// Pages in other browser tabs share this, so it never goes back in time.
function trackVisit() {
  const newest = app.events.at(-1)?.time ?? 0;
  const seen = store.json('seen', null);
  if (seen) app.since = Date.now() - seen.at > VISIT_GAP ? seen.newest : Math.max(app.since ?? 0, seen.base);
  store.set('seen', JSON.stringify({ base: app.since ?? newest, newest: Math.max(newest, seen?.newest ?? 0), at: Date.now() }));
}

// A visit in the activity is new until it is clicked, here or in a pop-up. That
// is kept by log entry, so a visit that goes on afterwards is marked again. Every
// click is kept, as another browser tab may think differently about what is new.
const CLICKS = 4000;
const clicked = new Set(store.json('clicked', []));
const unread = session => session.who !== me && session.events.some(event => fresh(event.time) && !clicked.has(event.id));
function markRead(events) {
  for (const id of [...store.json('clicked', []), ...events.map(event => event.id)]) clicked.add(id);
  store.set('clicked', JSON.stringify([...clicked].slice(-CLICKS)));
  drawNews();
}
const drawNews = () => { for (const card of document.querySelectorAll('.haul')) card.drawNew(); };
addEventListener('storage', event => {
  if (event.key !== `${keyName}clicked`) return;
  for (const id of store.json('clicked', [])) clicked.add(id);
  drawNews();
});

/* ---------- Items ---------- */

function picture(item) {
  const label = () => h('span', { class: 'noart' }, item.title);
  if (!item.icon) return label();
  const image = h('img', { src: item.icon, alt: '', loading: 'lazy', decoding: 'async' });
  image.addEventListener('error', () => image.replaceWith(label()), { once: true });
  return image;
}

function cell(name, { qty = 1, change = false, dim = false, isNew = false, position } = {}) {
  const item = app.catalog.item(name);
  const gem = gemInfo(name);
  const amount = change ? signed(qty) : qty > 1 ? count(qty) : '';
  const button = h('button', {
    type: 'button', class: `cell ${item.rarity}${dim ? ' dim' : ''}${isNew ? ' fresh' : ''}`, 'data-item': name, 'data-delta': change && String(qty),
    'aria-label': `${name}${amount ? `, ${amount}` : ''}`, onclick: () => openDetail(name),
  }, picture(item), amount && h('span', { class: `qty${change ? (qty > 0 ? ' up' : ' down') : ''}` }, amount), gem && h('span', { class: 'gemlv' }, gem.level));
  if (position) Object.assign(button.style, position);
  return button;
}

// Who an item came from, biggest share first. For one that has left the stash,
// that is whoever still has the credit for it.
function givers(item) {
  const from = new Map();
  const add = (who, qty) => qty > 1e-6 && from.set(who, (from.get(who) ?? 0) + qty);
  const same = name => watchId(app.catalog.item(name)) === watchId(item);
  for (const [name, pool] of app.pools) if (same(name)) for (const [who, qty] of pool) add(who, qty);
  if (!from.size) for (const row of app.credit) for (const [name, qty] of row.added) if (same(name)) add(row.who, qty);
  const total = [...from.values()].reduce((sum, qty) => sum + qty, 0);
  return [...from].map(([who, qty]) => ({ who, part: qty / total })).sort((a, b) => b.part - a.part);
}
function giverText(name) {
  const names = givers(app.catalog.item(name)).map(({ who }) => (who ? shortName(who) : 'before the log'));
  return names.length > 2 ? `${names[0]} and ${names.length - 1} others` : names.join(' and ');
}
const giverColor = who => app.members.find(member => member.who === who)?.color ?? '#6b6252';
// Names with their crests, and a bar of their shares when there are several.
function giverNames(list, max) {
  return [list.length > 1 && h('div', { class: 'split', 'aria-hidden': 'true' }, list.map(({ who, part }) => h('i', { vars: { '--fill': giverColor(who), '--part': String(part) } }))),
    h('p', { class: 'names' }, list.slice(0, max).map(({ who, part }) => h('span', null, who ? person(who) : h('span', { class: 'key', vars: { '--fill': giverColor(who) } }, h('i'), 'Before the log'),
      list.length > 1 && h('span', { class: 'quiet' }, ` ${share(part)}`))), list.length > max && h('span', { class: 'quiet' }, `and ${list.length - max} more`))];
}
function giverList(item, stock) {
  const list = givers(item);
  return list.length > 0 && h('section', null, h('p', { class: 'quiet' }, stock.length ? 'Put in by' : 'Was put in by'), giverNames(list, 6));
}

// With a delta, the card is about that movement and not about what the stash holds.
function card(name, delta = 0, lines = Infinity) {
  const item = app.catalog.item(name);
  const stock = app.slots.filter(slot => watchId(app.catalog.item(slot.name)) === watchId(item));
  const total = stock.reduce((sum, slot) => sum + slot.qty, 0);
  // A few extra lines are shown rather than hidden behind "and 1 more".
  const block = (list, type) => {
    const shown = list.length > lines + 3 ? lines : list.length;
    return shown > 0 && h('section', { class: type }, list.slice(0, shown).map(line => h('div', null, line)),
      shown < list.length && h('div', { class: 'quiet' }, `and ${list.length - shown} more, click to see them`));
  };
  return h('div', { class: `card ${item.rarity}` },
    h('header', null, h('span', null, item.title), item.base && h('span', null, item.base)),
    h('section', { class: 'quiet' }, item.kind, item.properties.map(line => h('div', null, line)), item.level > 1 && h('div', null, `Requires level ${item.level}`)),
    block(item.implicit, 'mods'), block(item.mods, 'mods'),
    item.text && h('section', { class: 'text' }, item.text),
    item.flavour && h('section', { class: 'flavour' }, item.flavour),
    h('section', null,
      item.price !== null && h('div', { class: 'worth' }, h('span', { class: 'num' }, money(item.price)), ' each', !delta && total > 1 && [', ', money(item.price * total), ` for all ${count(total)}`]),
      delta !== 0 && h('div', null, moved(delta), delta > 0 ? ' put in' : ' taken out', item.price !== null && [', worth ', money(item.price * Math.abs(delta))]),
      item.price === null && h('div', { class: 'quiet' }, 'No known price'),
      item.price !== null && Math.abs(item.trend) >= 1 && h('div', { class: 'week' }, trendText(item), spark(item), h('span', { class: 'quiet' }, 'in 7 days')),
      item.price !== null && item.thin && h('div', { class: 'quiet' }, 'Rarely traded, so this price is rough'),
      h('div', { class: total && !delta ? 'up' : 'quiet' }, total ? `${count(total)} in the stash${delta ? ' now' : ''}: ${[...new Set(stock.map(slot => slot.tab))].join(', ')}` : 'Not in the stash')),
    giverList(item, stock));
}

// How a price moved over the last seven days, measured in divines.
function trendText(item) {
  if (item.trend === null || Math.abs(item.trend) < 1) return h('span', { class: 'quiet' }, 'steady');
  const [mark, size] = [item.trend > 0 ? '▲' : '▼', count(Math.abs(Math.round(item.trend)))];
  return item.shaky ? h('span', { class: 'quiet', title: 'Rarely traded or a sudden jump, so this is rough' }, `${mark} ~${size}%`)
    : h('span', { class: item.trend > 0 ? 'up' : 'down' }, `${mark} ${size}%`);
}
// The same as a small line, from a week ago to now.
function spark(item) {
  const points = [0, ...item.week].map((change, index) => [index, change]).filter(([, change]) => typeof change === 'number');
  if (points.length < 3) return '';
  const values = points.map(([, change]) => change);
  const [low, high] = [Math.min(...values), Math.max(...values)];
  // Small wobbles should look small.
  const room = Math.max(high - low, 8);
  const line = points.map(([index, change]) => `${(index / 7 * 60 + 2).toFixed(1)},${(18 - (change - (high + low - room) / 2) / room * 14).toFixed(1)}`);
  const [x, y] = line.at(-1).split(',');
  return svg('svg', { class: `spark ${item.shaky || Math.abs(item.trend) < 1 ? 'quiet' : item.trend > 0 ? 'up' : 'down'}`, viewBox: '0 0 64 22', 'aria-hidden': 'true' },
    svg('polyline', { points: line.join(' ') }), svg('circle', { cx: x, cy: y, r: 2 }));
}
// A mark beside a price, only when it moved a lot.
const mover = item => item.price !== null && !item.shaky && Math.abs(item.trend) >= 20
  && h('span', { class: item.trend > 0 ? 'up' : 'down', title: `${item.trend > 0 ? 'Up' : 'Down'} ${Math.abs(Math.round(item.trend))}% in 7 days` }, item.trend > 0 ? ' ▲' : ' ▼');
// What prices did to a worth, such as "+52 (▲ 3%)".
const swing = moves => h('span', { class: moves.change > 0 ? 'up' : 'down' }, money(moves.change, true, true), ` (${moves.change > 0 ? '▲' : '▼'} ${trim(Math.abs(moves.part) * 100)}%)`);
const swung = moves => Math.abs(moves.part) >= 0.001 && Math.abs(moves.change) * (app.catalog.exalted ?? 0) >= 0.1;

const closeButton = dialog => h('div', { class: 'corner' }, h('button', { type: 'button', 'aria-label': 'Close', onclick: () => dialog.close() }, '×'));

function openDetail(name) {
  hideTip();
  const item = app.catalog.item(name);
  const id = watchId(item);
  const same = entry => watchId(app.catalog.item(entry.name)) === id;
  const held = app.slots.filter(same);
  const past = app.events.filter(event => same(event) && (event.delta || event.made || !event.known)).reverse();
  const watch = h('button', { type: 'button', onclick: () => { toggleWatch(id); label(); } });
  const label = () => { watch.replaceChildren(...(watched.has(id) ? [icon('eyeOff'), 'Stop watching'] : [icon('eye'), 'Watch for this'])); };
  label();
  const dialog = $('detail');
  dialog.replaceChildren(
    closeButton(dialog),
    item.icon ? h('div', { class: 'art' }, picture(item)) : '',
    card(name),
    h('div', { class: 'body' },
      h('div', { class: 'actions' },
        watch,
        h('button', { type: 'button', onclick: () => copy(`"${item.title}"`, 'Copied. Paste it into the stash search box in the game.') }, icon('clipboard'), 'Copy in-game search'),
        item.page && h('a', { class: 'button', href: item.page, target: '_blank', rel: 'noopener noreferrer', title: 'Open this item on poe.ninja' }, 'Price', icon('out')),
        h('a', { class: 'button', title: 'Open this item on PoE2DB', href: `https://poe2db.tw/us/${encodeURIComponent(item.title.replace(/ \(.*\)$/, '').replaceAll(' ', '_'))}`, target: '_blank', rel: 'noopener noreferrer' }, 'PoE2DB', icon('out'))),
      held.length > 0 && h('div', null, h('h3', null, 'Where it is'), h('ul', null, held.slice(0, 12).map(slot => h('li', null,
        h('button', { type: 'button', class: 'linkish', onclick: () => { dialog.close(); $('breakdown').close(); ui.stashFilter = item.title; go({ view: 'stash', tab: slot.tab }); } }, `${slot.tab}${slot.qty > 1 ? ` ×${count(slot.qty)}` : ''}`),
        h('span', { class: 'quiet' }, slot.since ? `since ${moment(slot.since)}` : 'since before the log'))))),
      past.length > 0 && h('details', null, h('summary', null, `History (${plural(past.length, 'movement')})`), h('ul', null, past.slice(0, 40).map(event => h('li', null,
        h('span', null, shortName(event.who), ' ', describeChange(event)), h('span', { class: 'quiet' }, moment(event.time))))))));
  dialog.showModal();
  dialog.scrollTop = 0;
}
// A click outside a window closes it.
for (const dialog of document.querySelectorAll('dialog')) dialog.addEventListener('click', event => event.target === dialog && dialog.close());

function describeChange(event) {
  if (!event.known && event.action === 'modified') return `changed ${event.tab} to ${count(event.qty)}`;
  if (event.made) return `filled a stack of 10 shards, making 1 in ${event.tab}`;
  return [moved(event.delta), ` in ${event.tab}`];
}

function toggleWatch(id) {
  if (!watched.delete(id)) watched.add(id);
  store.set('watch', JSON.stringify([...watched]));
  render();
}

/* ---------- Hover tooltip ---------- */

const tip = $('tip');
let tipFor = null;
function hideTip() {
  tipFor = null;
  if (tip.matches(':popover-open')) tip.hidePopover();
}
function showTip(target) {
  // A table row counts as a whole, wherever in it the pointer is.
  target = target.closest('tr[data-item]') ?? target;
  if (target === tipFor) return;
  tip.replaceChildren(card(target.dataset.item, Number(target.dataset.delta ?? 0), 10));
  // As a popover it also shows above an open window. Reopening it puts it on top.
  hideTip();
  tipFor = target;
  tip.showPopover();
  const box = target.getBoundingClientRect();
  const right = box.right + 10;
  const left = box.left - tip.offsetWidth - 10;
  const beside = right + tip.offsetWidth < innerWidth || left >= 8;
  const x = right + tip.offsetWidth < innerWidth ? right : beside ? left : Math.max(8, Math.min(box.left, innerWidth - tip.offsetWidth - 8));
  // With no room on either side it goes under the target, or over it if there is more room there.
  const below = box.bottom + 6 + tip.offsetHeight <= innerHeight || innerHeight - box.bottom > box.top;
  const want = beside ? box.top - 20 : below ? box.bottom + 6 : box.top - tip.offsetHeight - 6;
  const y = Math.max(8, Math.min(want, innerHeight - tip.offsetHeight - 8));
  tip.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
}
document.addEventListener('pointerover', event => {
  if (event.pointerType === 'touch') return;
  const target = event.target.closest?.('[data-item]');
  if (target) showTip(target);
  else hideTip();
});
document.addEventListener('focusin', event => event.target.matches(':is([data-item], tr[data-item] button):focus-visible') ? showTip(event.target) : hideTip());
addEventListener('scroll', hideTip, { passive: true, capture: true });

/* ---------- Shared pieces ---------- */

function crest(who) {
  const color = app.members.find(member => member.who === who)?.color ?? '#8d8574';
  return svg('svg', { viewBox: '0 0 22 26', 'aria-hidden': 'true' },
    svg('path', { d: 'M1.500 1.500h19v12c0 5.500-4 9-9.500 11-5.500-2-9.500-5.500-9.500-11z', fill: color, stroke: '#14110d' }),
    Object.assign(svg('text', { x: 11, y: 16, 'text-anchor': 'middle', 'font-size': 13, 'font-weight': 700, fill: '#0b0a08' }), { textContent: shortName(who)[0]?.toUpperCase() ?? '?' }));
}
const person = who => h('span', { class: 'who', title: who }, crest(who), shortName(who), who === me && ' (you)');

// A row of items, ending in a square that says how many more there are. It opens
// the row in place, unless `more` does something else. A single leftover item
// is shown, as it takes no more room than the square.
function strip(items, max, more) {
  const box = h('div', { class: 'cells' });
  const rest = items.length > max + 1 ? items.length - max : 0;
  const draw = open => box.replaceChildren(...(open || !rest ? items : items.slice(0, max)).map(item => cell(item.name, { qty: item.delta, change: true })),
    rest ? h('button', { type: 'button', class: 'rest', 'aria-expanded': String(open), 'aria-label': open ? 'Show fewer items' : `Show ${count(rest)} more items`,
      onclick: more ?? (() => { draw(!open); box.querySelector('.rest').focus({ preventScroll: true }); }) }, h('b', null, open ? icon('down') : count(rest)), open ? 'fewer' : 'more') : '');
  draw(false);
  return box;
}

// Cards that were clicked open stay open when the list is drawn again.
const openVisits = new Set();

// Red, green and gold bubbles for what went out, what went in, and its worth.
// In columns, one that is missing leaves its place empty, so the cards line up.
function bubbles(net, columns = false) {
  const gap = type => columns && h('span', { class: `moved ${type}`, 'aria-hidden': 'true' });
  const sum = sign => net.reduce((total, [, delta]) => total + Math.max(0, delta * sign), 0);
  const [added, taken] = [sum(1), sum(-1)];
  const value = net.reduce((total, [name, delta]) => total + app.catalog.value(name, delta), 0);
  return [taken > 0 && moved(-taken), added > 0 ? moved(added) : gap('gap'),
    value === 0 ? gap('price gap') : h('span', { class: 'moved price', title: `${value > 0 ? 'Added' : 'Took out'} this much, at today’s prices` }, money(value, true))];
}

// One visit to the stash. Clicking it shows which tabs were used.
function haul(session, { max = 12, opened = false } = {}) {
  const value = ([name, delta]) => Math.abs(app.catalog.value(name, delta));
  const sorted = net => [...net].sort((a, b) => value(b) - value(a));
  const cells = (net, most = max, more) => strip(net.map(([name, delta]) => ({ name, delta })), most, more);
  const items = sorted(session.net);
  const id = `${session.who} ${session.start}`;
  const details = () => [h('div', { class: 'extra' }, [...session.tabs].map(tab => {
    const net = sorted(netByName(session.events.filter(event => event.tab === tab)));
    return h('div', null, h('p', null, h('b', null, tab), net.length ? bubbles(net) : h('span', { class: 'quiet' }, 'nothing added or taken')),
      session.tabs.size > 1 && net.length > 0 && cells(net));
  })),
    h('details', { class: 'every' }, h('summary', null, `Every movement (${count(session.events.length)})`),
      h('div', { class: 'scroll' }, h('table', { class: 'rows' }, h('tbody', null, [...session.events].reverse().map(event => h('tr', null,
        h('td', { class: 'quiet' }, clock(event.time)), h('td', null, event.made ? 'made from shards' : event.action), h('td', null, event.tab),
        h('td', { class: 'r' }, event.known && event.delta !== 0 && moved(event.delta)), h('td', null, h('span', { 'data-item': event.name, 'data-delta': event.delta && String(event.delta) }, event.name))))))))];
  const arrow = h('button', { type: 'button', class: 'linkish arrow', 'aria-label': 'Details of this visit' }, icon('down'));
  const extra = h('div', { class: 'extra-slot' });
  let open = opened || openVisits.has(id);
  // An open card shows every item at the top; its tabs can still be cut short.
  const main = h('div', { class: 'extra-slot' });
  const draw = () => {
    arrow.setAttribute('aria-expanded', String(open));
    main.replaceChildren(items.length ? cells(items, open ? Infinity : max, () => { toggle(); arrow.focus({ preventScroll: true }); }) : '');
    extra.replaceChildren(...(open ? details() : []));
  };
  const toggle = () => {
    open = !open;
    if (!opened) openVisits[open ? 'add' : 'delete'](id);
    draw();
  };
  const tag = h('span', { class: 'new-tag' });
  const card = h('article', { class: 'haul', onclick: event => {
    markRead(session.events);
    // Items, links and the opened details keep their own clicks.
    if (arrow.contains(event.target) || !event.target.closest('button, a, .extra, .every')) toggle();
  } },
    h('div', { class: 'line' },
      h('p', null, person(session.who), tag),
      h('p', { class: 'bubbles' }, items.length ? bubbles(items, true) : h('span', { class: 'moved when' }, session.events.some(event => !event.known) ? 'changed stacks' : 'tidied up'),
        h('time', { class: 'moved when', title: new Date(session.end).toLocaleString() }, icon('clock'), ago(session.end).replace(' ago', ''))),
      arrow),
    main, extra);
  draw();
  card.drawNew = () => {
    const isNew = unread(session);
    const more = session.events.some(event => clicked.has(event.id));
    tag.hidden = !isNew;
    tag.textContent = more ? 'Updated' : 'New';
    tag.title = more ? 'More was added or taken since you clicked it' : 'Since your last visit, until you click it';
    card.classList.toggle('new', isNew);
  };
  card.drawNew();
  return card;
}

function select(label, value, options, change) {
  const input = h('select', { onchange: event => change(event.target.value) }, options.map(([id, text]) => h('option', { value: id, selected: id === value }, text)));
  return h('label', null, label, input);
}
function segments(label, value, options, change) {
  return h('div', { class: 'segments', role: 'group', 'aria-label': label }, options.map(([id, text]) =>
    h('button', { type: 'button', 'aria-pressed': String(id === value), onclick: () => change(id) }, text)));
}
const percent = value => `${Math.max(0, Math.min(100, value * 100)).toFixed(1)}%`;

/* ---------- Overview ---------- */

// A wild guess at what the stash would sell for, or nothing when it is too old.
function dollarGuess() {
  const { low, high, at } = app.market?.dollars ?? {};
  if (!low || Date.now() - Date.parse(at) > 7 * 24 * 3_600_000) return null;
  const each = [...new Set([low, high])].map(value => `$${Number(value.toPrecision(2))}`).join(' to ');
  const guess = Number((app.worth * Math.sqrt(low * high)).toPrecision(2));
  return guess >= 0.01 && h('span', { class: 'guess', title: `Just for fun: a divine goes for about ${each} online, checked ${day(Date.parse(at))}` },
    `≈ $${guess < 10 ? guess.toFixed(2) : count(guess)}`);
}

// The guess stays out of sight until the worth is hovered or tapped. Tapping elsewhere hides it.
document.addEventListener('pointerdown', event => {
  const open = document.querySelector('.figure.open');
  if (open && !open.contains(event.target)) open.classList.remove('open');
});

// The latest visits, and how many are in the chosen period. A period that
// ended a while ago starts the list at its own last visit.
function recentActivity(redraw) {
  const [from, to] = periodRange(spans.overview);
  const inside = session => session.end >= from && session.start < to;
  const found = app.sessions.filter(inside).length;
  const start = found && !ui.recentNewer ? app.sessions.findIndex(inside) : 0;
  const shown = app.sessions.slice(start, start + ui.recentLimit);
  const left = app.sessions.length - start - shown.length;
  return [
    h('p', { class: 'quiet' }, `${periodText(spans.overview)}: ${found ? plural(found, 'visit') : 'no visits'}`),
    start > 0 ? h('button', { type: 'button', onclick: () => { ui.recentNewer = true; ui.recentLimit += start; redraw(); } }, `Show ${plural(start, 'newer visit')}`) : '',
    ...shown.map(session => haul(session, { max: 10 })),
    left > 0 ? h('button', { type: 'button', class: 'more', onclick: () => { ui.recentLimit += 10; redraw(); } }, `See more (${count(left)} left)`) : '',
  ];
}

function overview() {
  const { catalog, slots, events } = app;
  const priced = catalog.exalted !== null;
  const groups = new Map();
  for (const slot of slots) {
    const { group } = catalog.item(slot.name);
    groups.set(group, (groups.get(group) ?? 0) + catalog.value(slot.name, slot.qty));
  }
  const wealth = [...groups].filter(([, worth]) => worth > 0).sort((a, b) => b[1] - a[1]);
  const stacks = new Map();
  for (const slot of slots) stacks.set(slot.name, (stacks.get(slot.name) ?? 0) + slot.qty);
  const top = [...stacks].map(([name, qty]) => ({ name, qty, item: catalog.item(name), worth: catalog.value(name, qty) })).filter(row => row.worth).sort((a, b) => b.worth - a.worth).slice(0, 10);
  const owned = app.collection.filter(entry => entry.held.length);
  const easy = app.collection.filter(entry => !entry.held.length && entry.price).sort((a, b) => a.price - b.price).slice(0, 8);
  const price = slot => catalog.item(slot.name).price ?? 0;
  // One copy of each unique the guild has, best first.
  const pick = order => owned.map(entry => [...entry.held].sort(order)[0]).sort(order).slice(0, 8);
  const row = (label, names) => names.length > 0 && [h('p', { class: 'quiet' }, label), h('div', { class: 'cells one-row' }, names.map(name => cell(name)))];

  const span = spans.overview;
  const chart = h('div');
  const grown = h('div', { class: 'grown' });
  const drawChart = () => {
    const points = pointsIn(periodRange(span));
    const open = chart.querySelector('details')?.open;
    chart.replaceChildren(points.length > 1 ? worthChart(points) : h('p', { class: 'quiet' }, 'Nothing was recorded in this period.'));
    if (open) chart.querySelector('details')?.setAttribute('open', '');
    // What went in and out, and what prices did to it. They add up to the change in worth.
    const range = periodRange(span);
    const moves = marketMoves(catalog, slots, events, range);
    const line = (label, title, ...body) => [h('dt', null, label), h('dd', { title: `${title} ${periodText(span)}` }, body)];
    grown.replaceChildren(...[
      Math.abs(moves.flow) * (catalog.exalted ?? 0) >= 0.1 && line('From items', 'What went in and out, at the prices of that day.', h('span', { class: moves.flow > 0 ? 'up' : 'down' }, money(moves.flow, true, true))),
      swung(moves) && line('From prices', 'What prices did to items while they were in the stash.', h('a', { class: 'plain', href: link({ view: 'market' }) }, swing(moves), range[0] < catalog.at - 7 * 86_400_000 && ' in 7 days')),
    ].filter(Boolean).flat());
  };
  const charted = priced && app.series.length > 1;
  if (charted) drawChart();
  const recent = h('div');
  const drawRecent = () => recent.replaceChildren(...recentActivity(drawRecent));
  drawRecent();
  const picker = periodPicker(span, () => {
    ui.recentNewer = false;
    if (charted) drawChart();
    drawRecent();
  });

  return h('div', { class: 'view' },
    h('section', { class: 'panel hero' },
      h('div', null,
        h('h2', null, priced ? 'The stash is worth' : 'The stash holds'),
        priced
          ? h('p', { class: 'figure', onclick: event => event.pointerType !== 'mouse' && event.currentTarget.classList.toggle('open') }, (app.worth >= 1 ? app.worth : app.worth * catalog.exalted).toLocaleString(undefined, { maximumFractionDigits: 1 }), orb(app.worth >= 1 ? 'div' : 'ex'),
            app.worth >= 1 && h('span', { class: 'also' }, h('span', null, '= ', count(Math.round(app.worth * catalog.exalted)), orb('ex')), dollarGuess()))
          : h('p', { class: 'figure' }, count(slots.length), ' items'),
        h('dl', null,
          h('dt', null, 'Holding'), h('dd', null, `${plural(slots.length, 'stack')} in ${plural(app.tabs.length, 'tab')}`),
          grown,
          priced && [h('dt', null, 'Exchange rate'), h('dd', { class: 'rate' }, h('span', { class: 'money' }, '1', orb('div')), ' = ', h('span', { class: 'money' }, count(Math.round(catalog.exalted)), orb('ex')))])),
      charted && h('div', null, h('div', { class: 'corner-chip' }, picker), chart)),
    honours(),
    h('div', { class: 'columns' },
      h('div', { class: 'stackup' },
        h('section', { class: 'panel' },
          h('div', { class: 'head' }, h('h2', null, 'Recent activity'), !charted && picker, h('a', { href: link({ view: 'activity' }) }, 'All activity')),
          recent),
        top.length > 0 && h('section', { class: 'panel' },
          h('div', { class: 'head' }, h('h2', null, 'Most valuable right now'), h('p', { class: 'quiet' }, 'Price change is over 7 days')),
          h('table', { class: 'rows' },
            h('thead', null, h('tr', null, h('th', null, 'Item'), h('th', { class: 'r wide-only' }, 'Each'), h('th', { class: 'r' }, 'Total'), h('th', { class: 'r' }, '7 days'))),
            h('tbody', null, top.map(row => h('tr', { 'data-item': row.name, onclick: event => event.target.closest('button') || openDetail(row.name) },
              h('td', null, h('div', { class: 'item' }, cell(row.name, { qty: row.qty }), h('button', { type: 'button', class: `linkish name-${row.item.rarity}`, onclick: () => openDetail(row.name) }, row.item.title))),
              h('td', { class: 'r quiet wide-only' }, money(row.item.price)), h('td', { class: 'r num' }, money(row.worth)), h('td', { class: 'r' }, trendText(row.item)))))))),
      h('div', { class: 'stackup' },
        h('section', { class: 'panel' },
          h('div', { class: 'head' }, h('h2', null, 'Unique collection'), h('a', { href: link({ view: 'uniques' }) }, 'Open')),
          app.collection.length ? [
            h('p', null, h('span', { class: 'num' }, `${owned.length} of ${app.collection.length}`), ' found'),
            h('div', { class: 'progress' }, h('i', { vars: { '--part': percent(owned.length / app.collection.length) } })),
            row('Most recent', pick((a, b) => b.since - a.since).map(slot => slot.name)),
            row('Most expensive', pick((a, b) => price(b) - price(a)).map(slot => slot.name)),
            row('Cheapest missing', easy.map(entry => entry.full)),
          ] : h('p', { class: 'quiet' }, 'The unique list could not be loaded.')),
        marketPanel(),
        watchPanel(),
        wealth.length > 0 && h('section', { class: 'panel' },
          h('h2', null, 'Where the value is'),
          h('ul', { class: 'bars' }, wealth.map(([group, worth]) => h('li', null,
            h('div', { class: 'line' }, h('span', null, group), h('span', { class: 'num' }, money(worth))),
            h('i', { vars: { '--part': percent(worth / wealth[0][1]) } }))))))),
    !events.length && h('p', null, 'The log is empty.'));
}

function watchPanel() {
  const rows = [...watched].map(id => {
    const held = app.slots.filter(slot => watchId(app.catalog.item(slot.name)) === id);
    const full = held[0]?.name ?? (app.catalog.byName.get(id) ? `${app.catalog.byName.get(id)[0].n} ${app.catalog.byName.get(id)[0].b}` : id);
    return { id, held, full, item: app.catalog.item(full), isNew: held.some(slot => fresh(slot.since)) };
  }).sort((a, b) => b.isNew - a.isNew || b.held.length - a.held.length);
  return h('section', { class: 'panel' }, h('h2', null, 'Watching'),
    rows.length ? h('table', { class: 'rows' }, h('tbody', null, rows.map(row => h('tr', null,
      h('td', null, h('div', { class: 'item' }, cell(row.full, { isNew: row.isNew }), h('div', null, h('button', { type: 'button', class: 'linkish', onclick: () => openDetail(row.full) }, row.id),
        row.item.price !== null && h('small', null, money(row.item.price), ' ', trendText(row.item))))),
      h('td', { class: `r ${row.held.length ? 'up' : 'quiet'}` }, row.held.length ? `${row.isNew ? 'Just arrived: ' : ''}${[...new Set(row.held.map(slot => slot.tab))].join(', ')}` : 'Not yet')))))
      : h('p', { class: 'quiet' }, 'Open any item and choose “Watch for this”. It will be listed here, and you’ll see when a guildmate drops one in. Only you see your list.'));
}

// One layer of the chart for each member, in the order their colors were checked side by side.
function worthLayers(points) {
  const order = [...new Set(app.events.map(event => event.who))];
  const shown = order.slice(0, memberColors.length);
  const rest = order.slice(memberColors.length);
  const layer = (label, color, ...who) => ({ label, color, worth: point => {
    const sum = who.reduce((total, name) => total + (point.parts.get(name) ?? 0), 0);
    // Rounding leaves specks behind when a share runs out.
    return sum > 1e-6 ? sum : 0;
  } });
  return [layer('Before the log', '#6b6252', ''), ...shown.map((who, index) => layer(shortName(who), memberColors[index], who)), layer('Others', '#a39a86', ...rest)]
    .filter(item => points.some(item.worth));
}

// The worth over a period: what it was at the start, every change, and the end.
function pointsIn([from, to]) {
  const { series } = app;
  const now = Math.max(Date.now(), series.at(-1).time + 1);
  const end = Math.min(to, now);
  const before = series.findLast(point => point.time < from);
  const inside = series.filter(point => point.time >= from && point.time < end);
  const points = [...(before && from < end ? [{ ...before, time: from, edge: true }] : []), ...inside];
  return points.length ? [...points, { ...points.at(-1), time: end, edge: true, now: end === now }] : [];
}

function worthChart(points) {
  const layers = worthLayers(points);
  const key = item => h('span', { class: 'key' }, h('i'), item.label);
  const peak = Math.max(...points.map(point => point.worth), 1e-9);
  const unit = peak >= 1 ? 1 : app.catalog.exalted;
  const graph = svg('svg', { role: 'img', 'aria-label': `Stash value from ${day(points[0].time)} to ${points.at(-1).now ? 'now' : day(points.at(-1).time - 1)}, at today’s prices, split by who put it in. It ends at ${moneyText(points.at(-1).worth)}.`, tabindex: 0 });
  const readout = h('output', { hidden: true });
  const box = h('figure', { class: 'chart' }, graph, readout);
  box.style.margin = '0';
  const first = points[0].time;
  const last = points.at(-2).time;
  const now = points.at(-1).time;
  const ending = points.at(-1).now ? 'Now' : `End of ${day(now - 1)}`;
  const height = 240;
  const pad = { left: 66, right: 12, top: 14, bottom: 26 };
  const step = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000].find(size => peak * unit / size <= 4) ?? 10_000;
  const top = Math.ceil(peak * unit / step) * step;
  let x;
  const y = worth => height - pad.bottom - worth * unit / top * (height - pad.top - pad.bottom);

  function draw() {
    const width = box.clientWidth;
    if (!width) return;
    // What the stash holds now gets room to be seen, however recent the last movement.
    const room = width - pad.left - pad.right;
    const tail = Math.max(room * 0.06, 36, room * (now - last) / (now - first || 1));
    x = time => (time > last
      ? width - pad.right - tail * (now - time) / (now - last)
      : pad.left + (time - first) / (last - first || 1) * (room - tail));
    let path = `M${x(first)} ${y(points[0].edge ? points[0].worth : 0)}`;
    for (const point of points) path += `H${x(point.time).toFixed(1)}V${y(point.worth).toFixed(1)}`;
    const text = (at, label, attributes) => Object.assign(svg('text', { ...at, ...attributes }), { textContent: label });
    const parts = [];
    for (let value = 0; value <= top + step / 9; value += step) {
      const level = height - pad.bottom - value / top * (height - pad.top - pad.bottom);
      parts.push(svg('line', { class: 'grid', x1: pad.left, x2: width - pad.right, y1: level, y2: level }), text({ x: pad.left - 8, y: level + 4 }, trim(value), { 'text-anchor': 'end' }));
    }
    // The axis label reads upwards from an upright orb, or from the orb's name if there is no picture.
    const [orbName, word] = orbs[unit === 1 ? 'div' : 'ex'];
    const { icon: picture } = app.catalog.item(orbName);
    const middle = (pad.top + height - pad.bottom) / 2;
    const label = (content, start, anchor = 'start') => text({ x: 14, y: start, transform: `rotate(-90 14 ${start})` }, content, { 'text-anchor': anchor });
    const named = () => label(`${word} at today’s prices`, middle, 'middle');
    if (picture) {
      const caption = label('at today’s prices', middle + 42);
      const image = svg('image', { href: picture, x: -2, y: middle + 46, width: 23, height: 23 }, Object.assign(svg('title', {}), { textContent: word }));
      image.addEventListener('error', () => { image.remove(); caption.replaceWith(named()); }, { once: true });
      parts.push(image, caption);
    } else parts.push(named());
    // Label whole days, or times in a short period, as many as fit, and always the end.
    const fits = Math.max(1, Math.floor(width / 90) - 1);
    const minutes = now - first > 2 * 86_400_000 ? 0 : [5, 15, 30, 60, 120, 180, 240, 360, 720].find(size => (now - first) / 60_000 / size <= fits) ?? 0;
    const ticks = [];
    for (const date = new Date(new Date(first).setHours(0, 0, 0, 0)); date.getTime() < now; minutes ? date.setMinutes(date.getMinutes() + minutes) : date.setDate(date.getDate() + 1)) {
      if (date.getTime() > first) ticks.push(date.getTime());
    }
    const every = Math.ceil(ticks.length / fits);
    const clockText = time => (new Date(time).getHours() + new Date(time).getMinutes() === 0 ? day(time)
      : new Date(time).toLocaleTimeString(undefined, { hour: 'numeric', ...(minutes < 60 && { minute: '2-digit' }) }));
    ticks.filter((time, index) => (minutes || index % every === 0) && x(time) < width - (points.at(-1).now ? 75 : 130) && x(time) > pad.left + 10)
      .forEach(time => parts.push(text({ x: x(time), y: height - 5 }, clockText(time), { 'text-anchor': 'middle' })));
    parts.push(text({ x: width - pad.right, y: height - 5 }, ending, { 'text-anchor': 'end' }));
    const floor = points.map(() => 0);
    for (const item of layers) {
      // Along the top of the layer, then back along the top of the one below it.
      let back = '';
      let edge = '';
      points.forEach((point, index) => {
        const [left, right] = [x(point.time), x(points[index + 1]?.time ?? point.time)].map(value => value.toFixed(1));
        const low = y(floor[index]).toFixed(1);
        floor[index] += item.worth(point);
        edge += `${index ? 'L' : 'M'}${left} ${y(floor[index]).toFixed(1)}H${right}`;
        back = `L${right} ${low}H${left}${back}`;
      });
      parts.push(svg('path', { class: 'layer', d: `${edge}${back}Z`, fill: item.color }));
    }
    parts.push(svg('path', { class: 'line', d: path }));
    graph.setAttribute('viewBox', `0 0 ${width} ${height}`);
    graph.replaceChildren(...parts);
  }

  // Each member's part at the moment pointed at, or now, biggest first. Ties keep today's order.
  const ranked = [...layers].sort((a, b) => b.worth(points.at(-1)) - a.worth(points.at(-1)));
  const legend = h('ul', { class: 'legend' });
  const entry = (item, at) => h('li', { vars: { '--fill': item.color } }, key(item),
    h('span', null, h('span', { class: 'num' }, worth(item.worth(at))), ' ', h('span', { class: 'quiet' }, share(item.worth(at) / (at.worth || 1)))));
  const blocks = new Map(ranked.map(item => [item, entry(item, points.at(-1))]));
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  const drawLegend = at => {
    const order = [...ranked].sort((a, b) => b.worth(at) - a.worth(at)).map(item => blocks.get(item));
    const before = order.map(block => block.getBoundingClientRect());
    for (const [item, block] of blocks) block.replaceChildren(...entry(item, at).childNodes);
    if (order.every((block, index) => block === legend.children[index])) return;
    legend.replaceChildren(...order);
    // Slide the blocks that changed places from where they were.
    if (!calm.matches) order.forEach((block, index) => {
      const after = block.getBoundingClientRect();
      const [left, top] = [before[index].left - after.left, before[index].top - after.top];
      if (before[index].width && (left || top)) block.animate([{ transform: `translate(${left}px, ${top}px)` }, { transform: 'none' }], { duration: 220, easing: 'ease-out' });
    });
  };
  drawLegend(points.at(-1));

  let cursor = points.length - 1;
  function point(index) {
    cursor = Math.max(0, Math.min(points.length - 1, index));
    graph.querySelectorAll('.hair, .dot').forEach(node => node.remove());
    const at = points[cursor];
    graph.append(svg('line', { class: 'hair', x1: x(at.time), x2: x(at.time), y1: pad.top, y2: height - pad.bottom }), svg('circle', { class: 'dot', cx: x(at.time), cy: y(at.worth), r: 5 }));
    readout.replaceChildren(h('b', null, money(at.worth)), moment(at.time));
    drawLegend(at);
    readout.hidden = false;
    const beside = x(at.time) - readout.offsetWidth - 12;
    readout.style.transform = `translate(${Math.max(0, Math.min(box.clientWidth - readout.offsetWidth, beside < 0 ? x(at.time) + 12 : beside))}px, 0)`;
  }
  const leave = () => {
    readout.hidden = true;
    drawLegend(points.at(-1));
    graph.querySelectorAll('.hair, .dot').forEach(node => node.remove());
  };
  graph.addEventListener('pointermove', event => {
    const left = event.clientX - graph.getBoundingClientRect().left;
    const next = points.findIndex(item => x(item.time) > left);
    point(next < 0 ? points.length - 1 : Math.max(0, next - 1));
  });
  graph.addEventListener('pointerleave', leave);
  graph.addEventListener('blur', leave);
  graph.addEventListener('keydown', event => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    point(cursor + (event.key === 'ArrowLeft' ? -1 : 1));
  });
  new ResizeObserver(draw).observe(box);

  const days = new Map(points.filter(item => !item.edge).map(item => [day(item.time), item]));
  return h('div', null, box,
    legend,
    days.size > 0 && h('details', null, h('summary', null, 'Show by day'), h('ul', { class: 'days' }, [...days].reverse().slice(0, 30).map(([name, at]) => {
      const present = layers.filter(item => item.worth(at)).sort((a, b) => b.worth(at) - a.worth(at));
      return h('li', null,
        h('p', null, h('span', null, name), h('span', { class: 'num' }, worth(at.worth))),
        h('div', { class: 'split', 'aria-hidden': 'true' }, present.map(item => h('i', {
          title: `${item.label}, ${share(item.worth(at) / at.worth)}`, vars: { '--fill': item.color, '--part': String(item.worth(at) / at.worth) } }))),
        h('ul', null, present.map(item => entry(item, at))));
    }))));
}

/* ---------- Stash ---------- */

const matcher = query => {
  const words = query.toLowerCase().replaceAll('"', '').split(/\s+/).filter(Boolean);
  return name => {
    if (!words.length) return true;
    const item = app.catalog.item(name);
    const text = `${name} ${item.kind} ${item.group} ${item.mods.join(' ')} ${item.implicit.join(' ')}`.toLowerCase();
    return words.every(word => text.includes(word));
  };
};

const gearGroups = ['Weapons', 'Armour', 'Everything else'];
const classPicker = change => select('Class', ui.role, [['', 'Any class'], ...Object.keys(classWeapons).map(name => [name, name])],
  value => { ui.role = value; store.set('class', value); change(); });
const gearSection = (group, note, ...body) => h('section', { class: 'gear-group' },
  h('div', { class: 'head' }, h('h3', null, group === 'Weapons' ? `${ui.role} weapons` : group), h('p', { class: 'quiet' }, note)), body);

function stash() {
  const tab = app.tabs.find(item => item.name === ui.tab) ?? app.tabs[0];
  if (!tab) return h('section', { class: 'panel' }, 'The stash is empty.');
  const body = h('div');
  const tabs = h('div', { class: 'stash-tabs', role: 'tablist', 'aria-label': 'Stash tabs' });
  const draw = () => body.replaceChildren(tabContents(tab, matcher(ui.stashFilter), draw));
  const fill = () => {
    const matches = matcher(ui.stashFilter);
    tabs.replaceChildren(...app.tabs.map(item => {
      const hits = item.items.filter(slot => matches(slot.name)).length;
      return h('button', { type: 'button', role: 'tab', 'aria-selected': String(item === tab), onclick: () => go({ view: 'stash', tab: item.name }) }, item.name, ui.stashFilter.trim() && ` (${hits})`);
    }));
    draw();
  };
  const search = h('input', { id: 'stash-filter', type: 'search', value: ui.stashFilter, placeholder: 'Highlight: a name, boots, cold resistance…', 'aria-label': 'Highlight items in the stash', oninput: event => { ui.stashFilter = event.target.value; fill(); } });
  fill();
  return h('section', { class: 'panel' }, h('div', { class: 'filters' }, search, h('p', { class: 'quiet' }, 'Also searches the modifiers on uniques')), tabs, h('div', { class: 'well' }, body));
}

function tabContents(tab, matches, refresh) {
  const { catalog } = app;
  const worth = tab.items.reduce((sum, slot) => sum + catalog.value(slot.name, slot.qty), 0);
  const moves = marketMoves(catalog, tab.items, app.events.filter(event => event.tab === tab.name));
  const last = app.events.findLast(event => event.tab === tab.name);
  const summary = h('div', { class: 'head' }, h('h2', null, tab.name), h('p', { class: 'quiet' },
    plural(tab.items.length, 'stack'), worth > 0 && [', worth ', money(worth)], swung(moves) && [' ', h('span', { title: 'What changing prices did to this tab in 7 days' }, swing(moves), ' in 7 days')], last && `, last used ${ago(last.time)} by ${shortName(last.who)}`));
  const slotCell = (slot, extra) => cell(slot.name, { qty: slot.qty, dim: !matches(slot.name), isNew: fresh(slot.touched), ...extra });
  if (!tab.items.length) return h('div', null, summary, h('p', { class: 'quiet' }, 'Nothing here right now.'));

  if (tab.layout.startsWith('grid')) {
    const size = tab.layout === 'grid12' ? 12 : 24;
    const grid = h('div', { class: `grid${size === 24 ? ' quad' : ''}`, vars: { '--n': size } }, tab.items.map(slot => {
      const item = catalog.item(slot.name);
      return slotCell(slot, { position: { gridColumn: `${slot.x + 1} / span ${item.w}`, gridRow: `${slot.y + 1} / span ${item.h}` } });
    }));
    return h('div', null, summary, h('div', { class: 'tab-body' }, h('div', { class: 'scroll' }, grid), stockList(tab.items, matches)));
  }
  if (tab.layout === 'uniques') return h('div', null, summary, uniqueShelves(tab, slotCell, refresh));
  const gems = tab.layout === 'gems';
  const shelves = new Map();
  for (const slot of tab.items) {
    if (gems && gemInfo(slot.name)) continue;
    const item = catalog.item(slot.name);
    shelves.set(item.group, [...shelves.get(item.group) ?? [], slot]);
  }
  const total = list => list.reduce((sum, slot) => sum + catalog.value(slot.name, slot.qty), 0);
  return h('div', null, summary, gems && gemShelves(tab.items, name => !matches(name)), h('div', { class: 'shelves' }, [...shelves].sort((a, b) => total(b[1]) - total(a[1])).map(([shelf, list]) => h('div', { class: 'shelf' },
    h('h3', null, shelf, h('span', null, total(list) ? money(total(list)) : '')),
    h('div', { class: 'tiles' }, list.sort((a, b) => a.x - b.x).map(slot => {
      const item = catalog.item(slot.name);
      return h('div', { class: 'tile' }, slotCell(slot), h('span', { class: `name-${item.rarity}`, 'data-item': slot.name }, item.title), item.price !== null && h('small', null, money(item.price * slot.qty), mover(item)));
    }))))));
}

// The unique tab: the same class, type and order choices as the unique collection.
function uniqueShelves(tab, slotCell, refresh) {
  const { catalog } = app;
  const all = tab.items.map(slot => ({ slot, item: catalog.item(slot.name) }));
  const suited = all.filter(({ item }) => suits(ui.role, item.kind));
  const kinds = [...new Set(suited.map(({ item }) => item.kind))].sort();
  if (!kinds.includes(ui.stashKind)) ui.stashKind = '';
  const value = ({ slot, item }) => (item.price ?? 0) * slot.qty;
  const sorts = { dear: (a, b) => value(b) - value(a), price: (a, b) => (a.item.price ?? Infinity) - (b.item.price ?? Infinity) || 0, level: (a, b) => a.item.level - b.item.level, name: (a, b) => a.item.title.localeCompare(b.item.title), newest: (a, b) => b.slot.since - a.slot.since };
  const list = suited.filter(({ item }) => !ui.stashKind || item.kind === ui.stashKind).sort(sorts[ui.stashSort]);
  const hidden = all.length - suited.length;
  const total = part => part.reduce((sum, entry) => sum + value(entry), 0);
  const tile = ({ slot, item }) => h('div', { class: 'tile tall' }, slotCell(slot), h('span', { class: `name-${item.rarity}`, 'data-item': slot.name }, item.title),
    item.price !== null && h('small', null, money(item.price * slot.qty), mover(item)));
  // Shelves follow the chosen order too: by total worth, or the one with the first item leads.
  const shelves = part => h('div', { class: 'shelves' }, [...Map.groupBy(part, ({ item }) => item.kind)].sort((a, b) => (ui.stashSort === 'dear' ? total(b[1]) - total(a[1]) : 0)).map(([kind, shelf]) => {
    return h('div', { class: 'shelf' }, h('h3', null, kind, h('span', null, total(shelf) ? money(total(shelf)) : '')), h('div', { class: 'tiles' }, shelf.map(tile)));
  }));
  return [
    h('div', { class: 'filters' },
      classPicker(refresh),
      select('Type', ui.stashKind, [['', 'All types'], ...kinds.map(kind => [kind, `${kind} (${all.filter(({ item }) => item.kind === kind).length})`])], kind => { ui.stashKind = kind; refresh(); }),
      select('Sort by', ui.stashSort, [['dear', 'Most valuable'], ['price', 'Cheapest'], ['level', 'Level'], ['name', 'Name'], ['newest', 'Newest']], order => { ui.stashSort = order; refresh(); }),
      hidden > 0 && h('p', { class: 'quiet' }, `${plural(hidden, 'weapon')} for other classes hidden`)),
    classWeapons[ui.role] ? gearGroups.map(group => {
      const part = list.filter(({ item }) => gearGroup(item.kind) === group);
      return part.length > 0 && gearSection(group, [plural(part.length, 'unique'), total(part) > 0 && [', worth ', money(total(part))]], shelves(part));
    }) : shelves(list),
    !list.length && h('p', null, 'Nothing here.'),
  ];
}

function stockList(items, matches) {
  const totals = new Map();
  for (const slot of items) if (matches(slot.name)) totals.set(slot.name, (totals.get(slot.name) ?? 0) + slot.qty);
  const rows = [...totals].sort((a, b) => app.catalog.value(...b) - app.catalog.value(...a));
  return h('div', null, h('h3', null, 'In this tab'), h('table', { class: 'rows' }, h('tbody', null, rows.map(([name, qty]) => h('tr', null,
    h('td', { class: 'r num' }, count(qty)),
    h('td', null, h('button', { type: 'button', class: `linkish name-${app.catalog.item(name).rarity}`, 'data-item': name, onclick: () => openDetail(name) }, name)),
    h('td', { class: 'r quiet' }, app.catalog.item(name).price === null ? '' : money(app.catalog.value(name, qty))))))));
}

function gemShelves(items, dim, best = {}) {
  const kinds = { Skill: new Map(), Spirit: new Map(), Support: new Map() };
  for (const slot of items) {
    const gem = gemInfo(slot.name);
    if (gem) kinds[gem.kind].set(gem.level, (kinds[gem.kind].get(gem.level) ?? 0) + slot.qty);
  }
  const most = Math.max(...Object.values(kinds).flatMap(levels => [...levels.values()]), 1);
  return Object.entries(kinds).filter(([, levels]) => levels.size).map(([kind, levels]) => h('div', { class: 'shelf' },
    h('h3', null, `Uncut ${kind.toLowerCase()} gems`, h('span', null, count([...levels.values()].reduce((a, b) => a + b, 0)))),
    h('div', { class: 'gemrow' }, [...levels].sort((a, b) => b[0] - a[0]).map(([level, qty]) => {
      const name = `Uncut ${kind} Gem (Level ${level})`;
      return h('button', { type: 'button', class: `gemtile${dim(name) ? ' dim' : ''}${best[kind] === level ? ' best' : ''}`, 'data-item': name, 'aria-label': `${name}, ${qty} in the stash`, vars: { '--heat': percent(qty / most) }, onclick: () => openDetail(name) },
        h('b', null, level), h('span', null, `×${qty}`), app.catalog.item(name).price !== null && h('small', null, money(app.catalog.item(name).price)));
    }))));
}

/* ---------- Uniques ---------- */

function uniques() {
  const all = app.collection;
  if (!all.length) return h('section', { class: 'panel' }, h('h2', null, 'Unique collection'), h('p', null, 'The unique list could not be loaded. Try again later.'));
  const owned = all.filter(entry => entry.held.length);
  const suited = all.filter(entry => suits(ui.role, entry.kind));
  const kinds = [...new Set(suited.map(entry => entry.kind))].sort();
  if (!kinds.includes(ui.kind)) ui.kind = '';
  const sorts = { price: (a, b) => a.price - b.price, dear: (a, b) => b.price - a.price, level: (a, b) => a.level - b.level, name: (a, b) => a.name.localeCompare(b.name), newest: (a, b) => (b.held[0]?.since ?? 0) - (a.held[0]?.since ?? 0) };
  const scope = suited.filter(entry => !ui.kind || entry.kind === ui.kind);
  const list = scope.filter(entry => ui.show === 'all' || (ui.show === 'owned') === Boolean(entry.held.length)).sort(sorts[ui.sort]);
  // With a class chosen its weapons come first, then the armour.
  if (classWeapons[ui.role]) list.sort((a, b) => gearGroups.indexOf(gearGroup(a.kind)) - gearGroups.indexOf(gearGroup(b.kind)));
  const shown = list.slice(0, ui.limit);
  const tile = entry => h('div', { class: `tile tall${entry.held.length ? '' : ' missing'}` },
    cell(entry.held[0]?.name ?? entry.full, { qty: entry.held.length, isNew: entry.held.some(slot => fresh(slot.since)) }),
    h('span', { class: entry.held.length ? 'name-unique' : '', 'data-item': entry.held[0]?.name ?? entry.full }, entry.name),
    entry.held.length ? h('div', { class: 'from' }, giverNames(givers(app.catalog.item(entry.held[0].name)), 2)) : h('small', null, money(entry.price)));
  const section = group => {
    const part = shown.filter(entry => gearGroup(entry.kind) === group);
    const whole = scope.filter(entry => gearGroup(entry.kind) === group);
    return part.length > 0 && gearSection(group, `${whole.filter(entry => entry.held.length).length} of ${whole.length} found`, h('div', { class: 'tiles' }, part.map(tile)));
  };
  const set = (name, value) => { ui[name] = value; ui.limit = 60; render(); };
  const missingCost = scope.filter(entry => !entry.held.length).reduce((sum, entry) => sum + entry.price, 0);
  return h('section', { class: 'panel' },
    h('div', { class: 'head' }, h('h2', null, `${owned.length} of ${all.length} uniques found`), h('p', { class: 'quiet' }, `Counting every unique traded in ${app.catalog.league}`)),
    h('div', { class: 'progress' }, h('i', { vars: { '--part': percent(owned.length / all.length) } })),
    h('div', { class: 'filters' },
      segments('Show', ui.show, [['missing', 'Missing'], ['owned', 'Found'], ['all', 'All']], value => set('show', value)),
      classPicker(() => set('kind', ui.kind)),
      select('Type', ui.kind, [['', 'All types'], ...kinds.map(kind => {
        const part = all.filter(entry => entry.kind === kind);
        return [kind, `${kind} (${part.filter(entry => entry.held.length).length}/${part.length})`];
      })], value => set('kind', value)),
      select('Sort by', ui.sort, [['price', 'Cheapest'], ['dear', 'Most valuable'], ['level', 'Level'], ['name', 'Name'], ['newest', 'Newest find']], value => set('sort', value)),
      ui.show === 'missing' && list.length > 0 && h('button', { type: 'button', onclick: () => copy(list.map(entry => entry.name).join('\n'), `Copied ${plural(list.length, 'name')}.`) }, 'Copy this list')),
    ui.show === 'missing' && h('p', { class: 'quiet' }, `${plural(list.length, 'unique')} to go${ui.kind ? ` in ${ui.kind}` : ''}${ui.role ? ` for a ${ui.role}` : ''}. Buying them all would cost about `, money(missingCost), '.'),
    classWeapons[ui.role] ? gearGroups.map(section) : h('div', { class: 'tiles' }, shown.map(tile)),
    !list.length && h('p', null, 'Nothing here.'),
    list.length > ui.limit && h('p', null, h('button', { type: 'button', onclick: () => { ui.limit += 120; render(); } }, `Show more (${count(list.length - ui.limit)} left)`)));
}

/* ---------- Gear up ---------- */

function gear() {
  const results = h('div', { class: 'view' });
  const fill = () => {
    const level = ui.level;
    const gear = app.slots.map(slot => ({ slot, item: app.catalog.item(slot.name) })).filter(({ item }) => item.rarity === 'unique');
    const usable = gear.filter(({ item }) => item.level <= level);
    const soon = gear.filter(({ item }) => item.level > level && item.level <= level + 8).sort((a, b) => a.item.level - b.item.level);
    const kinds = new Map();
    for (const entry of usable.sort((a, b) => b.item.level - a.item.level)) kinds.set(entry.item.kind, [...kinds.get(entry.item.kind) ?? [], entry]);
    const best = {};
    for (const slot of app.slots) {
      const gem = gemInfo(slot.name);
      if (gem && gem.kind !== 'Support' && gemRequirement(gem.level) <= level) best[gem.kind] = Math.max(best[gem.kind] ?? 0, gem.level);
    }
    const gems = app.slots.filter(slot => gemInfo(slot.name));
    const tile = ({ slot, item }) => h('div', { class: 'tile tall' }, cell(slot.name), h('span', { class: 'name-unique' }, item.title), h('small', null, `Level ${item.level || 1}`));
    results.replaceChildren(
      gems.length ? h('section', { class: 'panel' },
        h('div', { class: 'head' }, h('h2', null, 'Gems'), h('p', { class: 'quiet' }, `At level ${level} you can use skill gems up to level ${bestGemLevel(level)}`)),
        gemShelves(gems, name => { const gem = gemInfo(name); return gem.kind !== 'Support' && gemRequirement(gem.level) > level; }, best)) : '',
      h('section', { class: 'panel' },
        h('div', { class: 'head' }, h('h2', null, `${plural(usable.length, 'unique')} you can wear now`), h('p', { class: 'quiet' }, 'Attribute requirements aren’t checked')),
        usable.length ? h('div', { class: 'shelves' }, [...kinds].map(([kind, list]) => h('div', { class: 'shelf' }, h('h3', null, kind), h('div', { class: 'tiles' }, list.map(tile))))) : h('p', { class: 'quiet' }, 'Nothing at this level yet.')),
      soon.length ? h('section', { class: 'panel' }, h('h2', null, `Coming up by level ${level + 8}`), h('div', { class: 'tiles' }, soon.map(tile))) : '');
  };
  const change = event => {
    const value = Math.round(Number(event.target.value));
    if (!(value >= 1 && value <= 100)) return;
    ui.level = value;
    store.set('level', value);
    for (const input of [range, number]) if (input !== event.target) input.value = value;
    fill();
  };
  const range = h('input', { id: 'level-range', type: 'range', min: 1, max: 100, value: ui.level, 'aria-label': 'Character level', oninput: change });
  const number = h('input', { id: 'level-number', type: 'number', min: 1, max: 100, value: ui.level, 'aria-label': 'Character level', oninput: change });
  fill();
  return h('div', { class: 'view' }, h('section', { class: 'panel' }, h('div', { class: 'level' }, h('span', null, 'My character is level'), range, number)), results);
}

/* ---------- Market watch ---------- */

// One line for an item and what its price did. `last` fills the last column.
function marketRow({ name, qty, item, change }, last, brief = false) {
  const values = [0, ...item.week].filter(change => typeof change === 'number');
  const peak = !brief && !item.shaky && Math.abs(item.trend) >= 10 && (item.trend >= Math.max(...values) - 0.5 ? 'Highest this week' : item.trend <= Math.min(...values) + 0.5 ? 'Lowest this week' : '');
  return h('tr', { 'data-item': name, onclick: event => event.target.closest('button') || openDetail(name) },
    h('td', null, h('div', { class: 'item' }, cell(name, { qty }), h('div', null,
      h('button', { type: 'button', class: `linkish name-${item.rarity}`, onclick: () => openDetail(name) }, item.title), !qty && change !== 0 ? h('small', null, 'Was in the stash') : peak && h('small', null, peak)))),
    !brief && h('td', { class: 'r quiet wide-only' }, money(item.price)),
    h('td', { class: 'r' }, h('div', { class: 'week' }, !brief && spark(item), trendText(item))),
    h('td', { class: 'r num' }, last));
}
const marketHead = last => h('thead', null, h('tr', null, h('th', null, 'Item'), h('th', { class: 'r wide-only' }, 'Each'), h('th', { class: 'r' }, '7 days'), h('th', { class: 'r', title: last === 'Effect' && 'Only for the days it was in the stash' }, last)));
const gainers = rows => rows.filter(row => row.change > 0).sort((a, b) => b.change - a.change);
const losers = rows => rows.filter(row => row.change < 0).sort((a, b) => a.change - b.change);

// The front page shows only what moved the stash the most.
function marketPanel() {
  const { moves } = app;
  if (!swung(moves)) return '';
  const list = (label, rows) => rows.length > 0 && h('tbody', null, h('tr', null, h('th', { colspan: 3, scope: 'rowgroup' }, label)), rows.slice(0, 3).map(row => marketRow(row, net(row.change), true)));
  return h('section', { class: 'panel market-brief' },
    h('div', { class: 'head' }, h('h2', null, 'Market watch'), h('a', { href: link({ view: 'market' }) }, 'Open')),
    h('p', null, 'Prices moved our stash by ', h('span', { class: 'num' }, swing(moves)), ' in 7 days'),
    h('table', { class: 'rows' }, list('Went up', gainers(moves.rows)), list('Went down', losers(moves.rows))));
}

// What each day's prices did, as bars above and below a line.
function dayBars({ days: steps }) {
  const [high, low] = [Math.max(0, ...steps), Math.max(0, ...steps.map(step => -step))];
  const size = step => `${(Math.abs(step) / (high + low || 1) * 8).toFixed(2)}rem`;
  const at = Date.parse(app.market.at);
  return h('ol', { class: 'day-bars', vars: { '--high': size(high), '--low': size(low) } }, steps.map((step, index) => {
    const date = new Date(at - (6 - index) * 86_400_000);
    const label = h('span', null, Math.abs(step) * (app.catalog.exalted ?? 0) >= 0.1 ? amount(step, true)[0] : '0', amount(step, true)[1] === 'ex' && step ? ' ex' : '');
    const bar = h('i', { vars: { '--size': size(step) } });
    return h('li', { class: step < 0 ? 'down' : 'up' },
      h('div', null, step >= 0 && [label, bar]), h('div', null, step < 0 && [bar, label]),
      h('small', null, index === 6 ? 'Today' : date.toLocaleDateString(undefined, { weekday: 'short' }), h('span', { class: 'wide-only' }, index === 6 ? '' : ` ${date.getDate()}`)));
  }));
}

function marketWatch() {
  const { catalog, moves } = app;
  const signedWorth = value => (value ? h('span', { class: value > 0 ? 'up' : 'down' }, money(value, true, true)) : '0');
  if (catalog.exalted === null) return h('section', { class: 'panel' }, h('h2', null, 'Market watch'), h('p', null, 'This needs prices, and they could not be loaded. Try again later.'));
  const [up, down] = [gainers(moves.rows), losers(moves.rows)];
  const exalted = catalog.item('Exalted Orb').trend;
  const best = (title, rows) => h('section', { class: 'panel' }, h('h2', null, title),
    rows.length ? h('table', { class: 'rows' }, marketHead('Effect'), h('tbody', null, rows.slice(0, 5).map(row => marketRow(row, net(row.change))))) : h('p', { class: 'quiet' }, 'Nothing this week.'));

  const held = new Map(moves.rows.map(row => [row.name, row]));
  const everything = [...Object.keys(app.market.items), ...app.market.uniques.map(unique => `${unique.n} ${unique.b}`)]
    .map(name => held.get(name) ?? { name, qty: 0, item: catalog.item(name), worth: 0, change: 0 });
  const views = {
    stash: ['In our stash', () => moves.rows.filter(row => row.worth > 0)],
    // Cheap or rarely traded things jump around all day and would fill the list.
    all: ['Whole market', () => everything.filter(({ item }) => !item.shaky && item.price * catalog.exalted >= 1)],
    watching: ['My watch list', () => everything.filter(({ item }) => watched.has(watchId(item)))],
  };
  const results = h('div');
  const controls = h('div', { class: 'filters' });
  const fill = () => {
    const ours = ui.market === 'stash';
    if (!ours && ui.marketSort === 'effect') ui.marketSort = 'rise';
    const all = views[ui.market][1]();
    const groups = [...new Set(all.map(({ item }) => item.group))].sort();
    if (!groups.includes(ui.marketType)) ui.marketType = '';
    const trend = item => (item.shaky ? 0 : item.trend ?? 0);
    const sorts = {
      effect: ['Effect on our stash', (a, b) => Math.abs(b.change) - Math.abs(a.change) || b.worth - a.worth],
      rise: ['Biggest rise', (a, b) => trend(b.item) - trend(a.item)], fall: ['Biggest fall', (a, b) => trend(a.item) - trend(b.item)],
      dear: ours ? ['Most valuable', (a, b) => b.worth - a.worth] : ['Most expensive', (a, b) => b.item.price - a.item.price],
    };
    if (!ours) delete sorts.effect;
    const rows = all.filter(({ item }) => !ui.marketType || item.group === ui.marketType).sort(sorts[ui.marketSort][1]);
    const set = (name, value) => { ui[name] = value; ui.marketLimit = 25; fill(); };
    controls.replaceChildren(segments('Show', ui.market, Object.entries(views).map(([id, [label]]) => [id, label]), value => { ui.marketSort = value === 'stash' ? 'effect' : 'rise'; set('market', value); }),
      select('Type', ui.marketType, [['', 'Everything'], ...groups.map(group => [group, group])], value => set('marketType', value)),
      select('Sort by', ui.marketSort, Object.entries(sorts).map(([id, [label]]) => [id, label]), value => set('marketSort', value)));
    results.replaceChildren(ui.market === 'all' ? h('p', { class: 'quiet' }, 'Without things that are rarely traded or cost less than 1 exalted.') : '', rows.length ? h('table', { class: 'rows' }, marketHead(ours ? 'Effect' : 'We have'),
      h('tbody', null, rows.slice(0, ui.marketLimit).map(row => marketRow(row, ours ? (!row.solid ? h('span', { class: 'quiet', title: 'Too rough to count' }, '–') : net(row.change)) : row.qty ? `×${count(row.qty)}` : h('span', { class: 'quiet' }, '–')))))
      : h('p', { class: 'quiet' }, ui.market === 'watching' ? 'Open any item and choose “Watch for this” to follow its price here.' : 'Nothing to show.'),
      rows.length > ui.marketLimit ? h('button', { type: 'button', class: 'more', onclick: () => { ui.marketLimit += 50; fill(); } }, `See more (${count(rows.length - ui.marketLimit)} left)`) : '');
  };
  fill();

  return h('div', { class: 'view' },
    h('section', { class: 'panel hero market' },
      h('div', null, h('h2', null, 'Prices moved our stash by'),
        h('p', { class: `figure ${swung(moves) ? (moves.change > 0 ? 'up' : 'down') : ''}` }, swung(moves) ? money(moves.change, true, true) : '0'),
        h('p', { class: 'quiet' }, 'in 7 days, while each item was in it'),
        h('dl', null,
          h('dt', null, 'A week ago'), h('dd', null, moves.before ? money(moves.before, false, true) : '0'),
          h('dt', null, 'From items'), h('dd', null, signedWorth(moves.flow)),
          h('dt', null, 'From prices'), h('dd', null, swung(moves) ? swing(moves) : '0'),
          h('dt', null, 'Now'), h('dd', null, money(moves.now, false, true)),
          h('dt', null, 'Exchange rate'), h('dd', { class: 'rate' }, h('span', { class: 'money' }, '1', orb('div')), ' = ', h('span', { class: 'money' }, count(Math.round(catalog.exalted)), orb('ex')), ' ',
            exalted !== null && trendText({ trend: (1 / (1 + exalted / 100) - 1) * 100 })))),
      h('div', null, h('p', { class: 'quiet' }, 'Day by day'), dayBars(moves))),
    h('div', { class: 'halves' }, best('Helped us the most', up), best('Cost us the most', down)),
    h('section', { class: 'panel' }, h('div', { class: 'head' }, h('h2', null, 'All prices'), controls), results),
    h('p', { class: 'quiet' }, 'An item only counts for the days it was in the stash. Changes are measured in divines, so when nearly everything falls, it is the divine that got stronger.',
      moves.left > 0 && ` ${plural(moves.left, 'item')} in the stash ${moves.left === 1 ? 'is' : 'are'} left out of the totals, because ${moves.left === 1 ? 'it is' : 'they are'} rarely traded or the price jumped too suddenly to trust.`));
}

/* ---------- Activity ---------- */

function activity() {
  const list = h('div');
  const fill = () => {
    const matches = matcher(ui.feedFilter);
    const chosen = sessions(app.events.filter(event => (!ui.who || event.who === ui.who) && (!ui.where || event.tab === ui.where) && matches(event.name)))
      .filter(session => !ui.direction || [...session.net.values()].some(delta => (ui.direction === 'in' ? delta > 0 : delta < 0)));
    list.replaceChildren(...chosen.slice(0, ui.feedLimit).map(session => haul(session, { max: 24 })),
      chosen.length ? '' : h('p', { class: 'quiet' }, 'No movements match.'),
      chosen.length > ui.feedLimit ? h('button', { type: 'button', onclick: () => { ui.feedLimit += 40; fill(); } }, `Show more (${count(chosen.length - ui.feedLimit)} left)`) : '');
  };
  const set = (name, value) => { ui[name] = value; fill(); };
  const direction = h('div');
  const drawDirection = () => direction.replaceChildren(segments('Direction', ui.direction, [['', 'Both'], ['in', 'Added'], ['out', 'Taken']], value => { set('direction', value); drawDirection(); }));
  drawDirection();
  fill();
  return h('section', { class: 'panel' },
    h('div', { class: 'head' }, h('h2', null, 'Activity'), h('p', { class: 'quiet' }, 'Grouped by visit. Items that were only moved around are left out of the totals.')),
    h('div', { class: 'filters' },
      h('input', { id: 'feed-filter', type: 'search', value: ui.feedFilter, placeholder: 'Filter by item', 'aria-label': 'Filter activity by item', oninput: event => set('feedFilter', event.target.value) }),
      select('Member', ui.who, [['', 'Everyone'], ...app.members.map(member => [member.who, shortName(member.who)])], value => set('who', value)),
      select('Tab', ui.where, [['', 'All tabs'], ...app.tabs.map(tab => [tab.name, tab.name])], value => set('where', value)), direction), list);
}

/* ---------- Contributions ---------- */

const periods = { all: ['All time', Infinity], month: ['30 days', 30], week: ['7 days', 7], last: ['Last'], custom: ['Dates'] };
// The local date as a date field writes it: 2026-12-31.
const dateText = time => {
  const date = new Date(time);
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(part => String(part).padStart(2, '0')).join('-');
};

// Start and end of the chosen period. Both custom days count in full, and an empty one leaves that side open.
function periodRange(span) {
  if (span.period === 'last') return [Date.now() - (span.days * 24 + span.hours) * 3_600_000, Infinity];
  if (span.period !== 'custom') return [Date.now() - periods[span.period][1] * 86_400_000, Infinity];
  const [from, to] = span.from && span.to ? [span.from, span.to].sort() : [span.from, span.to];
  const end = new Date(`${to}T00:00`);
  end.setDate(end.getDate() + 1);
  return [from ? new Date(`${from}T00:00`).getTime() : -Infinity, to ? end.getTime() : Infinity];
}

// A small button that shows the period and opens a panel to change it. Using a
// row of the panel picks that row. A field being typed in is left alone.
function periodPicker(span, update) {
  const first = dateText(app.events[0]?.time ?? Date.now());
  const today = dateText(Date.now());
  const choose = (period, close) => {
    span.period = period;
    if (period === 'custom' && !span.from && !span.to) [span.from, span.to] = [first, today];
    draw();
    update();
    if (close) fold(false);
  };
  const inputs = {};
  // Both fields count together. Nothing at all in both waits for the other one to be set.
  const useLength = () => {
    const [days, hours] = [inputs.days, inputs.hours].map(input => (input.validity.valid ? input.valueAsNumber : NaN));
    if (!(days + hours > 0)) return;
    Object.assign(span, { days, hours });
    choose('last');
  };
  const length = (name, max) => h('label', null, inputs[name] = h('input', { type: 'number', inputmode: 'numeric', min: 0, max, step: 1, oninput: useLength, onchange: ({ target }) => {
    if (target.validity.valid && target.value) return;
    target.value = target.validity.valid ? 0 : span[name];
    useLength();
  } }), name);
  const date = (name, label) => h('label', null, label, inputs[name] = h('input', { type: 'date', min: first, max: today, onchange: event => {
    if (!event.target.validity.valid) return;
    span[name] = event.target.value;
    choose('custom');
  } }));
  const option = (id, close) => h('button', { type: 'button', 'data-period': id, onclick: () => choose(id, close) }, periods[id][0]);
  const label = h('span');
  const chip = h('button', { type: 'button', class: 'chip', title: 'Change the period', onclick: () => fold(!box.classList.contains('open')) }, icon('calendar'), label, icon('down'));
  const panel = h('div', { class: 'period-panel', role: 'group', 'aria-label': 'Period' },
    h('div', { class: 'presets' }, option('all', true), option('month', true), option('week', true)),
    h('div', null, option('last'), length('days', 3650), length('hours', 23)),
    h('div', null, option('custom'), h('div', { class: 'dates' }, date('from', 'from'), date('to', 'to'))));
  const box = h('div', { class: 'period' }, chip, panel);
  function fold(open) {
    box.classList.toggle('open', open);
    chip.setAttribute('aria-expanded', String(open));
    if (open) return place();
    if (panel.contains(document.activeElement)) chip.focus({ preventScroll: true });
    draw();
  }
  // Keeps the open panel on the screen, whichever side the button is on and however wide it gets.
  function place() {
    panel.style.left = '0';
    const { left, width } = panel.getBoundingClientRect();
    const { right } = chip.getBoundingClientRect();
    const fits = left + width <= document.documentElement.clientWidth - 8;
    panel.style.left = `${Math.max(8, fits ? left : right - width) - left}px`;
  }
  function draw() {
    label.textContent = periodText(span, day);
    if (box.classList.contains('open')) place();
    for (const button of panel.querySelectorAll('[data-period]')) button.setAttribute('aria-pressed', String(button.dataset.period === span.period));
    for (const [name, input] of Object.entries(inputs)) if (input !== document.activeElement) input.value = span[name];
  }
  fold(false);
  box.draw = draw;
  box.fold = fold;
  return box;
}
// A click elsewhere or Escape closes the panel.
document.addEventListener('pointerdown', event => {
  for (const box of document.querySelectorAll('.period.open')) if (!box.contains(event.target)) box.fold(false);
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') for (const box of document.querySelectorAll('.period.open')) box.fold(false);
});

// The chosen kind of item applies to the front page and the full breakdown alike.
function typePicker(update) {
  const groups = [...new Set(app.events.map(event => app.catalog.item(event.name).group))].sort();
  return select('Type', ui.money, [['', 'Everything'], ...groups.map(group => [group, group])], value => { ui.money = value; update(); });
}

function contributionRows() {
  const [from, to] = periodRange(spans.contributions);
  return contributions(sessions(app.events.filter(event => event.time >= from && event.time < to)), app.catalog.value,
    name => !ui.money || app.catalog.item(name).group === ui.money)
    .filter(row => row.added.size || row.taken.size);
}

// "under 0.1" would be misleading when nothing moved at all.
const worth = value => (value ? money(value) : '0');
const net = value => h('span', { class: value > 0 ? 'up' : value < 0 ? 'down' : 'quiet' }, value ? money(value, true) : '0');
// Two bars for a member, on one scale so that they can be compared. A full bar
// is everything the whole guild put in, or took out if that was more.
function flows(row, rows, takenLabel) {
  const [added, taken] = ['in', 'out'].map(side => rows.reduce((sum, other) => sum + other[side], 0));
  const full = Math.max(added, taken) || 1;
  const bar = (label, value, color) => h('div', { class: 'flow', title: `Worth ${share(value / full)} of everything the guild ${taken > added ? 'took out' : 'put in'}` },
    h('span', null, label), h('i', { vars: { '--part': value ? `max(3px, ${percent(value / full)})` : '0', '--fill': color } }), h('span', { class: 'num' }, worth(value)));
  return [bar('Put in', row.in, 'var(--up)'), bar(takenLabel, row.out, 'var(--down)')];
}

// A stack of 10 counts as 10 items.
const pieceCount = items => [...items.values()].reduce((sum, delta) => sum + Math.abs(delta), 0);
const pieces = row => {
  const [added, taken] = [pieceCount(row.added), pieceCount(row.taken)];
  return h('div', { class: 'flow pieces' }, h('span', null, 'Items'), h('span', { class: 'num' },
    added > 0 && moved(added), added > 0 && taken > 0 && ' ', taken > 0 && moved(-taken)));
};

function periodText(span, date = time => new Date(time).toLocaleDateString(undefined, { dateStyle: 'medium' })) {
  if (span.period === 'last') return `Last ${[span.days && plural(span.days, 'day'), span.hours && plural(span.hours, 'hour')].filter(Boolean).join(' ')}`;
  if (span.period !== 'custom') return span.period === 'all' ? 'All time' : `Last ${periods[span.period][0]}`;
  const [from, to] = periodRange(span);
  const [first, last] = [Number.isFinite(from) && date(from), Number.isFinite(to) && date(to - 1)];
  if (first && last) return first === last ? first : `${first} to ${last}`;
  return first ? `Since ${first}` : last ? `Until ${last}` : 'All time';
}

// Everything one member put in and took out, one line for each kind of item.
function openBreakdown(row, group = '') {
  hideTip();
  const { catalog } = app;
  // Every bar is measured against the biggest line in either list, so they can all be compared.
  const most = Math.max(...[...row.added, ...row.taken].map(([name, delta]) => Math.abs(catalog.value(name, delta))), 1e-9);
  const part = (label, items, total, color) => items.size > 0 && h('tbody', null,
    h('tr', { class: 'sum' }, h('th', { scope: 'rowgroup' }, label), h('td', { class: 'r num' }, `×${count(pieceCount(items))}`), h('td'), h('td', { class: 'r num' }, catalog.exalted !== null && worth(total))),
    [...items].map(([name, delta]) => ({ name, delta, item: catalog.item(name), qty: Math.abs(delta), worth: Math.abs(catalog.value(name, delta)) }))
      .sort((a, b) => b.worth - a.worth || b.qty - a.qty)
      .map(({ name, delta, item, qty, worth: value }) => h('tr', null,
        h('td', null, h('button', { type: 'button', class: 'linkish item', onclick: () => openDetail(name) },
          h('span', { class: `cell ${item.rarity}`, 'data-item': name, 'data-delta': String(delta) }, picture(item)),
          h('span', null, h('span', { class: `name-${item.rarity}`, 'data-item': name, 'data-delta': String(delta) }, item.title), item.base && h('small', null, item.base),
            value > 0 && h('i', { class: 'share', title: `${trim(value / total * 100)}% of everything ${label.toLowerCase()}`, vars: { '--part': percent(value / most), '--fill': color } })))),
        h('td', { class: 'r' }, `×${count(qty)}`),
        item.price === null ? h('td', { class: 'r quiet', colspan: 2 }, 'no known price')
          : [h('td', { class: 'r quiet' }, money(item.price)), h('td', { class: 'r num' }, money(value))])));
  const dialog = $('breakdown');
  dialog.replaceChildren(closeButton(dialog),
    h('header', null, h('h2', null, person(row.who)),
      h('p', { class: 'quiet' }, [periodText(spans.contributions), group, catalog.exalted === null ? 'prices could not be loaded' : 'at today’s prices'].filter(Boolean).join(', '))),
    h('div', { class: 'body' }, h('table', { class: 'rows' },
      h('thead', null, h('tr', null, h('th', null, 'Item'), h('th', { class: 'r' }, 'Amount'), h('th', { class: 'r' }, 'Each'), h('th', { class: 'r' }, 'Total'))),
      part('Put in', row.added, row.in, 'var(--up)'), part('Taken out', row.taken, row.out, 'var(--down)'),
      catalog.exalted !== null && h('tfoot', null, h('tr', { class: 'sum' }, h('th', { colspan: 3 }, 'Difference'), h('td', { class: 'r num' }, net(row.in - row.out)))))));
  dialog.showModal();
  dialog.scrollTop = 0;
}
const breakdownButton = (row, group) => h('div', { class: 'actions' },
  h('button', { type: 'button', 'aria-label': `Item breakdown for ${shortName(row.who)}`, onclick: () => openBreakdown(row, group) }, icon('list'), 'Item breakdown'));

// The front page's row of banners, one for each member, best first.
function honours() {
  const { catalog, members } = app;
  if (!members.length) return null;
  const priced = catalog.exalted !== null;
  const results = h('div');
  const place = index => ['Top contributor', '2nd', '3rd'][index] ?? `${index + 1}th`;
  const fill = () => {
    const rows = contributionRows();
    results.replaceChildren(rows.length ? h('div', { class: 'banners' }, rows.slice(0, 8).map((row, index) => {
      const member = members.find(item => item.who === row.who);
      const best = [...row.added.keys()].sort((a, b) => catalog.value(b, row.added.get(b)) - catalog.value(a, row.added.get(a))).slice(0, 3);
      return h('article', { class: `banner${priced && !index && row.in > row.out ? ' first' : ''}`, vars: { '--hue': member.color } },
        crest(row.who),
        h('button', { type: 'button', class: 'linkish', title: `See what ${shortName(row.who)} moved`, onclick: () => { ui.who = row.who; go({ view: 'activity' }); } }, shortName(row.who), row.who === me && ' (you)'),
        priced && [
          h('p', { class: 'place' }, index || row.in > row.out ? place(index) : ''),
          h('p', { class: 'net' }, net(row.in - row.out)),
          flows(row, rows, 'Taken'),
        ],
        best.length > 0 && h('div', { class: 'gifts' }, h('p', { class: 'quiet' }, best.length > 1 ? 'Best gifts' : 'Best gift'),
          h('div', { class: 'cells' }, best.map(name => cell(name, { qty: row.added.get(name), change: true })))),
        breakdownButton(row, ui.money),
        h('small', null, `Last here ${ago(member.last)}`));
    })) : h('p', { class: 'quiet' }, ui.money ? 'Nothing like that moved in this period.' : 'Nobody moved anything in this period.'),
    rows.length > 8 ? h('p', { class: 'quiet' }, `${plural(rows.length - 8, 'more member')} in the full breakdown`) : '');
  };
  fill();
  return h('section', { class: 'panel honours' },
    h('div', { class: 'head' }, h('h2', null, 'Guild contributions'),
      h('div', { class: 'filters' }, periodPicker(spans.contributions, fill), typePicker(fill),
        select('I am', me, [['', 'choose yourself'], ...members.map(member => [member.who, shortName(member.who)])], value => { me = value; store.set('me', value); render(); }),
        h('a', { href: link({ view: 'contributions' }) }, 'Full breakdown'))),
    results);
}

function contributionsView() {
  const { catalog } = app;
  if (catalog.exalted === null) return h('section', { class: 'panel' }, h('h2', null, 'Contributions'), h('p', null, 'This needs prices, and they could not be loaded. Try again later.'));
  const totals = h('dl', { class: 'totals' });
  const results = h('div', { class: 'view' });
  const unpriced = items => {
    const total = [...items].reduce((sum, [name, delta]) => sum + (catalog.item(name).price === null ? Math.abs(delta) : 0), 0);
    return total > 0 && ` (${count(total)} not counted, no known price)`;
  };
  const list = (label, items) => items.size > 0 && h('div', null, h('p', { class: 'quiet' }, label, unpriced(items)),
    strip([...items].map(([name, delta]) => ({ name, delta })).sort((a, b) => Math.abs(catalog.value(b.name, b.delta)) - Math.abs(catalog.value(a.name, a.delta))), 16));

  const fill = () => {
    const rows = contributionRows();
    const sum = side => rows.reduce((total, row) => total + row[side], 0);
    totals.replaceChildren(
      h('div', null, h('dt', null, 'Put in'), h('dd', null, worth(sum('in')))),
      h('div', null, h('dt', null, 'Taken out'), h('dd', null, worth(sum('out')))),
      h('div', null, h('dt', null, 'Difference'), h('dd', null, net(sum('in') - sum('out')))));
    results.replaceChildren(...rows.map(row => h('section', { class: 'panel member' },
      h('div', { class: 'head' }, h('h3', null, person(row.who)),
        h('p', null, h('span', { class: 'num' }, net(row.in - row.out)), h('span', { class: 'quiet' }, ` over ${plural(row.visits, 'visit')}`))),
      flows(row, rows, 'Taken out'), pieces(row), breakdownButton(row, ui.money),
      list('Items put in', row.added), list('Items taken out', row.taken))),
    rows.length ? '' : h('section', { class: 'panel' }, 'Nothing like that moved in this period.'));
  };
  fill();

  return h('div', { class: 'view' },
    h('section', { class: 'panel' },
      h('div', { class: 'head' }, h('h2', null, 'Contributions'), h('p', { class: 'quiet' }, 'At today’s prices. Items without a price count as nothing.')),
      h('div', { class: 'filters' }, periodPicker(spans.contributions, fill), typePicker(fill)),
      totals),
    results,
    h('p', { class: 'quiet' }, 'Taking something out and putting it back never counts, no matter how long it took, and neither does taking back what you put in. If someone else takes your item, you keep the credit and they get the minus.'));
}

/* ---------- Finder ---------- */

const find = $('find');
const found = $('found');
let picked = -1;

const finder = document.querySelector('.finder');
const finderButton = $('find-open');

function foldFinder(open) {
  finder.classList.toggle('open', open);
  finderButton.setAttribute('aria-expanded', String(open));
  finderButton.setAttribute('aria-label', open ? 'Close search' : 'Find an item');
  finderButton.replaceChildren(icon(open ? 'close' : 'search'));
  if (open) find.focus();
  else {
    find.value = '';
    closeFinder();
  }
}
finderButton.addEventListener('click', () => foldFinder(!finder.classList.contains('open')));
foldFinder(false);

function closeFinder() {
  found.hidden = true;
  find.setAttribute('aria-expanded', 'false');
  find.removeAttribute('aria-activedescendant');
}

function search(query, verdict) {
  picked = -1;
  const words = query.trim();
  if (!words) return closeFinder();
  const matches = matcher(words);
  const starts = name => (name.toLowerCase().startsWith(words.toLowerCase()) ? 0 : 1);
  const stock = new Map();
  for (const slot of app.slots) {
    if (!matches(slot.name)) continue;
    const row = stock.get(slot.name) ?? { qty: 0, tabs: new Set() };
    row.qty += slot.qty;
    row.tabs.add(slot.tab);
    stock.set(slot.name, row);
  }
  const held = [...stock].sort((a, b) => starts(a[0]) - starts(b[0]) || app.catalog.value(...[b[0], b[1].qty]) - app.catalog.value(...[a[0], a[1].qty])).slice(0, 25);
  const lower = words.toLowerCase();
  const missing = app.collection.filter(entry => !entry.held.length && entry.full.toLowerCase().includes(lower)).sort((a, b) => starts(a.full) - starts(b.full)).slice(0, 8);
  const option = (name, note, right) => h('button', { type: 'button', role: 'option', tabindex: -1, 'aria-selected': 'false', onclick: () => { foldFinder(false); openDetail(name); } },
    h('span', { class: `cell mini ${app.catalog.item(name).rarity}` }, picture(app.catalog.item(name))),
    h('span', null, h('span', { class: `name-${app.catalog.item(name).rarity}` }, name), h('small', null, note)), h('span', { class: 'num' }, right));
  const rows = [
    ...held.map(([name, row]) => option(name, `In ${[...row.tabs].join(', ')}`, `×${count(row.qty)}`)),
    ...missing.map(entry => option(entry.full, 'Not in the stash', money(entry.price))),
  ];
  rows.forEach((row, index) => { row.id = `found-${index}`; });
  found.replaceChildren(verdict ? h('div', { class: 'verdict' }, verdict) : '', ...rows, rows.length || verdict ? '' : h('p', null, `The guild has nothing matching “${words}”.`));
  found.hidden = false;
  find.setAttribute('aria-expanded', 'true');
}

// Answers "should I put this in the stash?" for an item copied in the game.
function judge(copied) {
  const entry = app.collection.find(item => item.name === copied.title);
  if (copied.rarity === 'unique') {
    if (copied.unidentified) return 'Identify it first, then copy it again.';
    if (!entry) return `${copied.title} isn’t on the list of traded uniques.`;
    return entry.held.length
      ? [`The guild already has ${entry.name}, from ${giverText(entry.held[0].name)}. It sells for about `, money(entry.price), '.']
      : [`The guild doesn’t have ${entry.name} yet. Put it in the stash. It sells for about `, money(entry.price), '.'];
  }
  const qty = app.slots.filter(slot => slot.name === copied.name).reduce((sum, slot) => sum + slot.qty, 0);
  const { price } = app.catalog.item(copied.name);
  return [qty ? `The guild has ${count(qty)} of these.` : 'The guild has none of these.',
    price !== null && [` Yours ${copied.qty === 1 ? 'is' : 'are'} worth about `, money(price * copied.qty), '.']];
}

function checkCopied(text) {
  const copied = parseCopiedItem(text);
  if (!copied) return false;
  const query = copied.rarity === 'unique' ? copied.title : copied.name;
  foldFinder(true);
  find.value = query;
  search(query, judge(copied));
  return true;
}

find.addEventListener('input', () => search(find.value));
find.addEventListener('focus', () => find.value && found.hidden && search(find.value));
find.addEventListener('keydown', event => {
  const rows = [...found.querySelectorAll('[role=option]')];
  if (event.key === 'Escape') {
    foldFinder(false);
    finderButton.focus();
  }
  else if (event.key === 'Enter') {
    // Without this, the same key press also presses the first button in the dialog.
    event.preventDefault();
    if (!found.hidden) rows[Math.max(0, picked)]?.click();
  }
  else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && rows.length) {
    event.preventDefault();
    picked = (picked + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length;
    rows.forEach((row, index) => row.setAttribute('aria-selected', String(index === picked)));
    rows[picked].scrollIntoView({ block: 'nearest' });
    find.setAttribute('aria-activedescendant', rows[picked].id);
  }
});
const leaveFinder = target => target && finder.classList.contains('open') && !finder.contains(target) && foldFinder(false);
document.addEventListener('pointerdown', event => leaveFinder(event.target));
document.addEventListener('focusin', event => leaveFinder(event.target));
document.addEventListener('paste', event => {
  if (!app.key || document.body.classList.contains('locked')) return;
  if (checkCopied(event.clipboardData.getData('text'))) event.preventDefault();
});
document.addEventListener('keydown', event => {
  if (event.key === '/' && !event.target.matches('input, select, textarea') && !document.querySelector('dialog[open]')) {
    event.preventDefault();
    foldFinder(true);
  }
});

/* ---------- Routing. The hash never reaches the server. ---------- */

const views = { overview, stash, contributions: contributionsView, activity, market: () => other('market', marketWatch), uniques: () => other('uniques', uniques), gear: () => other('gear', gear) };
// The main tabs: a label, the views it holds, and an icon.
const tabs = [['Overview', ['overview']], ['Stash', ['stash'], 'chest'], ['Contributions', ['contributions'], 'chart'],
  ['Activity', ['activity'], 'history'], ['Other', ['market', 'uniques', 'gear']]];

function other(open, view) {
  const inner = [['market', 'Market watch'], ['uniques', 'Uniques'], ['gear', 'Gear up']];
  return h('div', null, h('nav', { class: 'inner-tabs', 'aria-label': 'Other' },
    inner.map(([id, label]) => h('a', { href: link({ view: id }), 'aria-current': id === open && 'page' }, label))), view());
}

const hash = () => new URLSearchParams(location.hash.slice(1));
const link = params => `#${new URLSearchParams(params)}`;
const go = params => {
  if (location.hash === link(params)) route();
  else location.hash = link(params);
};
const currentView = () => (Object.hasOwn(views, hash().get('view')) ? hash().get('view') : 'overview');

function render() {
  if (!app.events.length && !app.log.length) return;
  const view = currentView();
  const nav = document.querySelector('.tabs');
  nav.replaceChildren(...tabs.map(([label, ids, mark]) => h('a', { href: link({ view: ids[0] }), 'aria-current': ids.includes(view) && 'page' }, mark && icon(mark), label)));
  // On a phone the tabs scroll sideways; keep the open one in sight.
  const tab = nav.querySelector('[aria-current]').getBoundingClientRect();
  const row = nav.getBoundingClientRect();
  nav.scrollLeft += tab.left + tab.width / 2 - row.left - row.width / 2;
  const focused = document.activeElement?.id;
  const caret = document.activeElement?.selectionStart;
  $('main').replaceChildren(views[view]());
  if (focused && focused !== 'find' && $(focused) && document.activeElement !== $(focused)) {
    $(focused).focus({ preventScroll: true });
    if (typeof caret === 'number') $(focused).setSelectionRange?.(caret, caret);
  }
  freshness();
}

function route() {
  const params = hash();
  if (params.get('key')) {
    void load(params.get('key'));
    return;
  }
  if (params.has('tab')) ui.tab = params.get('tab');
  if (!app.log.length) return;
  render();
  scrollTo(0, 0);
  hideTip();
}

function freshness() {
  const last = app.events.at(-1)?.time;
  const uploaded = Date.parse(app.market?.stashAt ?? '');
  const age = Date.now() - (uploaded || last);
  $('fresh').classList.toggle('stale', age > 36 * 3_600_000);
  $('fresh').replaceChildren(h('b', null, uploaded ? `Stash read ${ago(uploaded)}` : `Last movement ${ago(last)}`), app.market ? `Prices ${ago(Date.parse(app.market.at))}` : 'Prices unavailable');
  $('fresh').title = `Last movement ${new Date(last).toLocaleString()}`;
}

/* ---------- Loading and live updates ---------- */

async function decrypt(bytes, encoded) {
  if (!/^[A-Za-z\d_-]{43}$/.test(encoded)) throw new Error('That key isn’t complete. It should be 43 characters.');
  const keyBytes = Uint8Array.from(atob(encoded.replace(/-/g, '+').replace(/_/g, '/') + '='), c => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('raw', keyBytes, 'AES-GCM', false, ['decrypt']);
  let gzip;
  try {
    gzip = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, 12) }, key, bytes.slice(12));
  } catch {
    throw new Error('That key doesn’t open this stash. Check it and try again.');
  }
  return new Response(new Blob([gzip]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
}

async function fetchMarket() {
  try {
    const response = await fetch('market.json', { cache: 'no-cache' });
    if (!response.ok) return null;
    const market = await response.json();
    return market?.rates && market.items && market.uniques && market.bases ? market : null;
  } catch {
    return null;
  }
}

async function fetchLog(key) {
  const response = await fetch('stash.csv.gz.enc', { cache: 'no-cache' });
  if (!response.ok) throw new Error('No stash has been published yet.');
  const bytes = new Uint8Array(await response.arrayBuffer());
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)).join();
  if (digest === app.digest && key === app.key) return null;
  return { digest, ...parseStash(await decrypt(bytes, key)) };
}

let attempt = 0;
async function load(key) {
  const current = ++attempt;
  const button = document.querySelector('#unlock button');
  $('status').textContent = 'Opening the stash…';
  button.disabled = true;
  try {
    const [data, market] = await Promise.all([fetchLog(key), app.market ?? fetchMarket()]);
    if (current !== attempt) return;
    app.market = market;
    if (data) Object.assign(app, data, { key });
    const saved = store.set('key', key);
    const params = hash();
    // Keep the key out of the address bar, unless this browser can't remember it.
    if (params.has('key') && saved) {
      params.delete('key');
      history.replaceState(null, '', params.size ? `#${params}` : location.pathname + location.search);
    }
    $('key').value = '';
    recompute();
    trackVisit();
    document.body.classList.remove('locked');
    for (const node of [$('main'), document.querySelector('.tabs'), finder, document.querySelector('.member-tools')]) node.hidden = false;
    if (params.has('tab')) ui.tab = params.get('tab');
    render();
  } catch (error) {
    if (current === attempt) {
      $('status').textContent = error.message;
      if (app.log.length) toast(error.message);
    }
  } finally {
    if (current === attempt) button.disabled = false;
  }
}

let marketChecked = Date.now();
async function refresh() {
  if (!app.key || document.hidden) return;
  const current = attempt;
  try {
    let changed = false;
    const data = await fetchLog(app.key);
    if (current !== attempt) return;
    if (data || Date.now() - marketChecked > MARKET_POLL) {
      marketChecked = Date.now();
      const market = await fetchMarket();
      if (current !== attempt) return;
      if (market && market.at + market.stashAt !== (app.market?.at ?? '') + app.market?.stashAt) {
        app.market = market;
        changed = true;
      }
    }
    if (data) {
      const known = new Set(app.log.map(entry => entry.id));
      const before = app.events.at(-1)?.time ?? 0;
      if (app.since === null) app.since = before;
      Object.assign(app, data);
      recompute();
      announce(app.events.filter(event => !known.has(event.id) && event.who !== me));
      drawLatest?.();
      changed = true;
    } else if (changed) recompute();
    const since = app.since;
    trackVisit();
    if (app.since !== since) changed = true;
    // Don't pull the page out from under an open item or an open menu.
    if (changed && document.activeElement?.tagName !== 'SELECT') render();
    else freshness();
  } catch {
    // Keep showing the last good copy and try again at the next poll.
  }
}

// The clock in the corner keeps what the pop-ups showed: it counts the ones that
// left by themselves, and opens the latest visits from any page.
let missed = 0;
let drawLatest = null;
function countMissed(number) {
  missed = number;
  // Kept for this browser tab, so a refresh of the page doesn't lose it.
  try { sessionStorage.setItem(`${keyName}missed`, missed); } catch { /* Storage is unavailable. */ }
  $('clock').replaceChildren(icon('history'), missed ? h('span', { class: 'missed' }, String(missed)) : '');
  $('clock').setAttribute('aria-label', `Recent activity${missed ? `, ${missed} missed` : ''}`);
}
try { missed = Number(sessionStorage.getItem(`${keyName}missed`)); } catch { /* Storage is unavailable. */ }
countMissed(missed);
$('clock').addEventListener('click', () => {
  hideTip();
  countMissed(0);
  $('toasts').replaceChildren();
  const dialog = $('breakdown');
  const list = h('div', { class: 'body update' });
  let limit = 10;
  drawLatest = () => {
    const left = app.sessions.length - limit;
    list.replaceChildren(...app.sessions.slice(0, limit).map(session => haul(session, { max: 10 })),
      left > 0 ? h('button', { type: 'button', class: 'more', onclick: () => { limit += 10; drawLatest(); } }, `See more (${count(left)} left)`) : '',
      h('p', null, h('a', { href: link({ view: 'activity' }), onclick: () => dialog.close() }, 'All activity')));
  };
  drawLatest();
  dialog.replaceChildren(closeButton(dialog), h('header', null, h('h2', null, 'Recent activity')), list);
  dialog.addEventListener('close', () => { drawLatest = null; }, { once: true });
  dialog.showModal();
  dialog.scrollTop = 0;
});

// What one member did in an update, in a window over the page.
function openUpdate(events) {
  hideTip();
  // The pop-up may be only the last part of a longer visit.
  markRead(app.sessions.filter(session => session.events.some(event => events.some(({ id }) => id === event.id))).flatMap(session => session.events));
  const dialog = $('breakdown');
  dialog.replaceChildren(closeButton(dialog),
    h('header', null, h('h2', null, 'New in the stash')),
    h('div', { class: 'body update' }, sessions(events).map(session => haul(session, { max: 24, opened: true })),
      h('p', null, h('a', { href: link({ view: 'activity' }), onclick: () => dialog.close() }, 'All activity'))));
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop = 0;
}

function announce(events) {
  const gift = ([name, delta]) => { const item = app.catalog.item(name); return h('span', null, moved(delta), ' ', h('span', { class: `name-${item.rarity}` }, item.title)); };
  for (const who of new Set(events.map(event => event.who))) {
    const own = events.filter(event => event.who === who);
    const net = netByName(own);
    const added = [...net].filter(([, delta]) => delta > 0).sort((a, b) => app.catalog.value(...b) - app.catalog.value(...a));
    if (added.length) toast([added.slice(0, 3).map(gift), added.length > 3 && h('span', { class: 'quiet' }, `and ${added.length - 3} more`)],
      { open: () => openUpdate(own), head: person(who), price: added.reduce((sum, [name, delta]) => sum + app.catalog.value(name, delta), 0), missed: () => countMissed(missed + 1) });
  }
  const arrived = events.filter(event => event.delta > 0 && watched.has(watchId(app.catalog.item(event.name))));
  for (const event of arrived) toast([gift([event.name, event.delta]), h('span', { class: 'quiet' }, `in ${event.tab}`)],
    { open: () => openDetail(event.name), head: h('b', null, 'On your watch list'), price: app.catalog.value(event.name, event.delta) });
}

$('unlock').addEventListener('submit', event => {
  event.preventDefault();
  const typed = $('key').value.trim();
  void load(/[#&]key=([^&]+)/.exec(typed)?.[1] ?? typed);
});
$('invite').addEventListener('click', () => copy(`${location.origin}${location.pathname}#key=${app.key}`, 'Copied. Anyone with this link can read the stash.'));
$('forget').addEventListener('click', () => {
  store.remove('key');
  location.hash = '';
  location.reload();
});
addEventListener('hashchange', route);

// Moves an open page to a new release of the site. It waits until nobody is in
// the middle of something: nothing is open, and the page is idle or out of sight.
const release = new URL(import.meta.url).searchParams.get('v') ?? '';
let outdated = false;
let touched = Date.now();
for (const type of ['pointerdown', 'pointermove', 'keydown', 'wheel', 'scroll']) addEventListener(type, () => { touched = Date.now(); }, { capture: true, passive: true });
async function updateSite() {
  if (!app.key) return;
  if (!outdated && !document.hidden) {
    try {
      const page = await (await fetch(location.pathname, { cache: 'no-cache' })).text();
      const latest = /app\.mjs\?v=([\d.]+)/.exec(page)?.[1] ?? '';
      outdated = latest.localeCompare(release, 'en', { numeric: true }) > 0;
    } catch {
      // Offline, so try again at the next poll.
    }
  }
  const busy = document.querySelector('dialog[open], .period.open, #toasts .note');
  if (outdated && !busy && (document.hidden || Date.now() - touched > IDLE)) location.reload();
}

const poll = () => { void refresh(); void updateSite(); };
document.addEventListener('visibilitychange', poll);
setInterval(poll, DATA_POLL);

const startKey = hash().get('key') || store.get('key');
if (startKey) void load(startKey);

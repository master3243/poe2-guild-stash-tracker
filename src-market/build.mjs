// Builds site/market.json: public item data and prices for the dashboard.
// It never sees guild data. Usage: node src-market/build.mjs site/market.json
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ninja = 'https://poe.ninja/poe2/api';
const repoe = 'https://repoe-fork.github.io/poe2';
// Each type in the price feed, and the name of its section on the poe.ninja website.
const exchangeTypes = {
  Currency: 'currency', Fragments: 'fragments', Abyss: 'abyssal-bones', UncutGems: 'uncut-gems',
  LineageSupportGems: 'lineage-support-gems', Essences: 'essences', SoulCores: 'soul-cores', Idols: 'idols', Runes: 'runes',
  Ritual: 'omens', Expedition: 'expedition', Delirium: 'distilled-emotions', Breach: 'breach-catalyst', Verisium: 'verisium',
};
const uniqueTypes = {
  UniqueWeapons: 'unique-weapons', UniqueArmours: 'unique-armours', UniqueAccessories: 'unique-accessories',
  UniqueFlasks: 'unique-flasks', UniqueCharms: 'unique-charms', UniqueJewels: 'unique-jewels',
  UniqueSanctumRelics: 'unique-relics', UniqueTablets: 'unique-tablets',
};
// A build takes about 25 requests, so syncs and releases share one for an hour.
const MAX_AGE = 60 * 60_000;
// Changes with this file, so an edit here never reuses what the old code made.
const builder = createHash('sha256').update(readFileSync(fileURLToPath(import.meta.url))).digest('hex').slice(0, 12);
const skippedClasses = /^(QuestItem|HiddenItem|AtlasUpgradeItem|Heist|Microtransaction|InstanceLocalItem|ConventionTreasure|PantheonSoul|UniqueFragment|IncursionArm|GiftBox|.*_OLD$)/;

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

async function get(url, accept, read) {
  // Go easy on the sites that give us this for free.
  await pause(100);
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch(url, {
        headers: { Accept: accept, 'User-Agent': 'guild-stash-dashboard/1.0' },
        signal: AbortSignal.timeout(30_000),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return await read(response);
    } catch (error) {
      if (attempt === 2) throw new Error(`${url}: ${error.message}`);
      await pause(2000 * (attempt + 1));
    }
  }
}

const getJson = url => get(url, 'application/json', response => response.json());
const getPage = url => get(url, 'text/html', response => response.text());

// What one divine sells for in dollars, read from a shop's page. For fun only.
const DAY = 24 * 60 * 60_000;
const escaped = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const shops = [
  ['https://www.g2g.com/categories/path-of-exile-2-currency', (page, league) =>
    new RegExp(`title:"${escaped(league)} Standard > Divine Orb"[^{}]*?display_price:"([\\d.]+)",display_currency:"USD"`).exec(page)?.[1]],
  ['https://timesaver.gg/products/poe-2-divine-orb', (page, league) =>
    page.includes(league) && /data-poe2-orb="divine_orb"[^]{0,600}?data-unit="([\d.]+)"/.exec(page)?.[1]],
];
export function dollarPrices(pages, league) {
  return shops.map(([, find], index) => Number(pages[index] && find(pages[index], league))).filter(price => price > 0 && price < 100);
}

async function dollars(league, last) {
  if (last && Date.now() - Date.parse(last.at) < DAY) return last;
  const pages = [];
  for (const [url] of shops) pages.push(await getPage(url).catch(error => console.warn(`No dollar price. ${error.message}`)));
  const prices = dollarPrices(pages, league);
  console.log(`Dollar prices of a divine: ${prices.join(', ') || 'none'}`);
  return prices.length ? { low: Math.min(...prices), high: Math.max(...prices), at: new Date().toISOString() } : last ?? null;
}

// "[EnergyShield|Energy Shield]" is a link in the game. Keep only its visible text.
export const plain = text => (text ?? '').replace(/\[(?:[^\]|]*\|)?([^\]]*)\]/g, '$1').replace(/\r/g, '').trim();
const round = value => Number(Number(value).toPrecision(4));
const artPath = item => item.visual_identity?.dds_file?.replace(/\.dds$/, '') ?? '';
const lines = mods => (mods ?? []).map(mod => plain(mod.text)).filter(Boolean);

// The last seven days of a price, as the change in percent since a week ago. The
// feed gives each one in the currency it is traded for most, and a chaos orb may
// have moved as well, so all of them are turned into divines. `money` has the
// currencies' own lines by id.
export function weekInDivines(line, money, seen = []) {
  const data = line?.sparkline?.data ?? [];
  const unit = line?.maxVolumeCurrency;
  if (line?.id === 'divine' || !data.length || seen.includes(line.id)) return [];
  if (!unit || unit === 'divine') return data;
  const base = weekInDivines(money.get(unit), money, [...seen, line.id]);
  return data.map((change, index) => (change === null || typeof base[index] !== 'number' ? null : ((1 + change / 100) * (1 + base[index] / 100) - 1) * 100));
}
const tenths = value => Math.round(value * 10) / 10;
const latest = week => week.findLast(change => typeof change === 'number');
const trend = week => (latest(week) === undefined ? null : tenths(latest(week)));
const whole = week => week.map(change => (typeof change === 'number' ? Math.round(change) : null));

const pagePath = (section, item) => item.detailsId ? `${section}/${item.detailsId}` : null;

export function uniqueEntry(line, sizes, section) {
  const [width, height] = sizes.get(line.name) ?? [1, 1];
  const implicit = lines(line.implicitModifiers);
  return {
    n: line.name, b: line.baseType, c: plain(line.category).replace('Socketless ', ''),
    p: round(line.primaryValue), q: line.listingCount ?? 0, t: trend(line.sparkLine?.data ?? []), d: whole(line.sparkLine?.data ?? []),
    i: line.icon, l: line.levelRequired || 0, w: width, h: height,
    a: lines(line.propertyModifiers), ...(implicit.length && { x: implicit }),
    m: lines(line.explicitModifiers), f: plain(line.flavourText), u: pagePath(section, line),
  };
}

export function reusable(market, now = Date.now()) {
  const age = now - Date.parse(market?.at);
  return market?.builder === builder && age >= 0 && age < MAX_AGE;
}

async function build(live) {
  const { economyLeagues } = await getJson(`${ninja}/data/index-state`);
  const league = economyLeagues.find(item => item.name === process.env.POE_LEAGUE) ??
    economyLeagues.find(item => item.indexed && !item.hardcore) ?? economyLeagues[0];
  const query = type => `league=${encodeURIComponent(league.name)}&type=${type}`;

  const items = {};
  let rates;
  let money;
  for (const [type, section] of Object.entries(exchangeTypes)) {
    const page = await getJson(`${ninja}/economy/exchange/current/overview?${query(type)}`);
    if (page.core?.primary !== 'divine' || !page.lines?.length) continue;
    rates ??= page.core.rates;
    money ??= new Map(page.lines.map(line => [line.id, line]));
    const details = new Map(page.items.map(item => [item.id, item]));
    for (const line of page.lines) {
      const item = details.get(line.id);
      if (!item) continue;
      const week = weekInDivines(line, money);
      items[item.name] = [round(line.primaryValue), type, trend(week), round(line.volumePrimaryValue ?? 0), pagePath(section, item), whole(week)];
    }
  }
  if (!rates?.exalted || !items['Exalted Orb']) throw new Error('The price feed has no exalted rate.');

  const sizes = new Map(Object.values(await getJson(`${repoe}/uniques.min.json`))
    .map(item => [item.name, [item.inventory_width, item.inventory_height]]));
  const uniques = [];
  for (const [type, section] of Object.entries(uniqueTypes)) {
    const page = await getJson(`${ninja}/economy/stash/current/item/overview?${query(type)}`);
    for (const line of page.lines ?? []) uniques.push(uniqueEntry(line, sizes, section));
  }
  if (uniques.length < 100) throw new Error('The price feed has too few uniques.');

  const bases = {};
  for (const item of Object.values(await getJson(`${repoe}/base_items.min.json`))) {
    if (!item.name || item.release_state !== 'released' || skippedClasses.test(item.item_class)) continue;
    const text = [item.properties?.description, item.properties?.directions].map(plain).filter(Boolean).join('\n');
    bases[item.name] = [item.item_class, artPath(item), item.inventory_width, item.inventory_height, ...(text ? [text] : [])];
  }
  return {
    builder, league: league.name, leaguePath: league.url, at: new Date().toISOString(), stashAt: process.env.STASH_AT || null,
    rates: { exalted: rates.exalted, chaos: rates.chaos }, dollars: await dollars(league.name, live?.dollars), items, uniques, bases,
  };
}

async function main() {
  const [output, liveUrl] = process.argv.slice(2);
  const live = liveUrl ? await getJson(liveUrl).catch(() => null) : null;
  const reused = live && { ...live, stashAt: process.env.STASH_AT || null };
  let market;
  try {
    market = reusable(live) ? reused : await build(live);
  } catch (error) {
    // Old prices are better than no deploy. The dashboard shows their age.
    console.warn(`::warning::Could not refresh prices. ${error.message}`);
    if (!liveUrl) throw error;
    market = reused;
    if (!market) {
      console.warn('::warning::No earlier prices to reuse. The dashboard will show items without prices.');
      return;
    }
  }
  writeFileSync(output, JSON.stringify(market));
  console.log(`${market === reused ? `Reused prices from ${market.at}` : 'Fetched new prices'}. ${market.league}: ${Object.keys(market.items).length} prices, ${market.uniques.length} uniques, ` +
    `${Object.keys(market.bases).length} bases, ${(readFileSync(output).length / 1024).toFixed(0)} KB`);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch(error => {
    console.error(`Market build failed: ${error.message}`);
    process.exitCode = 1;
  });
}

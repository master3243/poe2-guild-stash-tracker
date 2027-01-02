// Posts to Discord how much each member's contributions changed since the last
// message. Runs after every sync. Without a webhook in exported/config.json it
// does nothing, and a failure only prints a line, so it never stops a sync.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createCatalog, netByName, parseLog, replay } from '../site/model.mjs';
import { loadConfig, output, saveConfig, site } from './publish.mjs';

const MINUTE = 60_000;
const DEFAULT_FREQUENCY = 60;
const MAX_MEMBERS = 25;
const MAX_NAME = 14;
// The gold of the site.
const GOLD = 0xd9b36c;
const webhookPattern = /^https:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/\d+\/[\w-]+$/;

// Divines from a tenth up, always with their fraction, and exalted orbs below that.
export function amountText(divine, exalted) {
  const size = Math.abs(divine);
  const [value, unit, digits] = size >= 0.1 ? [size, 'div', 2] : [size * exalted, 'ex', size * exalted < 10 ? 1 : 0];
  if (unit === 'ex' && value < 0.1) return null;
  return `${divine < 0 ? '−' : '+'}${value.toLocaleString('en-US', { maximumFractionDigits: digits })} ${unit}`;
}

const signed = count => (count ? `${count < 0 ? '−' : '+'}${Math.abs(count)}` : '');

// How many items went in and out that the amount leaves out.
function unpricedText(deltas) {
  const sum = part => part.reduce((total, delta) => total + delta, 0);
  return [sum(deltas.filter(delta => delta > 0)), sum(deltas.filter(delta => delta < 0))].map(signed).filter(Boolean).join('/');
}

// Chinese, Japanese and Korean letters are twice as wide as the others.
const wide = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60]/u;
const width = text => [...text].reduce((sum, letter) => sum + (wide.test(letter) ? 2 : 1), 0);
function shortName(account) {
  const name = account.replace(/#\d+$/, '').replaceAll('`', "'");
  if (width(name) <= MAX_NAME) return name;
  let short = '';
  for (const letter of name) {
    if (width(short + letter) >= MAX_NAME) break;
    short += letter;
  }
  return `${short}…`;
}

// Discord has no tables, so this lines up the columns with spaces. The first one
// is aligned left, and columns without any value are left out.
export function table(head, rows) {
  const used = head.map((_, column) => column).filter(column => !column || rows.some(row => row[column]));
  const widths = used.map(column => Math.max(...[head, ...rows].map(row => width(row[column]))));
  const line = row => used.map((column, index) => {
    const space = ' '.repeat(widths[index] - width(row[column]));
    return index ? space + row[column] : row[column] + space;
  }).join('  ').trimEnd();
  const rule = '─'.repeat(widths.reduce((sum, size) => sum + size + 2, -2));
  return [line(head), rule, ...rows.map(line)].join('\n');
}

// What to do after a sync: null for nothing, otherwise the newest movement's id
// to remember, with the card to post unless this is the first time.
export function nextUpdate(log, lastId, market, now = Date.now(), minutes = DEFAULT_FREQUENCY) {
  const newest = log.at(-1);
  if (!newest) return null;
  const last = log.findIndex(entry => entry.id === lastId);
  // Start from here instead of posting everything from before.
  if (last < 0) return { id: newest.id };
  if (last === log.length - 1 || now - log[last].time <= minutes * MINUTE) return null;

  const catalog = createCatalog(market);
  if (!catalog.exalted) throw new Error('prices are not available');
  const events = replay(log).events.slice(last + 1);
  const members = [...new Set(events.map(event => event.who))].map(who => {
    const net = [...netByName(events.filter(event => event.who === who))];
    const worth = net.reduce((sum, [name, delta]) => sum + catalog.value(name, delta), 0);
    const uniques = net.filter(([name]) => catalog.item(name).rarity === 'unique').reduce((sum, [, delta]) => sum + delta, 0);
    const unpriced = net.filter(([name]) => catalog.item(name).price === null).map(([, delta]) => delta);
    return [shortName(who), amountText(worth, catalog.exalted) ?? '', signed(uniques), unpricedText(unpriced)];
    // By name, so that it isn't a ranking.
  }).filter(row => row.slice(1).some(Boolean)).sort((a, b) => a[0].localeCompare(b[0]));
  // Moving things around changes nobody's total. It is counted again next time.
  if (!members.length) return null;

  const left = members.length - MAX_MEMBERS;
  const { icon } = catalog.item('Divine Orb');
  return {
    id: newest.id,
    card: {
      author: { name: 'Guild contributions', url: site, ...(icon && { icon_url: icon }) },
      color: GOLD,
      description: `Since <t:${Math.floor(log[last].time / 1000)}:f>\n\`\`\`\n${table(['Player', 'Value', 'Uniques', 'NA'], members.slice(0, MAX_MEMBERS))}\n\`\`\``,
      ...(left > 0 && { footer: { text: `and ${left} more` } }),
    },
  };
}

async function main() {
  const config = loadConfig();
  const webhook = config.discord_webhook_url;
  if (!webhook) return;
  if (typeof webhook !== 'string' || !webhookPattern.test(webhook)) throw new Error('discord_webhook_url in exported/config.json is not a Discord webhook URL');
  const minutes = config.discord_update_freq_minutes ?? DEFAULT_FREQUENCY;
  if (!Number.isFinite(minutes) || minutes < 0) throw new Error('discord_update_freq_minutes in exported/config.json must be a number of minutes, like 60');

  const log = parseLog(readFileSync(join(output, 'stash.csv'), 'utf-8'));
  const request = async (what, url, options) => {
    const response = await fetch(url, { ...options, signal: AbortSignal.timeout(15_000) })
      .catch(() => { throw new Error(`could not reach ${what}`); });
    if (!response.ok) throw new Error(`${what} returned HTTP ${response.status}`);
    return response;
  };
  const market = await (await request('the price list', new URL('market.json', site), { cache: 'no-store' })).json();
  const update = nextUpdate(log, config.last_discord_item_id, market, Date.now(), minutes);
  if (!update) return;
  if (update.card) {
    await request('Discord', webhook, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ embeds: [update.card], allowed_mentions: { parse: [] } }),
    });
  }
  saveConfig({ ...config, last_discord_item_id: update.id });
  console.log(update.card ? 'Discord: posted an update' : 'Discord: updates start with the next movement');
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch(error => console.log(`Discord: no update, ${error.message}`));
}

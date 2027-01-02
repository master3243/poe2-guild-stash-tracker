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
const MAX_LENGTH = 2000;
const webhookPattern = /^https:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/\d+\/[\w-]+$/;

// Divines from a tenth up, always with their fraction, and exalted orbs below that.
export function amountText(divine, exalted) {
  const size = Math.abs(divine);
  const [value, unit, digits] = size >= 0.1 ? [size, 'div', 2] : [size * exalted, 'ex', size * exalted < 10 ? 1 : 0];
  if (unit === 'ex' && value < 0.1) return null;
  return `${divine < 0 ? '−' : '+'}${value.toLocaleString('en-US', { maximumFractionDigits: digits })}${unit}`;
}

// How many unique items went in or out.
const uniquesText = count => (count ? `${signed(count)} unique${Math.abs(count) === 1 ? '' : 's'}` : '');
const signed = count => (count ? `${count < 0 ? '−' : '+'}${Math.abs(count)}` : '');

// How many items went in and out that the amount leaves out. The question mark is
// for a change to a stack from before the log, which has no known size.
function unpricedText(deltas, unknown) {
  const sum = part => part.reduce((total, delta) => total + delta, 0);
  const text = [sum(deltas.filter(delta => delta > 0)), sum(deltas.filter(delta => delta < 0))].map(signed).concat(unknown ? '?' : '').filter(Boolean).join('/');
  return text && `${text} NA`;
}

const plainName = account => account.replace(/#\d+$/, '').replace(/[\\*_~`|<>[\]()#@:-]/g, '\\$&');

// What to do after a sync: null for nothing, otherwise the newest movement's id
// to remember, with the message to post unless this is the first time.
export function nextUpdate(log, lastId, market, { now = Date.now(), minutes = DEFAULT_FREQUENCY, link = site } = {}) {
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
    const own = events.filter(event => event.who === who);
    const net = [...netByName(own)];
    const unknown = own.some(event => !event.known && !event.delta);
    const worth = net.reduce((sum, [name, delta]) => sum + catalog.value(name, delta), 0);
    const uniques = net.filter(([name]) => catalog.item(name).rarity === 'unique').reduce((sum, [, delta]) => sum + delta, 0);
    const unpriced = net.filter(([name]) => catalog.item(name).price === null).map(([, delta]) => delta);
    return { who, changes: [amountText(worth, catalog.exalted), uniquesText(uniques), unpricedText(unpriced, unknown)].filter(Boolean) };
    // By name, so that it isn't a ranking.
  }).filter(({ changes }) => changes.length).sort((a, b) => a.who.localeCompare(b.who));
  // Moving things around changes nobody's total. It is counted again next time.
  if (!members.length) return null;

  // The brackets around the link stop Discord from adding a preview of the site.
  let text = `**Guild contributions** since <t:${Math.floor(log[last].time / 1000)}:f> ([website](<${link}>))`;
  for (const [index, { who, changes }] of members.entries()) {
    const line = `\n**${plainName(who)}:** ${changes.map(change => `\`${change}\``).join(' ')}`;
    const rest = `\n-# and ${members.length - index} more`;
    if (text.length + line.length + rest.length > MAX_LENGTH) {
      text += rest;
      break;
    }
    text += line;
  }
  return { id: newest.id, text };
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
  // Opens the stash right away, for anyone who can read the channel.
  const link = `${site}#${new URLSearchParams({ ...(config.dashboard_key && { key: config.dashboard_key }), view: 'activity' })}`;
  const update = nextUpdate(log, config.last_discord_item_id, market, { minutes, link });
  if (!update) return;
  if (update.text) {
    await request('Discord', webhook, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: update.text, allowed_mentions: { parse: [] } }),
    });
  }
  saveConfig({ ...config, last_discord_item_id: update.id });
  console.log(update.text ? 'Discord: posted an update' : 'Discord: updates start with the next movement');
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch(error => console.log(`Discord: no update, ${error.message}`));
}

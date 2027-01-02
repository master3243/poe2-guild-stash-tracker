Dashboard: https://master3243.github.io/poe2-guild-stash-tracker/

- `export_once.cmd` reads new guild stash history and publishes it, encrypted.
- `export_periodically.cmd` keeps doing that, and adds a line per sync to `exported/sync.log`. Its pings are the requests sent to Path of Exile.
- Both can post to Discord how much each member's contributions changed, in worth and in uniques. Put a webhook's URL in `exported/config.json` as `discord_webhook_url`. `discord_update_freq_minutes` sets how long after the last item in one message the next may come, 60 if it isn't there. A second webhook, `discord_thieves_webhook_url`, only gets a message when someone took items and didn't put them back, with its own `discord_thieves_update_freq_minutes`. Member names and amounts are posted unencrypted, with a link that includes the key, so anyone who can read either channel can open the stash.
- `src-market/build.mjs` fetches public prices and item data. The deploy runs it on every push, every publish, and every three hours, and reuses the prices on the site while they are under an hour old. Once a day it also looks up a rough dollar price of a divine, just for fun.
- `site/model.mjs` replays the history to work out what is in the stash now. `node --test tests/` checks it.

To try the site locally, run `node src-market/build.mjs site/market.json`, put a `stash.csv.gz.enc` in `site/`, and serve that folder.

Prices come from [poe.ninja](https://poe.ninja/poe2/economy). Item data and icons come from [RePoE](https://repoe-fork.github.io/poe2/) and the Path of Exile CDN. The font is Alegreya (SIL Open Font License). This project isn't affiliated with or endorsed by Grinding Gear Games.

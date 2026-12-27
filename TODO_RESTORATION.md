# iKON-BOT Farming / Hunting / Fishing / Mining Overhaul — Restoration Plan

## Current state (cmds_10.js)

65 commands across four categories: 23 farming, 13 mining, 13 fishing and
16 hunting. The original 39 commands were inspected and reclassified, not
blindly appended. `bot/categories.js` has all four rows and `models/User.js`
declares the new subdocument fields; `s()` initialises every new shape so old
accounts survive a strict-schema save.

The module covers four loops (farm, mine, fish, hunt) with one economy:

- Farming: `farmstart`, `farm`, `plant`, `water`, `farmtend`, `harvest`, `barn`,
  `farmsteal`, `dailyfarm`, `farmprestige`, `recipe`, `almanac`,
  `farmtournament`, `farmshop`, `farmbuy`, `farmsell`, `farmexpand`, plus
  `farmweather`, `farmupgrade`, `farmanimals`, `farmbreed`, `farmcontract`,
  `farmmachine`.
- Mining: `mineultra` (`!m`, `!dig`), `mineinventory`, `minedig`
  (`!deepdig`, `!digdeep`, `!mineshaft`, `!underground`), `mineshop`,
  `minebuy`, `minesell`, `minetournament`, plus `minemap`, `mineupgrade`,
  `mineexplore`, `minecontract`, `mineboss`, `minecollection`.
- Fishing: `fishstart`, `fishultra` (`!fishing`, `!fish2`), `fishinventory`,
  `fishtournament`, `fishshop`, `fishbuy`, `fishsell`, plus `fishmap`,
  `fishbait`, `fishbreed`, `fishcollection`, `fishboat`, `fishcontract`.
- Hunting: `huntstart`, `huntultra` (`!hunting`, `!hunt2`), `huntshop`,
  `huntbuy`, `huntsell`, `huntinventory`, `huntduel`, `hunttournament`, plus
  `huntmap`, `hunttrack`, `hunttrap`, `huntcompanion`, `legendaryhunt`,
  `huntcraft`, `huntlicense`, `huntcollection`.

`huntboss` already exists in cmds_3.js (rpg). It is retained there; the hunting
boss proposal is implemented as `legendaryhunt` so the two subsystems do not
collide on one name.

## Mapping of the 30 proposals

### Farming (8)
- `farmweather` / `weatherfarm` — NEW: deterministic daily weather, stored on the
  farm, consumed by `plant`/`harvest`.
- `farmupgrade` / `upgradefarm` — NEW: paid yield/speed upgrades 0–5, separate
  from plot expansion.
- `farmanimals` / `livestock` / `animals` — NEW: livestock ownership, collection
  and breeding.
- `farmbreed` / `breedanimals` — NEW: breed livestock for food/stones.
- `farmmarket` / `sellcrops` — MERGED into `farmsell`; add `sellcrops` alias.
- `farmcontract` / `farmorders` — NEW: NPC crop contracts with accept/claim and
  completed-id protection.
- `farmmachine` / `farmmachines` — NEW: farm machines with durability and a
  24h yield buff.
- `farmcompetition` / `farmcontest` — MERGED into `farmtournament`, which is
  upgraded from a static message to a real group tournament scored from
  `!harvest`, with a lazy payout and ties split.

### Hunting (8)
- `huntmap` / `wildmap` — NEW: region/depth map and spawn table.
- `hunttrack` / `trackanimal` — NEW: set a tracking target that buffs the next
  hunt and pays a bonus on a clean tag.
- `hunttrap` / `animaltrap` — NEW: buy/place/check traps with durability.
- `huntcompanion` / `huntingpet` — NEW: adopt/feed/train a companion animal.
- `huntboss` / `legendaryhunt` — `huntboss` is retained from cmds_3 (rpg);
  NEW `legendaryhunt` is the mining/forest boss fight for the hunting loop.
- `huntcraft` / `wildcraft` — NEW: craft gear from meat/skins, real deduction.
- `huntlicense` / `hunterpermit` — NEW: permit level/check/upgrade; `huntstart`
  remains the initial licence purchase.
- `huntcollection` / `wilddex` — NEW: animal dex and best-animal progress.

### Fishing (7)
- `fishmap` / `fishingmap` — NEW: water map and spawn table.
- `fishbait` / `baitshop` — NEW: bait stock that is consumed by `fishultra` and
  changes the draw.
- `fishcompete` / `fishingcontest` — MERGED into `fishtournament` (add aliases).
- `fishbreed` / `aquaculture` — NEW: tanks that produce fish over time.
- `fishcollection` / `fishdex` — NEW: fish dex and best-fish progress.
- `fishboat` / `myboat` — NEW: boat purchase/use with durability and a cast buff.
- `fishcontract` / `fishorders` — NEW: NPC fish contracts with accept/claim.

### Mining (7)
- `minemap` / `miningmap` — NEW: depth map, ore table, pick requirements and
  current shaft/dex/boss state.
- `mineshaft` / `underground` — MERGED into `minedig` (both aliases); the deep
  dig remains the shaft action.
- `mineexplore` / `miningexploration` — NEW: spends one pick durability, pushes
  the shaft 0→12, pays ore/stone and advances the dex.
- `minecontract` / `miningorders` — NEW: NPC ore contracts with accept/claim and
  completed-id protection.
- `mineupgrade` / `upgrademining` — NEW: paid yield/rare-weight upgrades 0–5,
  applied by every mining action.
- `mineboss` / `guardianboss` — NEW: rare guardian with a 2h cooldown, real
  win/loss roll, rare ore loot and durability cost on a loss.
- `minecollection` / `minedex` — NEW: ore dex, best ore, bosses, shaft depth and
  contract progress.
- `minetournament` / `minetour` — UPGRADED from a static message to a real group
  tournament scored by `!minedig` and `!mineexplore`, with a lazy payout and
  ties split. `hunttournament` received the same treatment.

## Shared rules preserved

- One economy: `coins`, `Economy` ledger, `farm/mine/fish/hunt` stores, shared
  General Inventory via `bot/inventoryService.js`.
- Tools: 3 uses, one per action, 0 = broken, repaired through `!inventory repair`
  or replaced; no owned tool is deleted at zero durability.
- No separate inventories, markets or purchasing databases. Purchases use the
  existing coin wallet and the module shop/market; tools are mirrored into the
  shared Inventory line so `!inventory repair`/`!inventory use` covers them.
- No duplicate names/aliases. `huntboss` stays cmds_3's rpg command.
- Work order: Farming, verify; Hunting, verify; Fishing, verify; Mining, verify;
  then cross-category tests and final report.

## Implementation status

### Done
- [x] Reclassified all 39 original cmds_10 commands into farming/mining/fishing/hunting.
- [x] Added the four category rows to `bot/categories.js`.
- [x] Added the mining/fishing/hunting/farming schema fields and initialised them in `s()`.
- [x] Farming: `farmweather`, `farmupgrade`, `farmanimals`, `farmbreed`,
  `farmcontract`, `farmmachine`; upgraded `farmtournament` to a real scored
  group tournament; merged `farmmarket`/`sellcrops` into `farmsell` and
  `farmcompetition`/`farmcontest` into `farmtournament`.
- [x] Hunting: `huntmap`, `hunttrack`, `hunttrap`, `huntcompanion`,
  `legendaryhunt` (retaining `huntboss` in cmds_3), `huntcraft`, `huntlicense`,
  `huntcollection`; wired track/companion/trap bonuses into `huntultra`/`hunttrap`;
  upgraded `hunttournament` to a real scored group tournament.
- [x] Fishing: `fishmap`, `fishbait`, `fishbreed`, `fishcollection`, `fishboat`,
  `fishcontract`; wired bait/boat into `fishultra`; added
  `fishcompete`/`fishingcontest` aliases to `fishtournament`.
- [x] Mining: `minemap`, `mineexplore`, `minecontract`, `mineupgrade`,
  `mineboss`, `minecollection`; added `mineshaft`/`underground` aliases to
  `minedig`; upgraded `minetournament` to a real scored group tournament.
- [x] Per-category syntax/registry/alias/category checks and TODO updates.

### Verification run
- `node --check` passes for `commands/cmds_10.js`, `models/User.js` and
  `bot/categories.js`.
- cmds_10 registry: 65 commands, 0 missing fields, 0 duplicate names/aliases.
  Categories: farming 23, mining 13, fishing 13, hunting 16.
- Stub-based behavioral harness passes: mining map/upgrade/explore/contract
  accept+claim/missing-ore refusal/boss win/tournament score+settle/pay, broken
  pick refusal, and hunting tournament score+settle/pay.
- Global registry check: 507 commands across 11 modules. The only reported
  issues are pre-existing and unrelated: commands with empty `aliases` arrays in
  other modules, and the pre-existing `dailyquests` alias collision between
  `quests` and `dailyquest`. No new collision was introduced.

### Remaining TODOs / not run
- Live Mongo/Mongoose and bot runtime integration was not available in the
  sandbox; the harness uses stubs for models/cache/inventory.
- Seed/verify the shared Market entries for the new tool/seed ids if the catalog
  does not already contain them; all purchases still go through the existing
  Market/wallet paths.
- Final commit/push to `origin/main` and the final report.
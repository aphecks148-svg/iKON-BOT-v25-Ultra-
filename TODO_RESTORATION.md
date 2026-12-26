# Restoration TODO — iKON-BOT v25 Ultra

Purpose: restore commands that were removed or broken when the "General Market"
and "General Inventory" system was introduced, **without** creating Market,
Inventory or Market Admin command categories.

Hard rules from the owner:

- No Market command category, no Inventory command category, no Market Admin
  category, no standalone market/inventory menus, no separate market or
  inventory command modules.
- Restored commands live back inside their **original categories**.
- All buying still uses the shared Market service (`models/market.js`);
  all owned items live in General Inventory (`models/Inventory.js` +
  `bot/inventoryService.js`). Those stay internal — never a command surface.

## Baseline

- Commit that introduced the market consolidation: `24c469e`
  ("Build universal MARKET system — consolidate all shop commands into !market").
- Commit that centralized inventory: `8a5360b`
  ("Centralize inventory in !inventory (market) and fold pets into it").
- At the time of this audit, `cmds_11.js` is the **business** module (36
  commands), formerly `cmds_12.js` renamed after the market module was
  deleted. The market module (`!market`, `!inventory`, `!marketadmin`) is
  intentionally gone.

## Per-category findings

Legend: ✅ restored · ⏭️ skipped by owner · ❌ still broken/blocked

### cmds_10 — Farm / Mine / Fish / Hunt (category `farming`)

| Command | Aliases | Status |
| --- | --- | --- |
| `farmshop` | `seedshop`, `farmstore` | ✅ restored |
| `farmbuy` | `buyseed`, `farmpurchase` | ✅ restored |
| `farmsell` | `sellcrop`, `farmmarket` | ✅ restored |
| `farmexpand` | `expandfarm`, `buyplot` | ✅ restored |
| `mineshop` | `pickaxeshop`, `toolshop` | ✅ restored |
| `minebuy` | `buypick`, `buypickaxe` | ✅ restored |
| `minesell` | `sellore`, `oremarket` | ✅ restored |
| `fishshop` | `rodshop`, `tackleshop` | ✅ restored |
| `fishbuy` | `buyrod`, `buytackle` | ✅ restored |
| `fishsell` | `sellfish`, `fishmarket` | ✅ restored |
| `huntshop` | `armshop`, `huntstore` | ✅ restored |
| `huntbuy` | `buyguns`, `buygun` | ✅ restored |
| `huntsell` | `sellmeat`, `huntmarket` | ✅ restored |

Already present (not removed): `farmstart`, `farm`, `plant`, `water`,
`farmtend`, `harvest`, `barn`, `farmsteal`, `dailyfarm`, `farmprestige`,
`mineultra`, `mineinventory`, `minedig`, `fishstart`, `fishultra`,
`fishinventory`, `fishtournament`, `huntstart`, `huntultra`,
`huntinventory`, `huntduel`, `recipe`, `almanac`, the three tournaments.

Command count went 26 → 39. Committed as `4be2289`.

### cmds_8 — Media & AI (category `downloader`)

- `crypto` (aliases `coinprice`, `cryptoprice`) was a **price-lookup** command.
- ⏭️ **Skipped by owner.** `cmds_11.js` already carries `cryptoinfo`,
  `cryptobuy`, `cryptosell`, `cryptowallet`, `cryptoholdings`, `cryptopnl`,
  `cryptorankings`, `cryptohistory` as business commands. Nothing restored.

### cmds_2 — Economy / Business (categories `economy`, `business`)

- Owner instruction: **do not restore the business commands.**
- ⏭️ Skipped: `bizbuy` (`buybusiness`), `bizinfo` (`mybiz`),
  `bizcollect` (`collectbiz`), `bizupgrade` (`upgradebiz`), `proplist`
  (`proplist`, `prop`), `propbuy` (`buyproperty`), `propcollect`
  (`collectprop`), `propinfo` (`myprop`), `stock` (`stocks`, `market`),
  `invest` (`investment`, `cityinvest`), `investclaim` (`claiminvest`,
  `investcollect`).
- Note: the removed `inventory` command was the old economy inventory; the
  general inventory command is intentionally not restored.

### cmds_4 — Pets (category `pets`)

- ⏭️ Skipped by owner: `petshop` (`petbuy` `buypet`, `petsell` `listpet`),
  `petinventory` (`pinv`).
- Still referenced by hints in `cmds_4.js` (`!petbuy`) and by the old
  `petfight:stealpet` alias — see "Broken references" below.

### cmds_7 — GTA / Empire (category `gta`)

- 33 commands removed by `24c469e` + `febbecf`, including `gtacarshop`,
  `gtabuycar`, `gtaweaponshop`, `gtabuyweapon`, `gtachopshop`, `exportcar`,
  `fence`, `gtacrash`, `gtatune`, `gtanitro`, `gtabankrob`, `gtaheist`,
  `gtawork`, `gtadaily`, `gtarace`, `carrace`, `gtaduel`, `gtapvp`,
  `gtacarbon`, `gtataxi`, `gtatournament`, `moneylaunder`, and the whole
  `kingdom*` set.
- ⏭️ **Not started.** This is the largest remaining block (33 commands + 59
  aliases) and needs its own pass.

## Broken references introduced by the removal

These are the things that must be repaired even where the command itself is
not restored:

1. `commands/cmds_4.js` hints and bodies still tell players to use `!petbuy`
   and `!petinventory` (commands that no longer exist).
2. `commands/cmds_3.js` comment points at `!inventory` in "the market
   category" — the command is gone.
3. `bot/categories.js` keeps an empty `market` category key so saved
   `disabledModules` entries still resolve.
4. `bot/test.js` has assertions written against the old `!inventory`
   behaviour; they were updated for the empty market deck.

## Market / Inventory integration rules (for any restored command)

- Buy → `models/market.js` `npcBuy` (or the category's existing purchase path
  if it already writes General Inventory).
- Owned items → `models/Inventory.js` via `bot/inventoryService.js`.
- Read → `inv.list(uid)` / `inv.line(uid, itemId)`.
- Equip/unequip/use/sell/gift → the same inventory records, never a parallel
  store.
- Never register a `market`, `inventory` or `marketadmin` command.

## Verification per category

1. `node --check <module>`
2. Loader loads with 0 conflicts / 0 skipped
3. Targeted command smoke test
4. Full `node bot/test.js` green
5. Commit the category

## Progress

- [x] Audit + `cmds_10` restore (13 commands) — committed `4be2289`
- [ ] `cmds_7` GTA restore (33 commands + 59 aliases) — largest remaining
- [ ] Repair broken references in `cmds_4.js` / `cmds_3.js` / `bot/categories.js`
- [ ] Full suite green

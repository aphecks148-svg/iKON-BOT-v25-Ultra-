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

---

# iKON-BOT — ULTIMATE PET CATEGORY OVERHAUL (30 IDEAS)

## Current state (cmds_4.js)

79 commands in the `pets` category, all inspected before this task. The module
owns the Pet model directly; `bot/petbattler.js` is the shared battle engine
(18 skills across six elements, status effects, stamina, evolution, gym boss,
wild encounters). Existing commands include `pet`, `adopt`, `petinfo`,
`petsafe`, `petevolve`, `petexplore`, `petbattle`, `petaccept`, `petdeny`,
`petfight`, `petrevive`, `petfeed`, `petwater`, `trainpet`, `petlist`,
`petbreed`, `petegg`, `pethunt`, `petheist`, `petgift`, `petgive`, `petrename`,
`pettrade`, `petboost`, `petplay`, `petsleep`, `petstats`, `petprestige`,
`petcurse`, `petbless`, `petlove`, `ikontitan`, `petarena`, `petrelease`,
`petduel`, `petequip`, `petoutfit`, `petunequip`, `petskill`, `petskillup`,
`petlearn`, `petskillset`, `petgym`, `petmood`, `petbond`, `pettournament`,
`petlb`, `petshop`, `petsell`, `petbuy` and `petinventory`.

`huntboss` is not duplicated here: it lives in cmds_3.js. The pet boss path is
`!petgym` / `!petduel`.

### The 30 proposals and where they land

Development and evolution (8):
- `petpotential` / `petgrowth` — NEW: hidden potential, maximum attributes,
  evolution possibilities and growth potential for one pet.
- `petevolution` / `evolutiontree`, `petforms` — UPGRADES `!petevolve` into a
  full tree; NEW read-only command showing every path, requirement and form.
- `petawakening` / `petawaken` — NEW: awakened form with enhanced attributes
  and an exclusive ability, gated by level/form/cost.
- `petfusion` / `fusionpet` — NEW: strict fusion of two eligible pets; both
  source pets are consumed and the child records exactly what it inherited.
- `petmutation` / `mutatepet` — NEW: rare mutation with a visible chance roll,
  changing appearance, attributes or abilities; immutable record on the pet.
- `petmastery` / `masterypet` — NEW: mastery track from battles, training and
  skill use, with permanent bonuses; `!trainpet` and battles feed it.
- `petpersonality` / `petnature` — NEW: five balanced personalities, display
  and development; `!pet`/details include the personality.
- `petmilestone` / `petachievements` — NEW: per-pet milestones (battles won,
  evolution, training, fusion, awakening) with rewards and no duplicate claims.

Skills and combat (8):
- `petskillinfo` / `skillinfo` — NEW: per-skill damage, effect, energy cost,
  cooldown and upgrade requirement from `bot/petbattler.js`.
- `petcombos` / `skillcombo` — NEW: compatible ability pairs and a real combo
  bonus for the next battle; activates only when both skills are known.
- `petultimate` / `ultimatepet` — NEW: energy-gated ultimate with charges and
  a battle effect; charging and activation are separate, non-duplicating steps.
- `petcounter` / `counterattack` — NEW: defensive counter stance for the next
  battle, consumed once, with a clear refusal if no battle is pending/eligible.
- `petstatus` / `battleeffects` — NEW: inspect active battle effects (burn,
  poison, freeze, stun, shield, regen) and their remaining rounds.
- `petweakness` / `elementweakness` — NEW: elemental strengths, weaknesses and
  resistances for owned pets and opponents from the shared element table.
- `petduelrank` / `duelranking` — NEW: competitive duel rankings, wins, losses
  and derived rating, read from the existing Pet stats (no separate DB).
- `petspar` / `sparring` — NEW: friendly duel against another player's pet
  with no stake and no normal ranking reward.

Care and relationships (6):
- `petgroom` / `groompet` — NEW: grooming raises cleanliness/happiness and
  condition; persists on the pet.
- `petplay` / `playpet` — UPGRADED: now also tracks grooming needs, bonding
  and milestones instead of a bare XP roll.
- `pettherapy` / `calmpet` — NEW: reduces stress/exhaustion and restores
  condition; refuses a pet that is not stressed.
- `petcare` / `petneeds` — NEW: care checklist (hunger, thirst, energy,
  cleanliness, happiness, health) with the exact command that fixes each.
- `petdaycare` / `daycare` — NEW: persistent daycare placement with a spot,
  placement cost, a timed care window and a collection that pays out care and
  limited progression; no separate pet database.
- `petbondskill` / `loyaltyskill` — NEW: bond milestones unlock companion
  abilities; `!petbond`/`!petlove` feed the same counter.

Collection and activities (8):
- `pethunt` / `petexpedition` — UPGRADED: expedition types, resource rewards,
  rare encounters and injury risk; existing hunting flow preserved.
- `petrescue` / `rescuedpet` — NEW: rescue mission that can create/heal an
  NPC pet as a new owned pet with a clear provenance record.
- `petrare` / `rarepets` — NEW: rare species index, acquisition requirements
  and which rare species the owner does not yet have.
- `petseason` / `petseasonal` — NEW: limited seasonal challenge with a season
  id, claimed flag and one-time reward.
- `pethabitat` / `pethome` — NEW: habitat level/build cost and a living bonus
  applied to care and progression.
- `petcollectionrank` / `collectionrank` — NEW: player collection ranking by
  species diversity, rarity and evolution, using existing Pet rows.
- `petbounty` / `petcontract` — NEW: NPC pet bounty with target species,
  reward and a one-time claimed flag, stored on the pet/player record.
- `petreplay` / `battle replay` — NEW: replay of recorded battle logs with
  turn-by-turn actions, skills and outcomes.

### Equipment integration

- `petoutfit` is upgraded: costumes and General Inventory equipment
  (weapon/armor/shield/accessory/skill book) are referenced on the pet, while
  the item line stays in the owner's General Inventory. Equipping never consumes
  or duplicates the item; `!petoutfit off <pet> <slot|costume>` removes only the
  reference.
- `petequip` is the active-battle-pet selector only and does not touch
  inventories, so it cannot duplicate ownership. It still unequips the previous
  active pet through `Pet.updateMany`.
- `petfeed`/`petwater` remain the original hunger/thirst feeds; the new
  `petcare`/`petgroom`/`pettherapy`/`petdaycare` commands cover cleanliness,
  stress and progression. `petplay` now also raises cleanliness and lowers
  stress.

### Shared rules preserved

- One Pet model, one General Inventory, one Shared Market. No new ownership,
  inventory or market databases.
- Existing pet ownership, XP, levels, evolution, prestige, bond and stones are
  preserved; new fields are additive and initialised in `s()`/defaults.
- Every command uses the existing object contract and `{ reply, react, userDoc,
  event, args }` context, plain array exports, no factories or legacy loaders.
- No duplicate command names or aliases; `huntboss` stays in cmds_3.js.

### Implementation status — complete

- [x] Add additive Pet schema fields and initialise them safely for old pets
  (`models/Pet.js`: personality, awakened/awakenForm, fusionOf/fusionName,
  mutation, mastery, milestones/milestoneClaims, cleanliness, stress, statuses,
  combo/counter/ultimate state, battleLog, daycare, habitat, bondSkills, season,
  bounty, discovered, origin, equipment reference, lastCare/lastGroom/…).
- [x] Add shared helpers: `PERSONALITIES`, `AWAKEN_ABILITIES`, `COMBOS`,
  `ULTIMATES`, `SEASONS`, `BOUNTY_TARGETS`, `ensurePetState`, `personalityOf`,
  `effectivePower`, `battlePowerWithOverhaul`, `grantMilestone`,
  `claimMilestone`, `nextMilestone`, `petNeeds`, `recordBattleLog`, `skillInfo`,
  `findCombo`, `activateCombo`, `activateCounter`, `gainUltimateEnergy`,
  `activateUltimate`, `fusionEligible`, `mutationRoll`, `currentSeason`,
  `bountyBoard`, `petReplay`, and `resolvePetArgs` for names plus trailing actions.
- [x] Group 1 (8): petpotential, petevolution (petevolve upgrade),
  petawakening, petfusion, petmutation, petmastery, petpersonality,
  petmilestone.
- [x] Group 2 (8): petskillinfo, petcombos, petultimate, petcounter, petstatus,
  petweakness, petduelrank, petspar; wired ultimate/combo/counter into
  `runBattle`, battle logs, mastery/`battle_win` milestones and spar mode.
- [x] Group 3 (6): petgroom, petplay upgrade, pettherapy, petcare,
  petdaycare, petbondskill; `petplay` also adjusts cleanliness/stress/mastery.
- [x] Group 4 (8): pethunt upgrade, petrescue, petrare, petseason, pethabitat,
  petcollectionrank, petbounty, petreplay.
- [x] Equipment integration: `petoutfit` references General Inventory items
  without consuming or duplicating them; `petequip` only selects the active pet.
- [x] Per-group syntax, alias, duplicate and behavior checks; integration tests;
  every failure fixed; this file updated.

### Verification run

- `node --check commands/cmds_4.js` — OK after every group and after the final
  action/argument fixes.
- `node --check models/Pet.js` — OK.
- Registry check: 79 commands, all in the `pets` category, no missing required
  fields, no duplicate command names, no duplicate aliases, and all 30 proposal
  names/aliases present (`playpet` added as the `petplay` alias).
- Stub behavioral harness `/tmp/test_pets.js` — 36/36 checks passing. It covers
  the registry, every proposal's happy path, key gates/refusals, fusion source
  consumption, mutation, mastery/personality spending, milestone claims, combo/
  ultimate/counter/status effects, daycare collection, season join/claim,
  habitat build, bounty accept/claim, replays, outfit equipment staying in the
  inventory, and `petinfo` showing the new fields.
- Integration fixes found by the harness: `resolvePetArgs` so multi-word pet
  names do not swallow a trailing action (`!petmastery "Mastery Pet" train`,
  `!petdaycare "Daycare Pet" collect`, etc.); `currentSeason` now handles
  winter across New Year; `petoutfit` no longer consumes costume items.
- Live Mongo/Mongoose/bot runtime was not available in the sandbox; validation
  is syntax plus the stub-loaded registry/behavior harness. A real deployment
  should still run a smoke test against Mongo and the shared battle engine.

---

# iKON-BOT — ECONOMY CATEGORY AUDIT (BUSINESS / CRYPTO / STOCK / INVESTMENT / LOAN)

## Current state

`commands/cmds_2.js` held 55 commands in the `economy` deck and 16 in
`business`. `commands/cmds_11.js` already held 36 `business` commands (jobs,
business creation/sale/employees/inventory/production/expenses/reputation/
taxes/expansion/partnership/rankings/history, six stock commands, eight crypto
commands, and two property-rent commands), and `cmds_7.js` holds the GTA
`!business` command. The audit's job was to find every economy command that is
really a business, crypto, stock, investment or loan command, move it to
`business`, and do so without duplicating a name/alias or changing behavior.

## Result

Moved from `economy` to `business` (4):

| Command | Aliases | Why it belongs in business |
|---|---|---|
| `payday` | `collect`, `income` | Claims business/property income and matured city investments; it is the empire's lump-sum collector and the command that locks `!bizcollect`/`!propcollect` for the day. |
| `loan` | `borrow`, `credit` | City loan origination; the credit system. |
| `debt` | `owed`, `loans` | Outstanding loan/interest view. |
| `repay` | `payloan`, `settle` | Loan repayment. |

Already in `business` and confirmed (no move needed): `invest`,
`investclaim`, `stock`, `bizcollect`, `propcollect` in cmds_2; the cmds_11
stock (`stocklist`, `stockinfo`, `stockprices`, `stockpnl`, `stockhistory`,
`stockrankings`), crypto (`cryptoinfo`, `cryptobuy`, `cryptosell`,
`cryptowallet`, `cryptoholdings`, `cryptopnl`, `cryptorankings`,
`cryptohistory`), job and business commands; and the cmds_7 GTA `!business`
command.

After the move: `economy` 51, `business` 57 (20 in cmds_2, 36 in cmds_11, 1
in cmds_7). The global registry is 537 commands / 790 aliases; the four
pre-existing conflicts are unchanged (`dailyquests`, `equip`, `scrap`,
`promote`) and no new conflict was introduced.

## Reviewed and kept in economy (borderline)

The remaining 51 economy commands were keyword-audited. These mention the
domains only as part of a generic wealth/bank/currency feature, so they stay:

- `balance`, `networth` — net-worth/tier reports. `networth` also reports
  business/property income; it is a wealth overview, not a business command.
  It remains an opportunistic collector on ready timers; the payday lock
  implemented earlier covers `!bizcollect`/`!propcollect` as accepted.
- `buy` — black-market gear purchase; the "stock" hit is shop inventory prose,
  not the stock market.
- `interest` — vault interest (3%/day), not an investment product.
- `coin`, `coinbuy`, `coinsell`, `coinleaderboard` — the premium-coin faucet.
  The crypto trading commands themselves (`cryptobuy`/`cryptosell`/…) are in
  business; these convert K-Cash to/from the premium coin that crypto uses.
- `bank`, `deposit`, `withdraw` — bank vault operations, not business assets.
- `pension` — retirement savings with its own `pension` schema field and
  compound interest; it is not connected to the `investment`/business/loan
  systems and stays a treasury/savings command.
- `insurance`, `rob`, `auction`, `charity`, casino/gambling, gathering,
  transfers, and the owner commands are unrelated to the five domains.

## Documentation fixes

- `bot/categories.js` business hint now names `!payday`, `!loan`/`!repay` and
  uses the real `!cryptoinfo` command (the old `!crypto` word did not exist).
- The `invest` hint and reply now point at `!investclaim`; the old
  `!invest claim` text named a subcommand that does not exist. The same pass
  corrected stale limits in the moved commands: `!loan` now states the real
  250,000–5,000,000 range, and `!invest` states its real 1,000,000 minimum.

## Verification run

- `node --check commands/cmds_2.js` and `node --check bot/categories.js` — OK.
- `/tmp/test_economy_audit.js` — 35/35: category placement, aliases, no
  duplicate names/aliases in cmds_2, invest/loan hint accuracy, loan
  minimum/maximum and refusal while outstanding, partial/full repay, debt
  views, and payday still claiming business/property/investment and locking
  the collectors.
- `/tmp/test_payday.js` — 20/20 payday/collector regression still passes.
- `/tmp/global_registry.js` — 537 commands / 790 aliases; categories
  `economy: 51`, `business: 57`; the only conflicts are the four pre-existing
  ones, with no new aliases or names.
- Live Mongo/Mongoose/bot runtime still unavailable in the sandbox; validation
  is syntax plus stub-loaded registry/behavior harnesses. A real deployment
  should smoke-test `!payday`, `!loan`, `!debt`, `!repay` and the deck filters.
## Cohesion audit — all 57 business commands

The second pass treated the category as one system rather than 57 loose
commands. It unified the duplicated job and stock tables, centralized the
business/property income formula, and replaced simulated outputs with real
state. Every command still returns output; the audit also asserts the
interesting behaviors (payoff/injury/XP/titles, payday lock, upgrade maths,
employee/expansion flow, rentals, crypto persistence, one stock market).

### Shared systems extracted

- `commands/jobsdata.js` — one `JOBS` table, `CONTRACTS`, `rollShift` and
  `recordShift` used by both `!work` and `!joblist`/`!jobaccept`/`!jobwork`.
  Trader pays/loses the 10% stake; hunter/hacker injuries pay no wage and a
  fine (hacker 500–1,500, hunter 750) and halve XP; all paths grant XP and
  titles through `bot/xp.js`, update `rpg.stats.work` and the 5-minute shift
  cooldown. `recordShift` now returns `ok: true` (it previously omitted it,
  so both commands paid and then reported “not employed”).
- `commands/bizcommon.js` — one `BUSINESSES`/`PROPERTIES` lookup (id or name),
  one `bizIncomeOf` formula (catalogue base × level × upgrades × employees ×
  the 1.5 boost), `planUpgrade`/`applyUpgrade`, and `collectOwned` used by
  `!bizcollect`/`!propcollect`. Income always uses the catalogue base, never
  an inflated `income` snapshot. Collectors skip GTA entries (`src: 'gta'`)
  and refuse after a same-day `!payday`.
- `commands/stocks.js` — one ticker table (IKON/PET/GTA/MINE/BANK/CAS/FOOD/
  TECH/REAL) and one hourly-drifting price cache used by `!stock` and
  `!stocklist`/`!stockinfo`/`!stockprices`/`!stockpnl`/`!stockrankings`.
- `bot/xp.js` — the shared `TITLES` ladder and `grantXp` (levels + titles);
  `commands/cmds_3.js` imports it instead of keeping a local copy, and
  `career` uses `xp.xpNeeded` instead of the old wrong `100*(level-1)^2`
  formula.

### Bugs fixed

- `!jobwork` had a stub XP hook (`{ addXP: () => {} }`), paid trader 0
  (`pay: [0,0]` multiplied by 2/0.5), paid full wages after hunter/hacker
  injuries, and used a private job table. All replaced by `jobsdata`.
- `!work` wrote `userDoc.xp` directly (no level-ups/titles), had a nonexistent
  `spend()` helper on the trader-loss path, and fined but still paid injuries.
  It now uses `jobs.recordShift` and the shared credit/debit/XP helpers.
- `bizlist`, `bizinfo`, `bizupgrade`, `proplist`, `propbuy`, `propupgrade`,
  `propinfo` and `!networth` auto-collected on view/upgrade, bypassing the
  payday lock and paying income without a collect command. Removed from the
  read/upgrade paths; only `!payday`/`!bizcollect`/`!propcollect` pay.
- `propupgrade`/`propcollect` used the stored `prop.income` as the base and
  then overwrote it, compounding income after the first upgrade. Upgrades now
  use `planUpgrade`/catalogue base and never write the snapshot;
  `propstatus`/`propinfo` also use the catalogue base.
- `bizexpansion` multiplied `biz.income` but the collector ignored it, and
  `bizemployee` claimed a boost without applying one. Both now flow through
  the shared formula; the harness asserts employee and expansion income.
- `bizsell`/`bizexpansion`/`bizemployee` resolved owned entries by exact id,
  so multi-word names (“pawn shop”) failed. They use `bizcommon.resolveBiz`/
  `findCatalogBiz` (id or name).
- `bizrankings` summed stored `income` snapshots and included GTA entries; it
  now aggregates live catalogue income and skips GTA. `proprankings` was a
  random leaderboard; it now ranks real property owners by daily income.
- `stockpnl`/`cryptopnl` were random ±1000 with no holdings; they now report
  real portfolio value/cost basis/P/L (crypto is 1:1 at par, so `cryptopnl`
  is an honest holdings/par-value display, not a fake price P&L).
  `stockrankings`/`cryptorankings` were simulated leaderboards; they now read
  real holdings. The two stock modules had disjoint tickers; they share
  `commands/stocks.js` now.
- `crypto`, `property.rented` and `business.partnerships` were absent from the
  User schema, so Mongoose strict mode stripped them. The schema now has
  `crypto: Map`, `property.rented` and `business.partnerships`. The crypto
  commands also now normalize the Map (reads/writes via `Map.get/set`), since
  bracket access/`Object.entries` do not expose a Mongoose Map.
- `rentproperty`/`rentcollect` were a free-income hole with no cost, cooldown
  or expiry and wrote to a stripped path. They now charge an upfront fee
  (2% of price for 7 days, 1–30 days), pay once per day per lease, and
  expire/remove leases; `rentcollect` reports per-property rent.

### Verification

- `/tmp/test_business_cohesion.js` (new) — 124/124: all 57 commands produce
  output (including the GTA `!business`), job trader/injury/XP/title and
  `!work`↔`!jobwork` sharing, payday lock on reads/upgrades/collectors,
  business/property upgrades ignoring inflated snapshots, employee/expansion
  income flow, crypto Map persistence, rental fee/cooldown/expiry, and one
  stock market across both modules.
- `/tmp/test_payday.js` — 20/20, `/tmp/test_economy_audit.js` — 35/35,
  `/tmp/test_pets.js` — 36/36 still pass.
- `node --check` on all changed modules — OK.
- `/tmp/global_registry.js` — 537 commands / 790 aliases; `business: 57`,
  `economy: 51`; only the four pre-existing conflicts (`dailyquests`,
  `equip`, `scrap`, `promote`), no new duplicates.

### Accepted quirks / notes

- `!networth` remains an opportunistic collector on ready timers before the
  payday lock; after payday the collectors refuse, so it cannot double-pay.
  It is a wealth report, not a collect command.
- `bizreputation` is an intentionally simulated fun score with no mechanical
  effect; its metadata says so.
- Crypto trades 1:1 at par by design, so `!cryptopnl` reports units/par value
  rather than a fabricated price P&L. Live Mongo/Mongoose smoke testing is
  still recommended before deployment (the sandbox has no Mongo/mongoose).

## All-command audit — all 537 commands

The category audits covered the business/economy/pets surfaces. This pass
loaded every command in `commands/` with the database, API and external
dependencies stubbed, then exercised each handler three ways: with a populated
user and plausible arguments, with no arguments, and with a deliberately
invalid argument (`test`). The harness is `/tmp/test_all_commands.js`; it fails
on any handler that throws or silently returns nothing.

### Result

- Plausible arguments: **537/537 answered, 0 thrown**.
- No arguments: **537/537 answered, 0 thrown**.
- Invalid argument `test`: **537/537 answered, 0 thrown**.
- Kingdom lifecycle: **11/11** (create → join → donate → roster/info → war →
  board → kick → leave → disband), including treasury conservation and the
  one-war-per-hour rule.

### Bugs found and fixed

- **The whole kingdom deck was dead.** The ten `!kingdom*` commands referenced
  a `Kingdom` model, `FOUND_COST`/`KNIGHT_DONATION`/`MAX_MEMBERS`/war
  constants, `myKingdom`, `kingdomOf`, `fee`, `memberRow`, `levelOf`, `rankOf`,
  `cardLines`, `addXp` and `resolvePerson` that existed nowhere. Added
  `models/Kingdom.js` (roster, treasury, xp-derived level, war/donation stats,
  open/closed, last war) and `commands/kingdomcommon.js` (lookups, fee with a
  true debit, ranks, level curve, card lines, person resolution), and wired
  them into `cmds_7`. Founding, joining, donating, ranking, warring, kicking,
  leaving and disbanding now work and persist through the model.
- `!moneylaunder` destructured no `args`, so every laundering attempt threw
  `args is not defined`; the destructure now includes it.
- `!gtaduel`, `!gtapvp` and `!stealweapon` (and the other GTA target commands)
  called an undefined `targetOr`. Added the shared resolver to `cmds_7`, using
  the same `bot/target` order and the same usage/not-found text as the other
  modules.
- `!fishmap` and `!huntmap` shadowed the imported `rarity` namespace with the
  loop's rarity string, so `rarity.rank(rarity)` threw. The tuple element is
  now `tier` and the display still prints it.
- `!petstats` called `skipCooldown()` without destructuring it, throwing only
  on the "no such pet" path. It now receives the hook like the other pet
  commands.
- `!unsave` crashed when an old document had no `saved` Map. It now
  initializes an empty Map before checking/deleting.
- `!hack` is a ~10-second staged prank by design (twelve delayed messages);
  the audit harness allows 15 s for it. It replies immediately and is not a
  hang.

### Verification

- `/tmp/test_all_commands.js` — 537/537 plausible, 537/537 empty, 537/537
  invalid-argument, plus the 11/11 kingdom lifecycle.
- `/tmp/test_business_cohesion.js` — 124/124, `/tmp/test_payday.js` — 20/20,
  `/tmp/test_economy_audit.js` — 35/35, `/tmp/test_pets.js` — 36/36.
- `node --check` on every changed/new module — OK.
- `/tmp/global_registry.js` — 537 commands / 790 aliases / 15 categories;
  `business: 57`, `economy: 51`, `kingdom: 10`; only the four pre-existing
  conflicts (`dailyquests`, `equip`, `scrap`, `promote`).

### Accepted notes

- The Kingdom schema is new, so a live Mongo smoke test (create → donate → war
  → disband) is still worth running before deployment; the sandbox has no
  Mongo/mongoose. The helper logic is covered by the in-memory lifecycle test.

---

## Merge/delete batch: retire duplicates, keep every old name working

The audit report (`/artifacts/command_merge_delete_audit.md`) proposed
superset merges and alias shadows. This batch implements the low-risk,
alias-preserving ones. **No command was deleted without moving every one of
its aliases and its documented name onto the keeper.**

### Retired commands (now aliases of their keepers)

| Retired | Keeper | Aliases moved onto the keeper |
|---|---|---|
| `!bizexpansion` | `!bizupgrade` | `expandbiz`, `bizexpansion` |
| `!cryptowallet`, `!cryptoholdings` | `!cryptopnl` | `cryptobal`, `coinwallet`, `cryptoports`, `cryptobalance`, `cryptowallet`, `cryptoholdings` |
| `!stocklist` | `!stockprices` | `stockboard`, `stocklist` |
| `!skillslist` | `!skill` | `skilllist`, `allskills`, `skillslist` |
| `!addself` | `!addmoney` | `selfmoney`, `adminmoney`, `addtome`, `addself` |
| `!gtacinfo`, `!gtacmembers` | `!cartel` | `gtacard`, `cartelinfo`, `gtaccrew`, `cartelmembers`, `gtacinfo`, `gtacmembers` |
| `!kingdominfo`, `!kingdommembers` | `!kingdom` (`info <name>` / `members <name>`) — **superseded by upstream dc07e0c**, which removed the whole kingdom category | `kinfo`, `kmembers`, `kingdominfo`, `kingdommembers` |
| `!gcsettings` | `!groupinfo` | `gclocks`, `gcconfig`, `gcsettings` |
| `!healme` | `!heal` (`!heal free` / `!healme`) | `hp`, `clinic`, `healme` |

`!addmoney` now accepts a single numeric argument as a self-bless
(`!addmoney 5000`), so the old self-target behaviour is preserved without a
second command. `!heal` has a free once-per-hour mode: `!healme` (the alias)
or `!heal free` uses the academy medic; otherwise the potion/500-coin path is
unchanged. The free timer is the old `timers.healme` field.

### Behaviour fixes in the same batch

- `!tournament` entry charge corrected from 50,000 to the documented 500
  K-Cash (`game:tournament_entry`).
- `!gtaheist` comment corrected: the daily stamp is written before the bust
  roll, so a failed attempt also consumes the day (deliberate "once a day
  attempt").
- `!bizupgrade` and `!propupgrade` printed `plan.after` (undefined → 0) instead
  of the income returned by `applyUpgrade`; both now print the real post-upgrade
  income. The old `!bizexpansion` output used the return value, so this also
  restores that number.
- `!stock`/`!stock list` and `!stockprices` now share one renderer
  (`stocks.stockBoard`), so the plain list cannot drift from the price board.
- `!cartel` default card gained the full roster and the caller's rank (the old
  `!gtacinfo`/`!gtacmembers` content), and documents `!cartel info`.
- `!kingdom` gained `info <name>` and `members <name>` subcommands with the
  old reports' content; the stale `!kingdominfo`/`!kingdommembers` mentions in
  other outputs were repointed.
- `!groupinfo` gained `!gcsettings`' full settings section (flood, anti-link,
  anti-raid, warzone, lockdown, auto-download, broadcasts, disabled count) and
  the stale cross-references were repointed to `!groupinfo`.
- README's command table now lists `!groupinfo` for the merged group-settings
  command.

### Alias shadows resolved (pre-existing, now 0)

- `!dailyquests` → renamed the `!quests` alias to `questboard`; the RPG
  `!dailyquest` keeps `dailyquests`.
- `!equip` removed from `!gtaequip` (RPG `!equip` wins); `gtaselect` covers
  the GTA intent.
- `!scrap` removed from `!gtaremove` (salvage wins); `gtachopshop`/
  `gtascrap` cover the GTA chop-shop intent.
- `!promote` removed from `!rankup` (group promotion wins); `rankup` remains.

### Verification after the batch

- `/tmp/test_all_commands.js` — **509/509** plausible, 509/509 empty,
  509/509 invalid-argument, 0 metadata gaps, 0 throws. The kingdom lifecycle
  block was removed with the upstream category deletion; the cartel roster/rank
  check and all 10 remaining retired-alias checks pass, and `!healme` still
  produces the free clinic.
- `/tmp/test_business_cohesion.js` — **120/120** (updated: 53 business
  commands after the four retirements, shared nine-ticker board, and the
  corrected upgrade income).
- `/tmp/test_payday.js` — 20/20, `/tmp/test_economy_audit.js` — 35/35,
  `/tmp/test_pets.js` — 36/36.
- `/tmp/global_registry.js` — **509 commands / 771 aliases / 14 categories,
  0 conflicts** (business 53, economy 50, gta 44, group 43, rpg 53, pets 79,
  and the rest unchanged; the kingdom category is gone upstream).
- `node --check` on every edited module — OK.

### Integration with upstream dc07e0c

The remote gained a commit that removed eight GTA commands (`gtawork`,
`gtacarbon`, `gtacrash`, `gtadaily`, `gtaduel`, `gtapvp`, `moneylaunder`,
`gtabankrob`) and the entire kingdom command/category. This batch was rebased
onto it. The `cmds_7.js` conflict was resolved in favour of the upstream
removal: the kingdom command and its `info`/`members` subcommands are gone,
and the stale kingdom references in that block were removed with it. Every
non-kingdom merge in this batch (bizupgrade, cryptopnl, stockprices, skill,
addmoney, cartel roster/rank, groupinfo settings, heal free mode) survived
the rebase, and the full suite was rerun afterward.

## Global wiring audit (all 509 commands)

Method: `WIRE=1 node /tmp/test_all_commands.js` scans every command's
description/usage/hint for `!command` references and resolves them against the
live registry and alias map; `CATEGORY=rpg` narrows the same check to one
deck. Execution is the existing plausible/empty/invalid pass.

### Result

- Dangling references: **0** (was 4 before this audit).
- Outward wiring: 190/509 commands reference at least one other command;
  148/509 are referenced by at least one other command. The remainder are
  standalone roots or utility/admin commands (or wired in code without a
  `!command` mention) — not missing output: 509/509 still answer in all
  three argument passes.
- RPG: 53/53 outward, 28/53 inbound, 25 entry points, 0 dangling.

### Fixes found and applied

- `!dare` told users to reply `!darego` / `!gostop`, which are not commands;
  the implementation accepts `!dare done` / `!dare no`. Both the description
  and hint now say that.
- `!fish` and `!gamble` hints cited `!daily`; the claim command is
  `!claim daily`. Both now cite that.
- `!ping2` hint cited a non-existent `!ping`; it now compares against "a bare
  process ping" instead.

## RPG category audit (53 commands)

Method: loaded the live registry, filtered `category === 'rpg'`, and ran every
command three ways (plausible args, no args, invalid `test`) with the DB/API
stubbed; then scanned each command's description/usage/hint for `!command`
references and resolved them against the live registry + alias map.

### Result

- Output: **53/53** answered with plausible args, 53/53 with no args,
  53/53 with invalid args — 0 silent, 0 throws, 0 metadata gaps.
- Wiring: **53/53** commands reference at least one other command;
  **0 dangling references**. 28/53 are referenced by at least one other RPG
  command; the remaining 25 are entry points (`!rpg`, `!battle`, `!duel`,
  `!quest`, `!stats`, `!mentor`, `!battlepass`, `!weeklyquest`, ...), which
  is expected for root commands.
- The category is coherent: battle/duel/exam/rankup/train, quests/bounties/
  weekly/daily, pets/fighters, shop/equip/unequip/heal, and the pass/stats
  views all share the `rpg(userDoc)` state and the same helpers
  (`xpReward`, `coinReward`, `grantXp`, `claimLeft`, `getAttributes`).

### Fixes found and applied

- Four RPG hints still pointed at the removed `!inventoryrpg`
  (`!heal`, `!equip`, `!unequip`, `!salvage`); they now point at the general
  `!inventory` that replaced it.
- `!mentor` said "claim `!daily` or `!hourly`"; it now says
  "`!claim daily` / `!claim hourly`", matching its own advice and the claim
  command.
- `!weeklyquest` and `!battlepass` hints described their loops without command
  names; they now name `!train`, `!battle`, `!duel`, `!quest` and
  `!battlepass claim`, so the wiring is visible in-help.

### Harness

`/tmp/test_all_commands.js` now supports `CATEGORY=rpg` and prints a wiring
report (outward references, dangling refs, inbound/entry points). The full
suite still passes: 509/509 commands, business 120/120, payday 20/20,
economy 35/35, pets 36/36, registry 509/771/14/0 conflicts.

### Still a product decision (not merged)

`!rpg` vs `!profile`, `!petskillinfo` vs `!petskill`,
`!petpotential` vs `!petevolution`, `!coinflip` vs `!coinflipcall`, and
`!crime` vs the GTA crime commands are complementary loops/fields, not
duplicates. They stay separate until a designer decides to fold one into the
other.

## RPG fix/merge pass — remove duplicates, merge overlapping commands

### Removed (were their own commands, now dead or absorbed)

- `!dailyquest` — duplicate of `!quest` (daily loop lives there).
- `!bossseed` — no engine, no response, never referenced; `!boss` owns boss
  hunting.
- `!tournament` — the real tournaments live in `!raid` / `!expedition` /
  `!huntboss` and in `commands/cmds_10.js`; the RPG stub duplicated them
  without a world.
- `!reputation` — a counters-only view with no action; `!profile` reports the
  same numbers on the ID card.

### Merged into their keepers (old names now aliases, so no regression)

| Old command | Keeper | What the keeper now does |
|---|---|---|
| `!attack`, `!at` | `!battle` | `!battle quick` / quick mode: 70% strike, 1 stamina, crits, no monster. `!battle` aliases `fight`, `attack`, `at`. |
| `!title`, `!titles` | `!profile` | `!profile title` (no arg) lists the full title table with ownership/next unlock; `!profile title <name>` equips; aliases `title`/`titles`. |
| `!stamina`, `!sta` | `!profile` | `!profile stamina` shows the energy bar and refill countdown; aliases `stamina`/`sta`. |
| `!stats`, `!mystats` | `!profile` | `!profile stats` shows the fight record; aliases `stats`/`mystats`. |

`!profile` now branches on `entered` (alias name) before its subcommands, and
`!profile title` with no argument renders the full table instead of the old
one-liner, because the removed `!title` block supplied it.

### Bug fixes found by reading the merged code

- `!rankup` checked only level/XP before setting `examRank`, so it could skip
  an exam. It now requires the matching exam for the *current* rank
  (`rank === 0 || rank < next.rank - 1` is blocked) and still advances
  D → C after the matching exam; the message names the exam to take.
- `!duel` staked 100,000 each against documented 1,000. Now `const stake =
  1000`; the pot is 2,000 and the payout is halved, matching `!battle`.
- `!simulate` paid 500–2,000 while `!battle` paid 1,000–4,000. Now
  `coinReward(userDoc, 1000)` / `(…, 4000)` so the simulated band matches the
  real battle payout.
- `!craft` wrote `equipped[id] = { emoji, name }` (object) while `!equip`
  wrote `equipped[id] = true` (boolean), and `!craft` never checked inventory
  for materials it was supposed to consume. Craft now writes the same object
  shape as `!equip`, adds the result to the pack, and its hint says
  "`!unequip` to stow it". `!equip` also returns the replaced item to the
  pack instead of silently dropping it.
- `!equip` read `meta` before declaring it (a temporal-dead-zone throw) and
  had no swap path. It now declares `meta` first, replies "ALREADY EQUIPPED"
  for the same item, and deletes the previous slot while returning that piece
  to the pack when swapping gear.
- `!unequip` deleted the equipped entry without returning the item to
  `!inventory`. It now ensures the item is in the pack (`addItem` if missing)
  and clears `data.equipped`.
- `!rpg` printed `⚙️ undefined` for boolean-equipped entries (and would print
  `undefined` for any legacy value). It now normalises booleans through a gear
  label table and reads any `entries()`-style map, so `!rpg` renders
  `⚔️ iKON Sword` for both `true` and `{ emoji, name }`.
- `!dungeon` docs said three stages and "1 stamina per stage". Code is 2–5
  stages scaled by level and costs 1 stamina for the whole run; description
  and hint now say that.
- `!train attr` deducted stamina before checking for unspent points, then
  printed "TRAINING COMPLETE (ATTR)" with no reward. The guard now runs
  before the deduction, leaves stamina untouched, and still returns a clear
  message when there is nothing to spend on.
- `!rpg` next-step said "Buy a sword with `!buy potion`"; it now suggests
  crafting (or buying) a sword and equipping it.

### Harness additions

`/tmp/test_all_commands.js` now also checks:

- Every merged alias resolves to its keeper and executes a non-empty answer
  (`attack`/`at` → `!battle`, `title`/`titles` → `!profile`, `stamina`/`sta`
  and `stats`/`mystats` → `!profile`).
- Targeted regressions: rankup blocked without the exam and allowed with the
  matching exam; simulate shows the 100,000–400,000 band; `!rpg` renders
  boolean/object gear without `undefined`; `!unequip` stows and returns the
  item; equipping a second item swaps the first out and returns it to the
  pack; craft guards missing materials; `!duel` pot is 2,000; `!train attr`
  with no points does not spend stamina; `!profile stats`/`!profile stamina`
  subcommands work.

### Final verification

- Full harness: **484/484** commands answered, 0 silent, 0 throws, 0
  metadata gaps; RPG-only run: **45/45** answered, 0 silent, 0 throws,
  wiring 45/45, referenced 27/45 (the rest are entry points).
- Business cohesion 120/120, payday 20/20, economy audit 35/35, pets
  27/27 (7 checks skipped for commands removed by a later upstream cleanup),
  global registry **484 commands / 754 aliases / 14 categories / 0 conflicts**.
- All merged old names still work, and the tree has no duplicate command
  definitions or alias conflicts.

The final counts reflect the rebase onto the remote commits
(`5dcb321` farm reclassification, `6166506` petfight/petbattle alias fixes,
`652393d` pet cleanup removing 13 pet commands, `71dda45` payday lock,
`e7ce241` duplicate `!coinflipcall` removal), which landed after the
501-command count in the notes above. `!petpotential`,
`!petawakening`, `!petstatus`, `!petduelrank`, `!petgroom`, `!pettherapy` and
`!petdaycare` no longer exist; the pet harness skips their checks and keeps
covering the remaining pet commands. `!coinflipcall` is also gone, so the
`!coinflip` vs `!coinflipcall` note above is now moot.

## Pending investment system fix

- Bug: `!invest` treated an investment whose 24h had already matured as
  "no active investment" and overwrote the record, silently discarding the
  matured payout (1,000,000 at 1.5x became 0 when the user reinvested).
- Fix: before placing a new investment, `!invest` pays out a matured but
  unclaimed investment (coins + payout, `economy:invest_claim` ledger entry
  with `auto: 'on reinvest'`) and says so in the reply. This happens before
  the wallet check so a matured payout can cover the new investment. A
  still-pending investment still blocks reinvestment with the time remaining,
  and an incomplete record with no maturity time is refused instead of
  overwritten. `!investclaim` still refuses early, pays exactly once, and a
  second claim refuses.
- `/tmp/test_pending_invest.js` (28 checks) covers: payday leaving a pending
  investment alone with no collector lock, expired investment auto-claimed
  on reinvest with the payout preserved, a matured payout covering an
  otherwise unaffordable new investment, pending blocking reinvest, early
  claim refusal, single payout, and no double pay.
- Full suite still green: 484/484 commands, payday 20/20, business 120/120,
  economy 35/35, registry 484/754/14/0.

## Pet command fixes (trainpet, petgym, petrevive, petrename, petoutfit/petunequip and others)

- Systematic reply bug across cmds_4.js: 49 pet commands ended their reply with
  `, + \`🔫 ...\`,\n      event.messageID,`, so `say(text, replyTo, label)` was
  called with `replyTo = NaN` (unary plus on a string) and the real
  `event.messageID` was silently dropped as the label. ws3-fca then stringified
  NaN as the reply-to id and Facebook rejected the send — these commands
  reacted but never delivered their message. Removed the stray argument from
  all 49 sites: trainpet, petrevive, petrename, pettrade, petboost, petbond,
  petevolution, petfusion, petbreed, petaccept, petfight, pethunt, petmood,
  petoutfit, petultimate, petrebirth/prestige paths and the rest of the pet
  category. Verified by execution: every one of the 484 commands now answers
  with output and 0 throws.
- `!trainpet`: deducts 15 hunger, grants XP, levels up and reports power
  change; refuses hungry pets. Previously replied with NaN reply-to (silent).
- `!petrename`: costs 500, renames 1–30 chars, refuses dead pets. Previously
  silent on success; also calls `skipCooldown()` on the no-pet path like the
  other pet commands.
- `!petrevive`: 20,000 + 1 Revive Crystal, or 50,000 alone; refuses the poor,
  restores hunger/thirst and clears isDead, and does not overwrite a pending
  (not-yet-expired) dead record. Crystal discount path verified.
- `!petoutfit` (equip pet): equips costumes and weapon/armor/shield/accessory/
  skillbook slots from General Inventory without consuming or duplicating
  items; `off <pet> [slot|costume]` stows them back. Previously silent.
- `!petunequip`: clears the equipped battle pet slot, or reports none equipped.
  Previously silent on the clear path.
- `!petgym`: daily guild boss volley — spends stamina, deals damage, pays coins
  + XP, evolves, clears the boss when killed; reports "No guild hall" when the
  chat has no Group record. No-guild path verified.
- Harness `/tmp/test_pet_fix.js` (20 checks) covers trainpet, petrename,
  petrevive (poor / full price / crystal / no dead pet), petoutfit (list,
  equip costume, equip slot, off slot, off costume), petunequip (none, clear)
  and petgym (no guild hall): 20/20.

Full suite unchanged and green: 484/484 commands answered, payday 20/20,
business 120/120, economy 35/35, registry 484/754/14/0.

## Pet command verification: adopt and petsafe

Verified both commands work correctly after the reply-to fix (commit 6052d9c):

- `!adopt starter`: costs 1,000, creates a Tiny Dragon with isSafe ON, power 110.
- `!adopt` when poor: refuses with the 1,000 cost message.
- `!adopt` at 5-pet zoning limit: refuses and points at `!petrelease`.
- `!adopt <unknown id>`: refuses with "Unknown pet" and points at `!petlist`.
- `!adopt titanprime` at level 1: refused by the rarity gate (Level 100 required, divine).
- `!petsafe` with no pet: refuses with "no pet to protect".
- `!petsafe` status (no arg): shows current ON/OFF mode.
- `!petsafe on`: charges 500/day rent, locks pet down.
- `!petsafe on` same day: "already paid today", no second charge.
- `!petsafe on` when poor: refuses, pet stays EXPOSED.
- `!petsafe off`: exposes pet, waives rent.
- `!petsafe off` when already off: refuses with "already UNSAFE".

Harness `/tmp/test_adopt_petsafe.js`: 15/15 passed. Full suite unchanged: 484/484 commands answered, 0 silent, 0 throws, 0 metadata gaps; payday 20/20, business 120/120, economy 35/35, registry 484 commands / 754 aliases / 0 conflicts.

## Reply-to (messageID) bug fix across all command modules

- Systematic bug: 21 command reply() calls ended with a stray
  `, + \`🔫 _In iKON City, a pet is family — and family fights back.\`,\n`
  argument before `event.messageID`. The `say(text, replyTo, label)` helper
  received `replyTo = NaN` (unary `+` on a string), so Facebook rejected the
  send — commands reacted but never delivered their message.
- Fixed in: cmds_2.js (beg), cmds_3.js (profile), cmds_4.js (49 pet commands
  including trainpet, petrevive, petrename, petoutfit, petgym), cmds_6.js
  (group/pending commands), cmds_7.js (gtamission overview, gtastart,
  gtastats, and other GTA commands).
- gtamission specifically: `!gtamission` with no args (overview showing all
  missions) now delivers its message. `!gtamission list`, `info`, `status`,
  `abandon`, `history`, `rewards` all respond correctly.
- All regression suites green: 484/484 commands answered, 0 silent, 0 throws,
  0 metadata gaps; payday 20/20, business 120/120, economy 35/35, pets 27/27,
  adopt/petsafe 15/15, pending-invest 28/28, gtamission 11/11.
- Registry: 484 commands / 754 aliases / 11 categories / 0 conflicts.

## GTA mission payout rebalance (×100) — GTA stays the highest-paying category

- Goal: GTA missions must remain the highest-paying category across all commands.
- Change: added two zeros (×100) to every GTA mission payout in `MISSIONS_15`
  (`commands/cmds_7.js`, 16 missions). Each `reward: [k(min), k(max)]` authored
  minimum and maximum was multiplied by 100, e.g. Getaway `k(12000)–k(30000)`
  → `k(1200000)–k(3000000)` and Vault Prep `k(14000)–k(30000)` →
  `k(1400000)–k(3000000)`.
- Scale note: the economy reads `k()` at `ECONOMY_SCALE = 1000`
  (`bot/content.js`), so the new GTA maximum is `k(3,000,000)` =
  **3,000,000,000 K-Cash** (Getaway and Vault Prep both cap at 3B).
- Scan: every other category's authored payout was checked against the new
  3B GTA maximum. None exceeds it:
  - `claim monthly` = `k(400000)` = 400M
  - business income (max, Luxury Hotel Chain) = `k(2000000)` = 2B/cycle
  - property income (max) = `k(1000000)` = 1B/day
  - `coinReward`-based RPG payouts (max authored base 100,000) = 10M × mult
  - HARD_MISSION max = `k(200000)` = 200M
  - All `k()` args above 3,000,000 are item/shop prices (money spent), not payouts.
- Result: **no other-category payout exceeds the GTA maximum, so no reduction
  was required.** GTA missions (3B max) are now the highest-paying category,
  ahead of business income (2B/cycle) and claim monthly (400M).
- Verification: `node --check commands/cmds_7.js` OK; all regression suites
  green — 484/484 commands answered (0 silent, 0 throws), gtamission 11/11,
  payday 20/20, business 120/120, economy 35/35, pets 27/27, adopt/petsafe
  15/15, pending-invest 28/28, registry 484 commands / 754 aliases / 11
  categories / 0 conflicts.

## Business/property requirements enforcement + investment commands + cooldown rebalance

### Business/property level gates (level + requires)
- `commands/bizcommon.js` now imports and re-exports `meetsRequirements` from
  `bizdata.js` so buy commands can enforce requirements.
- `commands/cmds_2.js`:
  - `!bizbuy` calls `meetsRequirements(userDoc, key, ownedBizIds)` before the
    purchase and refuses with the requirement reason if unmet.
  - `!propbuy` calls `meetsRequirements(userDoc, key, [...ownedBizIds, ...ownedPropIds])`
    before the purchase and refuses with the requirement reason if unmet.
  - `bizdata.js` already defines `level` and `requires` on every BUSINESS and
    PROPERTY catalog entry (diner L1 → luxury hotel chain L100 with chain
    requires; apartment L1 → private island chain L100), with incomes increased
    proportionally, and exports `meetsRequirements()`.

### New investment commands (`commands/cmds_2.js`)
- `INVESTMENT_TYPES` table added at module scope: `safe` (bonds, 24h, 2–8%),
  `balanced` (fund, 24h, 5–18%), `aggressive` (growth, 48h, 10–35%). min/max
  are raw coin amounts; `loss` is the total-loss probability tier.
- `!investlist` (aliases: `investtypes`, `investments`): lists tiers with
  min/max, lock hours, avg return and description; shows active investment
  status if one exists. Cooldown 10s.
- `!invest <amount> [safe|balanced|aggressive]` (default: balanced): places an
  investment with type-specific min/max, auto-claims a matured previous
  investment before placing a new one, rolls outcome by type probabilities,
  sets `expiresAt` by type hours. Cooldown 86400s (24h).
- `!investcancel`: cancels an active investment with a 25% early-exit fee,
  refunding 75% of principal. Cooldown 300s.
- `!investclaim` reply updated to show investment type.

### GTA mission cooldown rebalance (`commands/cmds_7.js`)
- Every `MISSIONS_15` entry now has a `cooldownHours` field:
  - Easy missions (taxi, newscart, dougrun): 4h cooldown, increased payouts.
  - Medium missions (drugrun, streetrace, cargodelivery, smuggling, carsteal,
    forgery): 12h cooldown, increased payouts.
  - Hard/Extreme missions (bankheist, vehicleast, assassination, policeescape,
    getaway, hostage, heistprep): 24h cooldown, increased payouts.
- `g()` initializes `t.missionCooldowns = {}` for per-mission tracking.
- `!gtamission start` checks `t.missionCooldowns[m.id]` before starting and
  sets `t.missionCooldowns[m.id] = Date.now()` on completion/failure.
- `HARD_MISSION` (The Vault Coup): `cooldownHours: 24`, command cooldown
  `86400s`, increased reward `[k(45000), k(60000)]`, and sets
  `t.missionCooldowns['coup']` on completion/failure.

### Hard missions elsewhere (`commands/cmds_2.js`, `commands/cmds_3.js`)
- `!heist`: cooldown `86400s` (24h), payout `k(75000)–k(225000)`,
  loss `k(45000)`, hint updated.
- `!weeklyquest`: cooldown `86400s` (24h).
- `!exam`: cooldown `86400s` (24h).
- `!rankup`: cooldown `86400s` (24h).

### Pet command cooldown rebalance (`commands/cmds_4.js`)
- `!pethunt`: cooldown `21600000ms` (6h), base catch payout `2000` (+`8000`
  rare), loot `rand(1000,4000)` scaled.
- `!petheist`: cooldown `21600000ms` (6h), haul `rand(60000,240000)`.
- `!petexplore`: cooldown `7200000ms` (2h), internal `lastExplore` gate
  `7200000ms`, coins `rand(3000,12000)`, xp `rand(200,1500)`.
- Other pet commands reduced: `petbattle`/`petrevive`/`trainpet` to 180s,
  `petrescue` to 300s, various 300s→180s and 1800s→900s and 86400s→43200s
  reductions across the pet category.

### Money increases
- All GTA mission reward ranges increased proportionally to cooldown and
  difficulty; GTA maximum remains `k(3,000,000)` = 3B K-Cash, still the
  highest-paying category (business max income = `k(2000000)` = 2B/cycle).
- Investment tiers scaled by lock time and risk tier.

### Verification
- `node --check` passes on all six modified modules:
  `commands/bizdata.js`, `commands/bizcommon.js`, `commands/cmds_2.js`,
  `commands/cmds_3.js`, `commands/cmds_4.js`, `commands/cmds_7.js`.
- All regression suites green:
  - `test_all_commands.js`: 486 commands, 0 silent, 0 threw
  - `test_gtamission.js`: 11/11
  - `test_payday.js`: 20/20
  - `test_economy_audit.js`: 35/35
  - `test_business_cohesion.js`: 122/122
  - `test_pets.js`: 27/27
  - `test_adopt_petsafe.js`: 15/15
  - `test_pending_invest.js`: 28/28
  - `global_registry.js`: 0 conflicts

# iKON-BOT RPG Category Overhaul — Restoration Plan

## Current state (cmds_3.js)
37 commands across character development, academy, adventure, combat, survival/crafting, and Pokemon subsystems.

## Mapping of 30 proposals to existing commands

### KEEP (working, not replaced)
profile, stats, class, selectclass, skill, learn, skillslist, equip, unequip,
boss, duel, monster, huntboss, heal, healme, stamina, setbio, title, rpgstats,
pokemon, catch, pokedex, bossseed, simulate, mentor, rpg, tournament, craft,
salvage, quest, dailyquest, adventure, train, attack, defend, prestige

### UPGRADE (enhance existing implementation)
- class/selectclass → add class strengths/weaknesses + classchange path
- prestige → add awakening integration + preserve permanent rewards
- train → trainingground depth (XP, attributes, combat abilities)
- dailyquest → add weeklyquest alongside (persistent progress, weekly reset)
- adventure → explore with regions, monsters, treasures, random encounters
- title → earn/equip/display (already partially there, enhance)
- skill → skillbook (locked abilities, skill levels, upgrade requirements)
- craft → more recipes, real material deduction, inventory items
- salvage → remove original item, award valid materials
- rpg → academy dashboard (training, exams, missions, rankings)

### NEW (introduce)
- awakening (awaken) — hidden potential after level/XP/quest requirements
- talents (talenttree) — permanent talents improving combat/special attributes
- attributes (myattributes) — STR/AGI/INT/VIT/DEF/LUK + attribute points
  - NOTE: alias `stats` is taken by existing fight-record command; using `myattributes` only
- exam (hunterexam) — Hunter examinations for rank qualification
- rankup (promote) — advance Hunter ranks after XP/level/exam requirements
- weeklyquest (weeklyquests) — weekly objectives, rare rewards, persistent progress
- dungeon (dungeons) — multi-stage dungeons, progressively stronger enemies, final boss
- raid (bossraid) — multi-player team vs powerful raid bosses
- worldboss (globalboss) — shared world boss event, contribution-based rewards
- treasurehunt (treasure) — hidden treasures, rare materials, mysterious equipment
- expedition (expeditions) — timed exploration missions, teams, rewards
- skillupgrade (upgradeskill) — improve unlocked abilities with XP/K-Cash/materials
- combatstyle (fightingstyle) — combat style changing battle bonuses/tactics
- battlepass (rpggamepass) — seasonal RPG reward track
- bounties (hunterbounty) — NPC monster bounty contracts, difficulty levels
- gather (resources) — resource gathering, tools, energy, cooldowns
- survival (survivalstatus) — hunger, thirst, energy, health, survival condition
- reputation (factionrep) — faction/guild/NPC reputation, persistent

### MERGED (into existing)
- classchange (changeclass) → merged into class/selectclass system (class change via prestige)
- skillbook (myskills) → merged into skill command
- trainingground (training) → merged into train upgrade
- explore (adventure) → merged into adventure upgrade
- duel (pvpduel) → already exists as duel
- title (titles, mytitles) → already exists as title

### DUPLICATE CHECK
No duplicate names or aliases will be registered. All new commands use unique names/aliases.
Aliases `stats` and `level` are already taken by `profile`; `attributes` uses `myattributes` only.

## Database additions (rpg subdocument on User)
- awakened, awakeningLevel, talents[], attributes {str,agi,int,vit,def,luk,points}
- combatStyle, survival {hunger,thirst,energy,health}, reputation {faction: value}
- examRank, examProgress, weeklyQuest, weeklyQuestProgress, weeklyQuestReset
- dungeonProgress, raidParticipation[], worldBossDamage, worldBossLastHit
- battlePass {tier, xp, claimed[]}, bounties {active[], completed[]}, gatherNodes{}
- craftingRecipes[], titlesEquipped

## Implementation status (completed in this session)

### New commands added (18)
`awakening` (awaken), `talents` (talenttree), `attributes` (myattributes), `weeklyquest` (weeklyquests/wq), `exam` (hunterexam), `rankup` (promote), `dungeon` (dungeons), `raid` (bossraid), `worldboss` (globalboss), `treasurehunt` (treasure), `expedition` (expeditions), `skillupgrade` (upgradeskill), `combatstyle` (fightingstyle), `battlepass` (rpggamepass), `bounties` (hunterbounty), `gather` (resources), `survival` (survivalstatus), `reputation` (factionrep).

### Upgraded existing commands
- `prestige`: keeps talents/attributes/points/skill levels; clears only class/level/XP; reports awakening tier.
- `class` / `selectclass`: shows class weaknesses; `changeclass` alias added; change allowed after prestige.
- `train`: three modes (xp/attr/combat), stamina cost, attribute auto-allocation, stamina refund in combat mode.
- `dailyquest`: separate `dailyquest` timer, fresh mission, stamina cost, quest count.
- `adventure`: six regions, 15% material loot, run counter, cross-links to `!treasurehunt`/`!expedition`.
- `skill`: full skill book with owned/locked states, costs and ranks.
- `craft`: seven recipes (sword, shield, crowbar, titan plate, null suit, vigil stone, potion) with real material deduction.
- `salvage`: accepts equipped or packed gear, returns valid materials (ore/wood/stone/scale/potion).
- `rpg`: full academy dashboard (rank, awakening, talents, attributes, weekly quest, battle pass, next step).
- `title`: shows equipped title, earned list, next unlock.
- `winChance` / `lossPenalty`: combat style and powerstrike rank modifiers now apply.

### Database additions (models/User.js rpg subdocument + top level)
- awakened, awakeningLevel, attributes, attributePoints, talents, talentPoints, skillLevels, combatStyle, survival (+lastTick), reputation (Map), examRank, weeklyQuest, weeklyQuestProgress, dungeonRuns/Wins, treasureRuns, adventureRuns, worldBossDamage/LastHit, expedition, battlePass, bounties.
- top-level `title` so `!profile title` and `!title` persist the equipped display title.
- `timers.gather` so the resource-gathering cooldown survives restarts.
- `addItem()` helper added alongside `removeItem()`; raid/worldboss reuse the existing `Group.gymBoss` shared-health pool (raid per thread, worldboss under `__worldboss__`).

### Verification done
- `node --check commands/cmds_3.js` and `models/User.js`: pass.
- Stub-loaded registry check: 55 commands, every entry has name/aliases/category/description/usage/cooldown/permission/execute, all category `rpg`, no duplicate names or aliases.
- New names/aliases checked against every other `commands/cmds_*.js`: no conflicts.
- Group 1–5 implemented one group at a time with syntax and registry checks after each.

## Verification checklist per group
- [ ] Syntax check (node --check)
- [ ] No duplicate names/aliases across module
- [ ] Category: 'rpg'
- [ ] Cooldowns set
- [ ] Permissions set ('all' or 'groupAdmin')
- [ ] DB operations use existing models (User, Inventory, Group)
- [ ] No silent failures — every path replies
- [ ] Cross-category integration (economy, inventory, market)

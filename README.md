# iKON-BOT v2

A clean modular Facebook Messenger RPG/social bot.
**Owner: Aphecks iKon Klerk**

> Rebuilt from scratch — no legacy command engine, no plugin loader, no `run` wrappers.

## Stack

| Layer | Choice |
|---|---|
| Runtime | Node.js 22+ (CommonJS) |
| Facebook | `ws3-fca` with APPSTATE cookies |
| Database | MongoDB + Mongoose |
| Server | Express (health/status) |
| Images | `@napi-rs/canvas` (prebuilt binaries, no node-gyp) |
| AI | Groq (`bot/groq.js`, OpenAI-compatible) |
| Deploy | Render (`render.yaml`) |

## Structure

```
iKON-BOT/
├── index.js            entry point (Render runs `node index.js`)
├── ws3-fca.js          central engine (Express, login, routing, permissions, cooldowns)
├── config.js           env-only configuration
├── commands/
│   ├── cmds_1.js … cmds_12.js    12 modules, 420 commands
├── bot/
│   ├── loader.js       scans cmds_1..12, builds registry + alias map
│   ├── router.js       PARSER: "!bank deposit 500" -> { name, args }
│   ├── cooldown.js     per-user, per-command cooldowns
│   ├── permissions.js  all / owner (ADMIN_IDS) / groupAdmin
│   ├── toggles.js      maintenance, disabled commands + modules per group
│   ├── cache.js        5-minute TTL profile cache (api.getUserInfo)
│   ├── helpers.js      reply (threaded), react, safe() error boundary
│   ├── canvas.js       @napi-rs/canvas wrapper
│   ├── mongo.js        connection manager
│   ├── test.js         core system self-test
│   ├── e2e.js          end-to-end chain test with a mocked api
│   ├── check.js        registry shape + per-module progress
│   ├── audit.js        completeness audit: half-written commands
│   └── gcs.js          group-chat listing, cleanup, approval sweep
└── models/             User, Group, Economy, Pet, Inventory
```

## Command contract

Every file in `commands/` exports a **plain array**. No factories, no legacy loader.

```js
module.exports = [
  {
    name: 'ping',
    aliases: ['p'],
    category: 'system',
    description: 'Check the bot is alive',
    usage: '!ping',
    cooldown: 3,            // seconds
    permission: 'all',      // all | owner | groupAdmin
  },
];
```

## RPG Shop & Progression

The `!shop` catalog is RPG-focused: every item is usable in combat, healing, or crafting.
Six tiers (common → divine) with weapons (+battle win chance), armor (-damage taken),
consumables (heal/revive/damage boost), and crafting materials. Gear has 3 durability
("lives") and breaks after use; repair or replace. `!equip`/`!unequip` apply bonuses
to `!battle`/`!duel`. `!craft` upgrades gear using materials.

## Quests

`!quests` shows daily/weekly/monthly quest boards across all categories: economy, farming,
fun, games, gta, life, pets, rpg. Claim rewards with `!quests claim <id>`.

## Inventory

`!inventory` shows your pack. `!buy <item>` purchases from `!shop`; `!sell <item>` returns
60% of cost; `!remove <item>` discards. Pack starts at 3 slots, expandable to 10 via
`!invslot`.

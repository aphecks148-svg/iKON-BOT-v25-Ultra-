'use strict';

const mongoose = require('mongoose');

const UserSchema = new mongoose.Schema(
  {
    uid: { type: String, required: true, unique: true, index: true },
    // The Facebook account id. In practice this is `uid` — every
    // sender arrives as a Facebook uid — and it is declared here for
    // a reason that has nothing to do with the schema's own shape.
    //
    // Older builds created a UNIQUE index on `facebookId` that was
    // NOT sparse. A unique index that is not sparse indexes every
    // document missing the field as null, so the SECOND account to
    // join collides with the first and the insert dies with
    // E11000 "dup key: { facebookId: null }". That is exactly the
    // failure a brand-new member produces, and it is why a new
    // user's profile never persisted while everybody already in the
    // database kept working.
    //
    // Keeping the field populated with a distinct value makes that
    // legacy index harmless, and declaring it sparse means a fresh
    // install builds the index correctly in the first place.
    facebookId: { type: String, sparse: true, unique: true },
    name: { type: String, default: 'Unknown' },

    level: { type: Number, default: 1, min: 1 },
    xp: { type: Number, default: 0, min: 0 },

    coins: { type: Number, default: 10000, min: 0 },
    // Wallet seed for a brand new hunter. Kept separate from `coins` on purpose:
    // `coins` is the live balance every command reads and spends, and the two
    // must not be silently aliased — changing one must not retro-edit the other.
    money: { type: Number, default: 500, min: 0 },
    bank: { type: Number, default: 0, min: 0 },

    // Premium coins — a second, harder currency. 1 coin costs 10,000 money.
    // Bought with `!coinbuy`, sold back with `!coinsell`, checked with `!coin`.
    coin: { type: Number, default: 0, min: 0 },

    // Claim timers for the boosted payouts (module 2). Dates, so a bot restart
    // never hands out a free second daily.
    timers: {
      daily: { type: Date, default: null },
      hourly: { type: Date, default: null },
      weekly: { type: Date, default: null },
      monthly: { type: Date, default: null },
      healme: { type: Date, default: null },
      quest: { type: Date, default: null },
      // The daily vault interest claim. Separate from `daily`, because the two
      // are different promises and a hunter who claims both must be able to.
      interest: { type: Date, default: null },
      gather: { type: Date, default: null },
    },

    reputation: { type: Number, default: 0 },
    prestige: { type: Number, default: 0, min: 0 },
    // Pet slots: every hunter starts with 3 free slots and can buy up to 10 total.
    petSlots: { type: Number, default: 3, min: 1, max: 10 },
    invSlots: { type: Number, default: 5, min: 1, max: 20 },

    // Set by `!petcurse`. While this date is in the future the hunter's hunt
    // earnings are reduced by 10% — the "backlash" the curse command promises.
    // Without it the curse reply claimed a mechanic that never existed.
    curseBacklashUntil: { type: Date, default: null },

    // Equipped display title from `!profile title <name>`. Lives top-level so
    // the profile command can persist it and `!title` can show it.
    title: { type: String, default: '' },

    // module 11 — user-saved items
    saved: {
      type: Map,
      of: String,
      default: new Map(),
      // Each entry: key = item name, value = saved text/data
    },

    // module 5 — iKON arcade. Wagered is gross coins bet, not kept.
    games: {
      wins: { type: Number, default: 0 },
      losses: { type: Number, default: 0 },
      wagered: { type: Number, default: 0 },
      bestWin: { type: Number, default: 0 },
      luckyCharm: { type: Number, default: 0, min: 0 }, // +1% per point, forever
      streak: { type: Number, default: 0 },
      lastPlayed: { type: Date, default: null },
      towerFloor: { type: Number, default: 0 },
      towerBest: { type: Number, default: 0 },
      godWins: { type: Number, default: 0 },
    },

    // module 4 — set by !petcurse on this hunter's pet, -10% power until it lapses.
    cursedUntil: { type: Date, default: null },

    // module 5 — daily streak claim marker for !streakgame.
    streakDay: { type: Date, default: null },
    // How many days in a row the streak has survived. Kept beside the day
    // marker so the streak survives a restart instead of resetting every night.
    streakCount: { type: Number, default: 0, min: 0 },

    // module 6 — group standing. Feeds !gcstatsultra and drives the warzone tax.
    gc: {
      msgs: { type: Number, default: 0 },
      lastGroup: { type: String, default: '' },
      lastMsgAt: { type: Date, default: null },
      links: { type: Number, default: 0 },   // links posted, the antilink scoreboard
      fines: { type: Number, default: 0 },
      toxicity: { type: Number, default: 0 }, // commands run, our proxy for noise
      ghosted: { type: Number, default: 0 },
      invites: { type: Number, default: 0 },
    },

    // module 9 — the social half. Everything here is a counter or a score that
    // some meter in the fun module reads back out. Kept in one subdocument so
    // it is obvious which fields the fun commands own.
    spouse: { type: String, default: '' },
    marriedAt: { type: Date, default: null },
    // A relationship ledger: every marriage and divorce this hunter has been
    // part of, kept so !couplehistory can show who they were with and when.
    coupleHistory: {
      type: [{
        partnerUid: { type: String, default: '' },
        partnerName: { type: String, default: '' },
        marriedAt: { type: Date, default: null },
        divorcedAt: { type: Date, default: null },
        status: { type: String, default: 'married' },
      }],
      default: [],
    },

    // AFK status — when set, the hunter is away and the bot can say so.
    afk: {
      since: { type: Date, default: null },
      reason: { type: String, default: '' },
    },
    fun: {
      hugs: { type: Number, default: 0, min: 0 },
      slaps: { type: Number, default: 0, min: 0 },
      kisses: { type: Number, default: 0, min: 0 },
      kills: { type: Number, default: 0, min: 0 },
      bonks: { type: Number, default: 0, min: 0 },
      shipped: { type: Number, default: 0, min: 0 },
      roasts: { type: Number, default: 0, min: 0 },
      compliments: { type: Number, default: 0, min: 0 },
      dares: { type: Number, default: 0, min: 0 },
      daresDone: { type: Number, default: 0, min: 0 },
      daresFailed: { type: Number, default: 0, min: 0 },
      flexes: { type: Number, default: 0, min: 0 },
      giftsIn: { type: Number, default: 0, min: 0 },
      giftsOut: { type: Number, default: 0, min: 0 },
    },

    // module 10 — the grind. Four loops that feed each other: farm food heals the
    // pets in module 4, mine drops the stones evolution wants, fish pays coins,
    // hunt drops skins nobody needs. Tools carry durability so none of it is
    // free. The item buckets are Mixed, not Map: the commands index them with
    // plain bracket assignment, which a MongooseMap would silently ignore.
    farm: {
      level: { type: Number, default: 1, min: 1 },
      xp: { type: Number, default: 0, min: 0 },
      plots: { type: Number, default: 3, min: 1, max: 10 },
      // One row per plot: { crop, plantedAt, readyAt, watered }.
      land: { type: [Object], default: [] },
      crops: { type: Object, default: {} },   // cropId -> units in the barn
      seeds: { type: Object, default: {} },   // wheat_seed -> units
      totalHarvest: { type: Number, default: 0, min: 0 },
      prestige: { type: Number, default: 0, min: 0 },  // +10% yield each
      food: { type: Number, default: 0, min: 0 },      // feeds !petheal
      petFood: { type: Object, default: {} },  // foodId -> count (pet inventory)
      petWater: { type: Number, default: 0, min: 0 }, // water bottles
      stones: { type: Number, default: 0, min: 0 },    // evolution currency
      stolen: { type: Number, default: 0, min: 0 },
      taxAt: { type: Date, default: null },
      // ── Farming overhaul (weather, livestock, machines, contracts) ──
      upgrade: { type: Number, default: 0, min: 0, max: 5 },
      weather: { type: String, default: 'clear' },
      weatherDay: { type: String, default: '' },
      weatherAt: { type: Date, default: null },
      // id -> { qty, lastCollect, lastBreed, level }
      livestock: { type: Object, default: {} },
      // id -> { id, dur, expiresAt } for the active farm machine
      machine: { type: Object, default: () => ({ id: '', dur: 0, expiresAt: null }) },
      // { id, acceptedAt, need, reward, xp, stones } while a contract is open
      activeContract: { type: Object, default: null },
      completedContracts: { type: [String], default: [] },
      lastContractAt: { type: Date, default: null },
      // Live group tournament: { host, endsAt, scores, settled }
      tournament: { type: Object, default: null },
    },

    mine: {
      level: { type: Number, default: 1, min: 1 },
      xp: { type: Number, default: 0, min: 0 },
      ores: { type: Object, default: {} },   // oreId -> units in the pack
      pick: { type: Object, default: () => ({ id: '', dur: 0 }) },
      // ── Mining overhaul (upgrade, shaft, exploration, contracts, dex) ──
      upgrade: { type: Number, default: 0, min: 0, max: 5 },
      shaft: { type: Object, default: () => ({ id: '', dur: 0 }) },
      exploration: { type: Object, default: null },
      activeContract: { type: Object, default: null },
      completedContracts: { type: [String], default: [] },
      lastContractAt: { type: Date, default: null },
      dex: { type: [String], default: [] },
      bestOre: { type: String, default: '' },
      bosses: { type: Number, default: 0, min: 0 },
      lastBossAt: { type: Date, default: null },
    },

    fish: {
      level: { type: Number, default: 1, min: 1 },
      xp: { type: Number, default: 0, min: 0 },
      catch: { type: Object, default: {} },  // fishId -> units in the cooler
      rod: { type: Object, default: () => ({ id: '', dur: 0 }) },
      // ── Fishing overhaul (upgrade, bait, boat, tanks, contracts, dex) ──
      upgrade: { type: Number, default: 0, min: 0, max: 5 },
      bait: { type: Object, default: {} },       // baitId -> units
      boat: { type: Object, default: () => ({ id: '', dur: 0 }) },
      tanks: { type: Object, default: {} },       // tankId -> { qty, lastCollect, level }
      activeContract: { type: Object, default: null },
      completedContracts: { type: [String], default: [] },
      lastContractAt: { type: Date, default: null },
      dex: { type: [String], default: [] },
      bestFish: { type: String, default: '' },
    },

    hunt: {
      level: { type: Number, default: 1, min: 1 },
      xp: { type: Number, default: 0, min: 0 },
      meat: { type: Object, default: {} },
      skins: { type: Object, default: {} },
      kills: { type: Number, default: 0, min: 0 },
      licensed: { type: Boolean, default: false },
      gun: { type: Object, default: () => ({ id: '', dur: 0 }) },
      injuredUntil: { type: Date, default: null },
      rarest: { type: String, default: '' },
      // ── Hunting overhaul (tracking, traps, companion, crafts, permit, dex) ──
      track: { type: Object, default: null },
      trap: { type: Object, default: () => ({ id: '', dur: 0, placedAt: 0 }) },
      companion: { type: Object, default: () => ({ id: '', level: 1, xp: 0, fedUntil: null }) },
      crafts: { type: Object, default: {} },      // craftId -> units
      permit: { type: Number, default: 0, min: 0, max: 3 },
      dex: { type: [String], default: [] },
      bestAnimal: { type: String, default: '' },
      bosses: { type: Number, default: 0, min: 0 },
      lastBossAt: { type: Date, default: null },
      activeContract: { type: Object, default: null },
      completedContracts: { type: [String], default: [] },
      lastContractAt: { type: Date, default: null },
    },

    // iKON Hunter Academy (module 3).
    rpg: {
      className: { type: String, default: '' },
      skills: { type: [String], default: [] },
      bio: { type: String, default: '' },
      titles: { type: [String], default: [] },
      // itemId -> true for whatever is currently swung/worn in battle.
      equipped: { type: Map, of: Boolean, default: {} },
      // Defence stance from !defend, consumed by the next battle.
      defending: { type: Date, default: null },
      // Energy spent by adventure/quest; +1 every 10 minutes up to the cap.
      stamina: { type: Number, default: 10, min: 0 },
      lastStamina: { type: Date, default: Date.now },
      stats: {
        battles: { type: Number, default: 0 },
        wins: { type: Number, default: 0 },
        losses: { type: Number, default: 0 },
        quests: { type: Number, default: 0 },
        bosses: { type: Number, default: 0 },
        heals: { type: Number, default: 0 },
        duelsWon: { type: Number, default: 0 },
        duelsLost: { type: Number, default: 0 },
        monstersSlain: { type: Number, default: 0 },
        // Economy stats kept inside the same subdocument so `!work stats` and
        // `!gamble stats` read one source of truth. Mongoose strict mode would
        // otherwise strip these on the first save.
        begCount: { type: Number, default: 0, min: 0 },
        begWins: { type: Number, default: 0, min: 0 },
        gambleCount: { type: Number, default: 0, min: 0 },
        gambleWins: { type: Number, default: 0, min: 0 },
        gambleLosses: { type: Number, default: 0, min: 0 },
        contracts: { type: Number, default: 0, min: 0 },
      },
      // Shared world progression: achievement ids are also stored so a badge
      // is earned once and survives a restart. `contract` is the active hunter
      // contract; `lastContractAt` is the cooldown gate for the next one.
      achievements: { type: [String], default: [] },
      contracts: { type: Number, default: 0, min: 0 },
      lastContractAt: { type: Date, default: null },
      // Contract ids already paid. Without this, `!work contract <id>` could be
      // repeated forever and the same mission would mint money on a timer.
      completedContracts: { type: [String], default: [] },
      contract: {
        id: { type: String, default: '' },
        title: { type: String, default: '' },
        claimedAt: { type: Date, default: null },
        reward: { type: Number, default: 0 },
      },
      // ── Character development (awakening, talents, attributes) ──
      awakened: { type: Boolean, default: false },
      awakeningLevel: { type: Number, default: 0, min: 0 },
      attributes: {
        strength: { type: Number, default: 5 },
        agility: { type: Number, default: 5 },
        intelligence: { type: Number, default: 5 },
        vitality: { type: Number, default: 5 },
        defense: { type: Number, default: 5 },
        luck: { type: Number, default: 5 },
      },
      attributePoints: { type: Number, default: 0 },
      talents: { type: [String], default: [] },
      talentPoints: { type: Number, default: 0 },
      skillLevels: { type: Map, of: Number, default: {} },
      combatStyle: { type: String, default: '' },
      survival: {
        hunger: { type: Number, default: 100 },
        thirst: { type: Number, default: 100 },
        energy: { type: Number, default: 100 },
        health: { type: Number, default: 100 },
        lastTick: { type: Date, default: null },
      },
      reputation: { type: Map, of: Number, default: {} },
      // ── Hunter academy / ranks / weekly quests ──
      examRank: { type: Number, default: 0, min: 0 },
      weeklyQuest: {
        type: { type: String, default: '' },
        target: { type: Number, default: 0 },
        baseline: { type: Number, default: 0 },
        resetAt: { type: Date, default: null },
      },
      weeklyQuestProgress: { type: Map, of: Number, default: {} },
      // ── Adventure / exploration counters and timed state ──
      dungeonRuns: { type: Number, default: 0 },
      dungeonWins: { type: Number, default: 0 },
      treasureRuns: { type: Number, default: 0 },
      adventureRuns: { type: Number, default: 0 },
      worldBossDamage: { type: Number, default: 0 },
      worldBossLastHit: { type: Date, default: null },
      expedition: {
        destination: { type: String, default: '' },
        startedAt: { type: Date, default: null },
        endsAt: { type: Date, default: null },
      },
      // ── Combat / progression tracks ──
      battlePass: {
        tier: { type: Number, default: 0 },
        xp: { type: Number, default: 0 },
        claimed: { type: [String], default: [] },
      },
      bounties: {
        active: { type: [Object], default: [] },
        completed: { type: [Object], default: [] },
      },
    },

    // Wild spawns. The bot rolls once a minute and drops a pokemon into every
    // group it is in; the first to run `.catch` banks it here. Kept as a bounded
    // list of plain objects rather than a subdocument per species — nobody is
    // meant to collect all forty-five, and a hunt for one of them is a
    // coincidence, not a checklist.
    pokemon: {
      count: { type: Number, default: 0 },
      best: { type: String, default: '' },
      bestPower: { type: Number, default: 0 },
      caught: { type: [Object], default: [] },
    },

    // moderation
    isBanned: { type: Boolean, default: false },
    banReason: { type: String, default: '' },
    bannedBy: { type: String, default: null },

    // Wild Pokemon caught from group spawns.
    //
    // `dex` is a list of national dex ids, not names: ids are what the roster
    // is keyed on and they never change, so a rename upstream cannot strand
    // somebody holding a name that no longer resolves. `pokemonCaught` counts
    // every catch including repeats, so it can go far past `dex.length` —
    // that difference is the duplicate count, and a starter seeing their dex
    // at 12/151 with 19 caught is not a bug.
    dex: { type: [Number], default: [] },
    pokemonCaught: { type: Number, default: 0, min: 0 },

    stats: {
      messages: { type: Number, default: 0 },
      commandsUsed: { type: Number, default: 0 },
    },

    // module 7 — GTA. The coin sink: cars, guns and fuel are the expensive half
    // of the loop, so every money path in this module deducts before it pays.
    gta: {
      started: { type: Boolean, default: false },
      level: { type: Number, default: 1, min: 1 },
      xp: { type: Number, default: 0, min: 0 },
      money: { type: Number, default: 0, min: 0 }, // winnings banked inside GTA
      spent: { type: Number, default: 0, min: 0 },
      // Wanted level 0-5. At 5 the cops hunt, which is the whole point.
      wanted: { type: Number, default: 0, min: 0, max: 5 },
      wantedAt: { type: Date, default: null },
      jailedUntil: { type: Date, default: null },
      // Owned cars: { id, fuel, nitro, color, tuned, crashed }.
      cars: { type: [Object], default: [] },
      // Owned weapons: { id, ammo }.
      weapons: { type: [Object], default: [] },
      activeCar: { type: String, default: '' },
      activeWeapon: { type: String, default: '' },
      // Multi-equip: up to 5 things (cars and/or weapons, repeats allowed).
      activeWeapons: { type: [String], default: [] },
      activeCars: { type: [String], default: [] },
      // Fuel drain bookkeeping: every 3rd car-using GTA command drains fuel and
      // every 3rd mission/tune/nitro use is when a repair or expiry check fires.
      fuelDrainCount: { type: Number, default: 0, min: 0 },
      fuelExhausted: { type: Boolean, default: false },
      // Car runs since the last nitro/tune expiry (every 3rd run expires them).
      carUseCount: { type: Number, default: 0, min: 0 },
      // Cartel this player founded or joined.
      cartel: { type: String, default: '' },
      cartelRank: { type: String, default: '' },
      lastTaxi: { type: Date, default: null },
      // Street sweep marker for !gtapickup. Separate from the cab: a player
      // who just finished a shift can still walk the street.
      lastPickup: { type: Date, default: null },
      lastHeist: { type: Date, default: null },
      copsHuntUntil: { type: Date, default: null },
      racesWon: { type: Number, default: 0, min: 0 },
      racesLost: { type: Number, default: 0, min: 0 },
      pvpWins: { type: Number, default: 0, min: 0 },
      pvpLosses: { type: Number, default: 0, min: 0 },
      missions: { type: Number, default: 0, min: 0 },
      busts: { type: Number, default: 0, min: 0 },
    },

    // module 8 — businesses, properties and loans. Passive income and credit.
    business: {
      owned: { type: [Object], default: [] }, // { id, level, income, lastCollect, upgrades: [], employees? }
      // Fun partnership entries from !bizpartnership (partner, deal, startedAt).
      partnerships: { type: [Object], default: [] },
    },
    property: {
      owned: { type: [Object], default: [] }, // { id, level, income, lastCollect, upgrades: [] }
      // Short-term rentals from !rentproperty (id, startedAt, expiresAt, lastCollect).
      rented: { type: [Object], default: [] },
    },
    loan: {
      amount: { type: Number, default: 0, min: 0 },   // principal borrowed
      owed: { type: Number, default: 0, min: 0 },      // principal + accrued interest
      rate: { type: Number, default: 0.05 },           // daily interest rate
      takenAt: { type: Date, default: null },          // when the loan was taken
      dueAt: { type: Date, default: null },            // when it must be repaid
    },
    // module 2 — stock portfolio. { ticker, qty, avgPrice, boughtAt }.
    stocks: { type: [Object], default: [] },

    // Fictional in-game crypto holdings, symbol -> units (traded 1:1 for
    // premium coins). A Map so the path exists in the schema and Mongoose
    // strict mode keeps it instead of stripping it on save.
    crypto: { type: Map, of: Number, default: {} },

    // Last payday lump-sum claim. Collectors refuse to pay out again until the
    // next calendar day, and payday resets every business/property timer then.
    paydayAt: { type: Date, default: null },
    // City project investment from !invest. A matured payout is claimed by
    // !payday so this income source has one claim path.
    investment: {
      active: { type: Boolean, default: false },
      amount: { type: Number, default: 0 },
      payout: { type: Number, default: 0 },
      expiresAt: { type: Number, default: 0 },
      result: { type: String, default: '' },
    },

    lastSeen: { type: Date, default: Date.now },
  },
  { timestamps: true },
);

module.exports = mongoose.models.User || mongoose.model('User', UserSchema);

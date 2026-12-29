'use strict';

const mongoose = require('mongoose');

const PetSchema = new mongoose.Schema(
  {
    ownerUid: { type: String, required: true, index: true },
    // The owner's name as it read when the pet was created.
    //
    // `ownerUid` is a String with no `ref`, so `.populate('ownerUid', 'name')`
    // silently populated nothing and every leaderboard row fell back to
    // "unknown". This is the denormalised copy that makes a pet's owner readable
    // without a second query, and it is what covers the row whose live Facebook
    // lookup failed.
    ownerName: { type: String, default: '' },
    name: { type: String, required: true },
    type: { type: String, default: 'dragon' },
    level: { type: Number, default: 1, min: 1 },
    xp: { type: Number, default: 0, min: 0 },
    hunger: { type: Number, default: 100, min: 0, max: 100 },
    thirst: { type: Number, default: 100, min: 0, max: 100 },

    // ── module 4: dangerous pets ──────────────────────────────
    // Base power from the species table. Total power is
    // basePower + (level * 10) + (prestige * 50).
    basePower: { type: Number, default: 100, min: 0 },
    // ── Pokemon-as-pet fields ────────────────────────────────
    isPokemon: { type: Boolean, default: false },
    pokemonId: { type: Number, default: 0, min: 0 },
    pokemonRarity: { type: String, default: '' },
    isTitanPrime: { type: Boolean, default: false },
    // Cosmetic + evolution metadata.
    emoji: { type: String, default: '' },
    title: { type: String, default: '' },
    // +50 permanent power per rebirth, on top of the level curve.
    prestige: { type: Number, default: 0, min: 0 },
    // +25 permanent power per !petlove.
    bond: { type: Number, default: 0, min: 0 },

    // Temporary combat modifiers.
    blessedUntil: { type: Date, default: null },
    cursedUntil: { type: Date, default: null },
    // Temporary power boost (owned by !petboost, separate from a blessing).
    boostUntil: { type: Date, default: null },

    // Equipped costume item (hat / bowtie / hoodie / crown) — cosmetic, +mood.
    costume: { type: String, default: null },

    // Safe mode: while true, nobody can attack this pet. Unsafe pets can be
    // attacked by anyone replying `!petfight` to one of their messages.
    isSafe: { type: Boolean, default: true },
    // Daily safe-rent timer — safe mode is not free.
    lastRentPaid: { type: Date, default: null },
    lastSafeToggle: { type: Date, default: null },

    isDead: { type: Boolean, default: false },
    diedAt: { type: Date, default: null },
    lastExplore: { type: Date, default: null },
    lastFeed: { type: Date, default: null },
    lastWater: { type: Date, default: null },
    lastBattleAt: { type: Date, default: null },

    // Evolution stone stock, keyed by stone id.
    stones: {
      fire: { type: Number, default: 0 },
      frost: { type: Number, default: 0 },
      storm: { type: Number, default: 0 },
      inferno: { type: Number, default: 0 },
      tide: { type: Number, default: 0 },
      titan: { type: Number, default: 0 },
      serpent: { type: Number, default: 0 },
      eclipse: { type: Number, default: 0 },
      void: { type: Number, default: 0 },
      ascendant: { type: Number, default: 0 },
      celestial: { type: Number, default: 0 },
      abyss: { type: Number, default: 0 },
      revive: { type: Number, default: 0 },
      phoenix: { type: Number, default: 0 },
    },

    // ── pet listings ────────────────────────────────────────────
    // When true, the pet is listed for sale in the city pet market.
    forSale: { type: Boolean, default: false },
    // Price in K-Cash (coins) for the pet.
    salePrice: { type: Number, default: 0, min: 0 },
    // UID of the hunter who listed the pet.
    saleListedBy: { type: String, default: '' },
    // Timestamp when the pet was listed.
    saleListedAt: { type: Date, default: null },

    // ── petbattle v2 ──────────────────────────────────────────
    // The six combat elements: fire, water, earth, wind, light, dark.
    // Defaults to '' for legacy pets; the engine resolves a fallback.
    element: { type: String, default: '' },
    // Active battle pet for this hunter (one equipped at a time).
    equipped: { type: Boolean, default: false },
    // Evolution form: 0 = base, 1 = evolved (at level 25).
    form: { type: Number, default: 0, min: 0, max: 1 },
    // Skill tier 0–5; amplifies all skill damage by 1 + tier*0.2.
    skillTier: { type: Number, default: 0, min: 0, max: 5 },
    // Skills learned beyond the pet's three base element skills.
    // A pet can learn any skill from any element (max 3 learned).
    learnedSkills: { type: [String], default: [] },
    // The skill this pet prefers to use in battle. Empty = random each turn.
    activeSkill: { type: String, default: '' },
    // Stamina for battle/hunt/arena: 5 max, 1/hour natural regen.
    stamina: { type: Number, default: 5, min: 0, max: 5 },
    // Timestamp of the last stamina change (regen anchor).
    staminaReset: { type: Date, default: null },

    stats: {
      battles: { type: Number, default: 0 },
      wins: { type: Number, default: 0 },
      losses: { type: Number, default: 0 },
      kills: { type: Number, default: 0 },
      explores: { type: Number, default: 0 },
    },

    // Mission and badge counters. Without them a mission could only ask
    // "how many times did you feed it" by guessing from a timestamp, and an
    // achievement could only be re-evaluated from a field that never moved.
    feeds: { type: Number, default: 0, min: 0 },
    trains: { type: Number, default: 0, min: 0 },
    breeds: { type: Number, default: 0, min: 0 },
    achievements: { type: [String], default: [] },
    // Mission ids already claimed. A mission can only be paid once, and the
    // list — not a boolean — is what makes a completed mission stay completed.
    missions: { type: [String], default: [] },

    // ── pet overhaul: identity, transformation and care ─────────
    // Personality changes combat flavour and small bonuses, never rarity.
    personality: { type: String, default: 'loyal' },
    // Awakening, fusion and mutation records. These are additive: an old pet
    // simply has an empty form and no mutation.
    awakened: { type: Boolean, default: false },
    awakenForm: { type: String, default: '' },
    fusionOf: { type: String, default: '' },
    fusionName: { type: String, default: '' },
    mutation: { type: String, default: '' },
    mastery: { type: Number, default: 0, min: 0, max: 100 },
    milestones: { type: [String], default: [] },
    milestoneClaims: { type: [String], default: [] },
    // Care state. Cleanliness and stress are separate from hunger/thirst.
    cleanliness: { type: Number, default: 100, min: 0, max: 100 },
    stress: { type: Number, default: 0, min: 0, max: 100 },
    statuses: { type: Object, default: {} },
    comboUntil: { type: Date, default: null },
    counterUntil: { type: Date, default: null },
    ultimateUntil: { type: Date, default: null },
    ultimateEnergy: { type: Number, default: 0, min: 0, max: 100 },
    ultimateCharges: { type: Number, default: 0, min: 0, max: 3 },
    // Battle log: the last few resolved fights, newest first, so `!petreplay`
    // can show turns without a second database.
    battleLog: { type: [String], default: [] },
    // Daycare, habitat, season and bounty state live on the pet so there is
    // still only one pet ownership record.
    daycareActive: { type: Boolean, default: false },
    daycareSince: { type: Date, default: null },
    daycareSpot: { type: String, default: '' },
    habitatLevel: { type: Number, default: 0, min: 0, max: 10 },
    habitatBonus: { type: Number, default: 0, min: 0 },
    bondSkills: { type: [String], default: [] },
    // Equipped General Inventory items. The line stays in the inventory;
    // this is only the reference and the slot it is worn in.
    equipment: { type: Object, default: {} },
    seasonId: { type: String, default: '' },
    seasonClaimed: { type: Boolean, default: false },
    bountyId: { type: String, default: '' },
    bountyTarget: { type: String, default: '' },
    bountyReward: { type: Number, default: 0, min: 0 },
    bountyClaimed: { type: Boolean, default: false },
    discovered: { type: [String], default: [] },
    origin: { type: String, default: '' },
    seasonProgress: { type: Number, default: 0, min: 0 },
    lastCare: { type: Date, default: null },
    lastGroom: { type: Date, default: null },
    lastTherapy: { type: Date, default: null },
    lastDaycare: { type: Date, default: null },
    lastHabitat: { type: Date, default: null },
    lastSeason: { type: Date, default: null },
    lastBounty: { type: Date, default: null },
  },
  { timestamps: true },
);

PetSchema.index({ ownerUid: 1, name: 1 });
PetSchema.index({ ownerUid: 1, isDead: 1 });
PetSchema.index({ basePower: -1 });

// The strongest-first index the leaderboard actually sorts by: a plain
// `{basePower: -1}` has to filter `isDead: false` after the sort and then throw
// most of the result away, which is how a board of ten could be missing the
// strongest living pet when there were more than ten pets in the city.
PetSchema.index({ isDead: 1, basePower: -1, level: -1 });

module.exports = mongoose.models.Pet || mongoose.model('Pet', PetSchema);

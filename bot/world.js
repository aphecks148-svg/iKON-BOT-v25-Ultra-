'use strict';

/**
 * Shared progression and mission definitions.
 *
 * The bot used to carry three copies of the level curve (the global XP helper,
 * the RPG module and the pet battler) and no achievement data at all, so the
 * same level could report different next-level targets and no badge could be
 * earned consistently. This module is the one definition of:
 *
 *   - the XP curve and title ladder (identical to the RPG module's)
 *   - hunter achievements, derived from counters already on the User document
 *   - pet achievements, derived from counters already on the Pet document
 *   - pet missions, their progress, and the one-time claim guard
 *
 * It is deliberately pure: no database, no reply, no coin movement. A command
 * decides what to write and what to pay; this module decides what counts and
 * what has already been counted. That keeps the rules testable without a
 * database and stops a second copy of the curve from drifting again.
 */

/** XP required to go from `level` to `level + 1`. Matches the RPG module. */
function xpNeeded(level) {
  return Math.max(1, Number(level) || 1) * 100;
}

/** XP still needed at the current level. */
function xpToNext(level, xp) {
  return Math.max(0, xpNeeded(level) - Math.max(0, Number(xp) || 0));
}

const TITLES = [
  { level: 1, title: 'Rookie' },
  { level: 2, title: 'New Face' },
  { level: 3, title: 'Busker' },
  { level: 5, title: 'Slayer' },
  { level: 7, title: 'Errand Runner' },
  { level: 10, title: 'Veteran' },
  { level: 13, title: 'Fixer' },
  { level: 16, title: 'Operator' },
  { level: 20, title: 'Champion' },
  { level: 24, title: 'Enforcer' },
  { level: 28, title: 'Kingpin' },
  { level: 32, title: 'Shadow Broker' },
  { level: 36, title: 'Cartel Elder' },
  { level: 40, title: 'Warlord' },
  { level: 44, title: 'Red Hand' },
  { level: 48, title: 'Leviathan' },
  { level: 55, title: 'Legend' },
  { level: 62, title: 'Sovereign' },
  { level: 70, title: 'Immortal' },
  { level: 80, title: 'Deity' },
  { level: 100, title: 'God' },
];

/** Award XP and roll any level-ups it earned. Returns { levels, newTitles }. */
async function grantXp(userDoc, amount) {
  if (!userDoc) return { levels: 0, newTitles: [] };
  const gained = Math.max(0, Number(amount) || 0);
  userDoc.xp = (Number(userDoc.xp) || 0) + gained;
  userDoc.level = Math.max(1, Number(userDoc.level) || 1);
  let levels = 0;
  const newTitles = [];
  const oldTitle = titleForLevel(userDoc.level).title;
  while (userDoc.xp >= xpNeeded(userDoc.level)) {
    userDoc.xp -= xpNeeded(userDoc.level);
    userDoc.level += 1;
    levels += 1;
    const newTitle = titleForLevel(userDoc.level).title;
    if (newTitle !== oldTitle && !newTitles.includes(newTitle)) {
      newTitles.push(newTitle);
    }
  }
  return { levels, newTitles };
}

/** Highest title rung reached by a level. */
function titleForLevel(level) {
  const safeLevel = Math.max(1, Number(level) || 1);
  let reached = TITLES[0];
  for (const t of TITLES) {
    if (safeLevel >= t.level) reached = t;
    else break;
  }
  return reached;
}

/** The next title rung, or null at the top of the ladder. */
function nextTitle(level) {
  const safeLevel = Math.max(1, Number(level) || 1);
  return TITLES.find((t) => t.level > safeLevel) || null;
}

/** Hunter achievements. Every source is a counter that already exists or is
 * incremented by a command; none of them is derived from a timestamp that
 * could silently roll over. */
const HUNTER_ACHIEVEMENTS = [
  {
    id: 'first_blood',
    name: 'First Blood',
    desc: 'Win your first battle',
    goal: 1,
    progress: (u) => Math.max(0, Number(u?.rpg?.stats?.wins) || 0),
  },
  {
    id: 'monster_hunter',
    name: 'Monster Hunter',
    desc: 'Slay 10 wild monsters',
    goal: 10,
    progress: (u) => Math.max(0, Number(u?.rpg?.stats?.monstersSlain) || 0),
  },
  {
    id: 'quest_master',
    name: 'Quest Master',
    desc: 'Complete 10 quests',
    goal: 10,
    progress: (u) => Math.max(0, Number(u?.rpg?.stats?.quests) || 0),
  },
  {
    id: 'duel_oath',
    name: 'Duel Oath',
    desc: 'Win 5 duels',
    goal: 5,
    progress: (u) => Math.max(0, Number(u?.rpg?.stats?.duelsWon) || 0),
  },
  {
    id: 'boss_slayer',
    name: 'Boss Slayer',
    desc: 'Fight a boss',
    goal: 1,
    progress: (u) => Math.max(0, Number(u?.rpg?.stats?.bosses) || 0),
  },
  {
    id: 'contract_runner',
    name: 'Contract Runner',
    desc: 'Complete 5 hunter contracts',
    goal: 5,
    progress: (u) => Math.max(0, Number(u?.rpg?.stats?.contracts) || 0),
  },
  {
    id: 'rebirth',
    name: 'Reborn',
    desc: 'Prestige at least once',
    goal: 1,
    progress: (u) => Math.max(0, Number(u?.prestige) || 0),
  },
  {
    id: 'level_10',
    name: 'Academy Veteran',
    desc: 'Reach level 10',
    goal: 10,
    progress: (u) => Math.max(1, Number(u?.level) || 1),
  },
  {
    id: 'level_25',
    name: 'Operative',
    desc: 'Reach level 25',
    goal: 25,
    progress: (u) => Math.max(1, Number(u?.level) || 1),
  },
  {
    id: 'level_50',
    name: 'City Legend',
    desc: 'Reach level 50',
    goal: 50,
    progress: (u) => Math.max(1, Number(u?.level) || 1),
  },
  {
    id: 'wallet_100k',
    name: 'Ten Thousand Strong',
    desc: 'Hold 100,000 K-Cash',
    goal: 100000,
    progress: (u) => Math.max(0, Number(u?.coins) || 0),
  },
  {
    id: 'comeback',
    name: 'Comeback',
    desc: '25 wins and 25 losses',
    goal: 25,
    progress: (u) => Math.min(
      Math.max(0, Number(u?.rpg?.stats?.wins) || 0),
      Math.max(0, Number(u?.rpg?.stats?.losses) || 0),
    ),
  },
];

/** Pet achievements, keyed on the Pet document's own counters. */
const PET_ACHIEVEMENTS = [
  {
    id: 'evolved',
    name: 'Evolved',
    desc: 'Reach the second form',
    goal: 1,
    progress: (p) => Math.max(0, Number(p?.form) || 0),
  },
  {
    id: 'titan',
    name: 'Titan',
    desc: 'Be the Titan Prime',
    goal: 1,
    progress: (p) => (p?.isTitanPrime ? 1 : 0),
  },
  {
    id: 'bonded',
    name: 'True Bond',
    desc: 'Spend bond points on your pet',
    goal: 1,
    progress: (p) => Math.max(0, Number(p?.bond) || 0),
  },
  {
    id: 'battle_veteran',
    name: 'Battle Veteran',
    desc: 'Win 5 pet battles',
    goal: 5,
    progress: (p) => Math.max(0, Number(p?.stats?.wins) || 0),
  },
  {
    id: 'explorer',
    name: 'Explorer',
    desc: 'Explore 5 deadly zones',
    goal: 5,
    progress: (p) => Math.max(0, Number(p?.stats?.explores) || 0),
  },
  {
    id: 'feeder',
    name: 'Well Fed',
    desc: 'Feed your pet 5 times',
    goal: 5,
    progress: (p) => Math.max(0, Number(p?.feeds) || 0),
  },
  {
    id: 'trainee',
    name: 'Trainee',
    desc: 'Train your pet 5 times',
    goal: 5,
    progress: (p) => Math.max(0, Number(p?.trains) || 0),
  },
  {
    id: 'breeder',
    name: 'Breeder',
    desc: 'Breed two pets',
    goal: 1,
    progress: (p) => Math.max(0, Number(p?.breeds) || 0),
  },
  {
    id: 'apex',
    name: 'Apex',
    desc: 'Own a pet with 1,000+ base power',
    goal: 1000,
    progress: (p) => Math.max(0, Number(p?.basePower) || 0),
  },
  {
    id: 'pet_prestige',
    name: 'Pet Rebirth',
    desc: 'Rebirth a pet',
    goal: 1,
    progress: (p) => Math.max(0, Number(p?.prestige) || 0),
  },
];

/** One-time pet missions. Rewards are applied by the command after the claim
 * guard passes, so this module never touches a wallet itself. */
const PET_MISSIONS = [
  {
    id: 'feed',
    name: 'Feed me',
    desc: 'Feed your pet 3 times',
    goal: 3,
    reward: { coins: 250, xp: 40 },
    progress: (p) => Math.max(0, Number(p?.feeds) || 0),
  },
  {
    id: 'train',
    name: 'Train hard',
    desc: 'Train your pet 3 times',
    goal: 3,
    reward: { coins: 400, xp: 60 },
    progress: (p) => Math.max(0, Number(p?.trains) || 0),
  },
  {
    id: 'explore',
    name: 'Explore the zones',
    desc: 'Explore 3 deadly zones',
    goal: 3,
    reward: { coins: 500, xp: 80 },
    progress: (p) => Math.max(0, Number(p?.stats?.explores) || 0),
  },
  {
    id: 'battle',
    name: 'Battle proven',
    desc: 'Win 2 pet battles',
    goal: 2,
    reward: { coins: 600, xp: 100 },
    progress: (p) => Math.max(0, Number(p?.stats?.wins) || 0),
  },
  {
    id: 'evolve',
    name: 'Evolution',
    desc: 'Evolve your pet once',
    goal: 1,
    reward: { coins: 1000, xp: 150 },
    progress: (p) => Math.max(0, Number(p?.form) || 0),
  },
  {
    id: 'breed',
    name: 'Next generation',
    desc: 'Breed two pets',
    goal: 1,
    reward: { coins: 1500, xp: 200 },
    progress: (p) => Math.max(0, Number(p?.breeds) || 0),
  },
  {
    id: 'level_25',
    name: 'Grown up',
    desc: 'Reach pet level 25',
    goal: 25,
    reward: { coins: 2000, xp: 250 },
    progress: (p) => Math.max(1, Number(p?.level) || 1),
  },
];

/** Find a definition by id. */
function byId(list, id) {
  return list.find((x) => x.id === String(id)) || null;
}

/** Add an id to a list without duplicates. Mutates and returns whether it
 * was newly added. */
function remember(list, id) {
  const arr = Array.isArray(list) ? list : [];
  if (arr.includes(id)) return { added: false, list: arr };
  arr.push(id);
  return { added: true, list: arr };
}

/**
 * Evaluate every hunter achievement against a user document.
 * @returns {Array<object>} definitions with progress/goal/remaining/earned
 */
function hunterAchievements(userDoc) {
  const stats = userDoc?.rpg?.stats || {};
  return HUNTER_ACHIEVEMENTS.map((a) => {
    const raw = Math.min(a.goal, a.progress(userDoc));
    return {
      ...a,
      progress: raw,
      remaining: Math.max(0, a.goal - raw),
      earned: raw >= a.goal
        || (Array.isArray(userDoc?.rpg?.achievements) && userDoc.rpg.achievements.includes(a.id)),
    };
  });
}

/**
 * Record a hunter achievement id on the document.
 * @returns {{added:boolean, achievement:object|null}}
 */
function recordHunterAchievement(userDoc, id) {
  const def = byId(HUNTER_ACHIEVEMENTS, id);
  if (!def) return { added: false, achievement: null };
  const rpg = userDoc.rpg || (userDoc.rpg = {});
  const { added, list } = remember(rpg.achievements, def.id);
  rpg.achievements = list;
  return { added, achievement: def };
}

/** Evaluate every pet achievement against a pet document. */
function petAchievements(pet) {
  return PET_ACHIEVEMENTS.map((a) => {
    const raw = Math.min(a.goal, a.progress(pet));
    return {
      ...a,
      progress: raw,
      remaining: Math.max(0, a.goal - raw),
      earned: raw >= a.goal
        || (Array.isArray(pet?.achievements) && pet.achievements.includes(a.id)),
    };
  });
}

/** Record a pet achievement id. */
function recordPetAchievement(pet, id) {
  const def = byId(PET_ACHIEVEMENTS, id);
  if (!def) return { added: false, achievement: null };
  const { added, list } = remember(pet.achievements, def.id);
  pet.achievements = list;
  return { added, achievement: def };
}

/** Evaluate every pet mission. `claimed` ids are never payable twice. */
function petMissions(pet) {
  const claimed = new Set(Array.isArray(pet?.missions) ? pet.missions : []);
  return PET_MISSIONS.map((m) => {
    const raw = Math.min(m.goal, m.progress(pet));
    return {
      ...m,
      progress: raw,
      remaining: Math.max(0, m.goal - raw),
      claimable: raw >= m.goal && !claimed.has(m.id),
      claimed: claimed.has(m.id),
    };
  });
}

/**
 * Claim a pet mission after the caller has checked the live pet.
 * Mutates only the claimed list; the command pays the reward.
 *
 * @returns {{ok:boolean, reason?:string, mission:object|null}}
 */
function claimPetMission(pet, id) {
  const def = byId(PET_MISSIONS, id);
  if (!def) return { ok: false, reason: 'Unknown mission.', mission: null };
  const claimed = Array.isArray(pet.missions) ? pet.missions : [];
  if (claimed.includes(def.id)) return { ok: false, reason: 'That mission has already been claimed.', mission: def };
  const raw = Math.min(def.goal, def.progress(pet));
  if (raw < def.goal) {
    return {
      ok: false,
      reason: `${def.name} is ${raw}/${def.goal}.`,
      mission: def,
    };
  }
  pet.missions = [...claimed, def.id];
  return { ok: true, mission: def };
}

module.exports = {
  xpNeeded,
  xpToNext,
  grantXp,
  TITLES,
  titleForLevel,
  nextTitle,
  HUNTER_ACHIEVEMENTS,
  PET_ACHIEVEMENTS,
  PET_MISSIONS,
  hunterAchievements,
  recordHunterAchievement,
  petAchievements,
  recordPetAchievement,
  petMissions,
  claimPetMission,
};
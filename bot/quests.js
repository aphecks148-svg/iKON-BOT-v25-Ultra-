// Shared quest system connecting all categories.
// Quests are computed from existing user stats; progress deltas are tracked
// against a baseline snapshot taken when the period started.

const DAILY = [
  { id: 'd_harvest', label: 'Harvest 5 crops', cat: 'farming', stat: 'farm.totalHarvest', target: 5, reward: 200000 },
  { id: 'd_fish', label: 'Catch 3 fish', cat: 'economy', stat: 'rpg.stats.fishCount', target: 3, reward: 150000 },
  { id: 'd_mine', label: 'Mine 3 ores', cat: 'economy', stat: 'rpg.stats.mineCount', target: 3, reward: 150000 },
  { id: 'd_hunt', label: 'Hunt 2 animals', cat: 'farming', stat: 'rpg.stats.huntCount', target: 2, reward: 150000 },
  { id: 'd_petbattle', label: 'Win 1 pet battle', cat: 'pets', stat: 'rpg.stats.petWins', target: 1, reward: 200000 },
  { id: 'd_trivia', label: 'Win 1 trivia', cat: 'games', stat: 'rpg.stats.triviaWins', target: 1, reward: 150000 },
  { id: 'd_gamble', label: 'Gamble 3 times', cat: 'economy', stat: 'rpg.stats.gambleCount', target: 3, reward: 100000 },
  { id: 'd_beg', label: 'Beg 3 times', cat: 'economy', stat: 'rpg.stats.begCount', target: 3, reward: 80000 },
  { id: 'd_rob', label: 'Rob 2 times', cat: 'economy', stat: 'rpg.stats.robCount', target: 2, reward: 120000 },
  { id: 'd_double', label: 'Double 2 times', cat: 'economy', stat: 'rpg.stats.doubleCount', target: 2, reward: 120000 },
  { id: 'd_life', label: 'Use 1 life item', cat: 'life', stat: 'rpg.stats.lifeUsed', target: 1, reward: 200000 },
  { id: 'd_life', label: 'Use 1 life item', cat: 'life', stat: 'rpg.stats.lifeUsed', target: 1, reward: 200000 },
  { id: 'd_battle3', label: 'Win 3 battles', cat: 'rpg', stat: 'rpg.stats.battles', target: 3, reward: 250000 },
  { id: 'd_equip', label: 'Equip a weapon', cat: 'rpg', stat: 'rpg.equippedCount', target: 1, reward: 150000, absolute: true },
  { id: 'd_pet', label: 'Own a pet', cat: 'pets', stat: 'pets.length', target: 1, reward: 200000, absolute: true },
];

const WEEKLY = [
  { id: 'w_harvest', label: 'Harvest 30 crops', cat: 'farming', stat: 'farm.totalHarvest', target: 30, reward: 1500000 },
  { id: 'w_fish', label: 'Catch 20 fish', cat: 'economy', stat: 'rpg.stats.fishCount', target: 20, reward: 1000000 },
  { id: 'w_mine', label: 'Mine 20 ores', cat: 'economy', stat: 'rpg.stats.mineCount', target: 20, reward: 1000000 },
  { id: 'w_hunt', label: 'Hunt 15 animals', cat: 'farming', stat: 'rpg.stats.huntCount', target: 15, reward: 1000000 },
  { id: 'w_petbattle', label: 'Win 5 pet battles', cat: 'pets', stat: 'rpg.stats.petWins', target: 5, reward: 1500000 },
  { id: 'w_trivia', label: 'Win 5 trivia', cat: 'games', stat: 'rpg.stats.triviaWins', target: 5, reward: 1000000 },
  { id: 'w_gta', label: 'Complete 3 GTA missions', cat: 'gta', stat: 'gta.missions', target: 3, reward: 2000000 },
  { id: 'w_level', label: 'Gain 3 levels', cat: 'rpg', stat: 'level', target: 3, reward: 1500000 },
  { id: 'w_beg', label: 'Beg 15 times', cat: 'economy', stat: 'rpg.stats.begCount', target: 15, reward: 800000 },
  { id: 'w_rob', label: 'Rob 10 times', cat: 'economy', stat: 'rpg.stats.robCount', target: 10, reward: 1200000 },
  { id: 'w_gamble', label: 'Gamble 20 times', cat: 'economy', stat: 'rpg.stats.gambleCount', target: 20, reward: 1000000 },
  { id: 'w_double', label: 'Double 10 times', cat: 'economy', stat: 'rpg.stats.doubleCount', target: 10, reward: 1200000 },
  { id: 'w_life', label: 'Use 5 life items', cat: 'life', stat: 'rpg.stats.lifeUsed', target: 5, reward: 1500000 },
  { id: 'w_life', label: 'Use 5 life items', cat: 'life', stat: 'rpg.stats.lifeUsed', target: 5, reward: 1500000 },
  { id: 'w_harvest2', label: 'Harvest 60 crops', cat: 'farming', stat: 'farm.totalHarvest', target: 60, reward: 2500000 },
  { id: 'w_fish2', label: 'Catch 40 fish', cat: 'economy', stat: 'rpg.stats.fishCount', target: 40, reward: 1800000 },
];

const MONTHLY = [
  { id: 'm_level10', label: 'Reach level 10', cat: 'rpg', stat: 'level', target: 10, reward: 5000000, absolute: true },
  { id: 'm_level25', label: 'Reach level 25', cat: 'rpg', stat: 'level', target: 25, reward: 10000000, absolute: true },
  { id: 'm_pets3', label: 'Own 3 pets', cat: 'pets', stat: 'pets.length', target: 3, reward: 3000000, absolute: true },
  { id: 'm_married', label: 'Get married', cat: 'fun', stat: 'spouse', target: 1, reward: 2500000, absolute: true, bool: true },
  { id: 'm_gta10', label: 'Reach GTA level 10', cat: 'gta', stat: 'gta.level', target: 10, reward: 4000000, absolute: true },
  { id: 'm_farm50', label: 'Harvest 100 crops', cat: 'farming', stat: 'farm.totalHarvest', target: 100, reward: 6000000, absolute: true },
  { id: 'm_fish100', label: 'Catch 100 fish', cat: 'economy', stat: 'rpg.stats.fishCount', target: 100, reward: 7000000, absolute: true },
  { id: 'm_mine100', label: 'Mine 100 ores', cat: 'economy', stat: 'rpg.stats.mineCount', target: 100, reward: 7000000, absolute: true },
  { id: 'm_hunt50', label: 'Hunt 50 animals', cat: 'farming', stat: 'rpg.stats.huntCount', target: 50, reward: 6000000, absolute: true },
  { id: 'm_petwins25', label: 'Win 25 pet battles', cat: 'pets', stat: 'rpg.stats.petWins', target: 25, reward: 8000000, absolute: true },
  { id: 'm_trivia25', label: 'Win 25 trivia', cat: 'games', stat: 'rpg.stats.triviaWins', target: 25, reward: 7000000, absolute: true },
  { id: 'm_level50', label: 'Reach level 50', cat: 'rpg', stat: 'level', target: 50, reward: 20000000, absolute: true },
  { id: 'm_life', label: 'Use 20 life items', cat: 'life', stat: 'rpg.stats.lifeUsed', target: 20, reward: 8000000, absolute: true },
  { id: 'm_life', label: 'Use 20 life items', cat: 'life', stat: 'rpg.stats.lifeUsed', target: 20, reward: 8000000, absolute: true },
  { id: 'm_weapons5', label: 'Own 5 weapons', cat: 'rpg', stat: 'rpg.equippedCount', target: 5, reward: 10000000, absolute: true },
  { id: 'm_pets5', label: 'Own 5 pets', cat: 'pets', stat: 'pets.length', target: 5, reward: 10000000, absolute: true },
  { id: 'm_level100', label: 'Reach level 100', cat: 'rpg', stat: 'level', target: 100, reward: 50000000, absolute: true },
];

function getStat(userDoc, path) {
  if (path === 'rpg.equippedCount') {
    const eq = userDoc && userDoc.rpg && userDoc.rpg.equipped;
    if (!eq) return 0;
    if (eq instanceof Map) return eq.size;
    if (typeof eq === 'object') return Object.keys(eq).length;
    return 0;
  }
  const parts = path.split('.');
  let cur = userDoc;
  for (const p of parts) {
    if (cur == null) return 0;
    cur = cur[p];
  }
  if (typeof cur === 'boolean') return cur ? 1 : 0;
  if (Array.isArray(cur)) return cur.length;
  if (cur && typeof cur === 'object' && !(cur instanceof Date)) return Object.keys(cur).length;
  return Number(cur) || 0;
}

function ensureQuestState(userDoc) {
  if (!userDoc.quests) userDoc.quests = {};
  const q = userDoc.quests;
  const now = Date.now();
  const dayMs = 86400000;
  const weekMs = 604800000;
  const monthMs = 2592000000;

  function initPeriod(key, list, ms) {
    if (!q[key] || !q[key].startedAt || now - q[key].startedAt >= ms) {
      const baseline = {};
      for (const quest of list) baseline[quest.id] = getStat(userDoc, quest.stat);
      q[key] = { startedAt: now, baseline, claimed: {} };
    }
  }
  initPeriod('daily', DAILY, dayMs);
  initPeriod('weekly', WEEKLY, weekMs);
  initPeriod('monthly', MONTHLY, monthMs);
  return q;
}

function progress(userDoc, quest, periodState) {
  const base = periodState.baseline[quest.id] || 0;
  const cur = getStat(userDoc, quest.stat);
  const delta = quest.absolute ? cur : Math.max(0, cur - base);
  return Math.min(delta, quest.target);
}

function ready(userDoc, quest, periodState) {
  return progress(userDoc, quest, periodState) >= quest.target && !periodState.claimed[quest.id];
}

function claimable(userDoc) {
  const q = ensureQuestState(userDoc);
  const out = [];
  for (const [key, list] of [['daily', DAILY], ['weekly', WEEKLY], ['monthly', MONTHLY]]) {
    for (const quest of list) {
      if (ready(userDoc, quest, q[key])) out.push({ period: key, quest });
    }
  }
  return out;
}

module.exports = { DAILY, WEEKLY, MONTHLY, ensureQuestState, progress, ready, claimable, getStat };

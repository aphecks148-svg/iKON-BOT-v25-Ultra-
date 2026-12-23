// Shared quest system connecting all categories.
// Quests are computed from existing user stats; progress deltas are tracked
// against a baseline snapshot taken when the period started.

const DAILY = [
  { id: 'd_harvest', label: 'Harvest 5 crops', cat: 'farming', stat: 'farm.totalHarvest', target: 5, reward: 2000 },
  { id: 'd_fish', label: 'Catch 3 fish', cat: 'economy', stat: 'rpg.stats.fishCount', target: 3, reward: 1500 },
  { id: 'd_mine', label: 'Mine 3 ores', cat: 'economy', stat: 'rpg.stats.mineCount', target: 3, reward: 1500 },
  { id: 'd_hunt', label: 'Hunt 2 animals', cat: 'farming', stat: 'rpg.stats.huntCount', target: 2, reward: 1500 },
  { id: 'd_petbattle', label: 'Win 1 pet battle', cat: 'pets', stat: 'rpg.stats.petWins', target: 1, reward: 2000 },
  { id: 'd_trivia', label: 'Win 1 trivia', cat: 'games', stat: 'rpg.stats.triviaWins', target: 1, reward: 1500 },
  { id: 'd_gamble', label: 'Gamble 3 times', cat: 'economy', stat: 'rpg.stats.gambleCount', target: 3, reward: 1000 },
];

const WEEKLY = [
  { id: 'w_harvest', label: 'Harvest 30 crops', cat: 'farming', stat: 'farm.totalHarvest', target: 30, reward: 15000 },
  { id: 'w_fish', label: 'Catch 20 fish', cat: 'economy', stat: 'rpg.stats.fishCount', target: 20, reward: 10000 },
  { id: 'w_mine', label: 'Mine 20 ores', cat: 'economy', stat: 'rpg.stats.mineCount', target: 20, reward: 10000 },
  { id: 'w_hunt', label: 'Hunt 15 animals', cat: 'farming', stat: 'rpg.stats.huntCount', target: 15, reward: 10000 },
  { id: 'w_petbattle', label: 'Win 5 pet battles', cat: 'pets', stat: 'rpg.stats.petWins', target: 5, reward: 15000 },
  { id: 'w_trivia', label: 'Win 5 trivia', cat: 'games', stat: 'rpg.stats.triviaWins', target: 5, reward: 10000 },
  { id: 'w_gta', label: 'Complete 3 GTA missions', cat: 'gta', stat: 'gta.missions', target: 3, reward: 20000 },
  { id: 'w_level', label: 'Gain 3 levels', cat: 'rpg', stat: 'level', target: 3, reward: 15000 },
];

const MONTHLY = [
  { id: 'm_level10', label: 'Reach level 10', cat: 'rpg', stat: 'level', target: 10, reward: 50000, absolute: true },
  { id: 'm_level25', label: 'Reach level 25', cat: 'rpg', stat: 'level', target: 25, reward: 100000, absolute: true },
  { id: 'm_pets3', label: 'Own 3 pets', cat: 'pets', stat: 'pets.length', target: 3, reward: 30000, absolute: true },
  { id: 'm_married', label: 'Get married', cat: 'fun', stat: 'spouse', target: 1, reward: 25000, absolute: true, bool: true },
  { id: 'm_gta10', label: 'Reach GTA level 10', cat: 'gta', stat: 'gta.level', target: 10, reward: 40000, absolute: true },
  { id: 'm_farm50', label: 'Harvest 100 crops', cat: 'farming', stat: 'farm.totalHarvest', target: 100, reward: 60000, absolute: true },
];

function getStat(userDoc, path) {
  const parts = path.split('.');
  let cur = userDoc;
  for (const p of parts) {
    if (cur == null) return 0;
    cur = cur[p];
  }
  if (typeof cur === 'boolean') return cur ? 1 : 0;
  if (Array.isArray(cur)) return cur.length;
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
EOF

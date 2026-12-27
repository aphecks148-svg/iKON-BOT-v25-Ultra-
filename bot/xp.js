// Shared user-level XP helper used across categories so farming, GTA, RPG,
// pets and games all feed one global level.
//
// Titles live here (not in a command module) so every path that grants XP —
// jobs, contracts, farming, GTA, pets — unlocks the same rank ladder and
// reports the runes it actually handed out.
const TITLES = [
  // Twenty milestones, ascending. Level unlocks these automatically in grantXp,
  // and `!titles` draws them in this order, so a new rung goes at the bottom.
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

function xpNeeded(level) {
  return Math.max(1, level || 1) * 100;
}

/** Ensure the rpg subdocument exists with its titles array. */
function ensureRpg(userDoc) {
  if (!userDoc.rpg) userDoc.rpg = {};
  if (!Array.isArray(userDoc.rpg.titles)) userDoc.rpg.titles = [];
  return userDoc.rpg;
}

/**
 * Grant XP and roll every level the hunter just earned.
 * Titles are granted on the way past their milestone.
 * @returns {{levels:number, newTitles:string[]}}
 */
async function grantXp(userDoc, amount) {
  const gained = Math.max(0, Math.floor(Number(amount) || 0));
  userDoc.xp = (userDoc.xp || 0) + gained;

  const rpg = ensureRpg(userDoc);
  const newTitles = [];
  let levels = 0;
  // XP curve grows, so a huge quest can cross several levels at once.
  for (let guard = 0; guard < 200; guard += 1) {
    const needed = xpNeeded(userDoc.level || 1);
    if (userDoc.xp < needed) break;
    userDoc.xp -= needed;
    userDoc.level = (userDoc.level || 1) + 1;
    levels += 1;
    for (const t of TITLES) {
      if ((userDoc.level || 1) >= t.level && !rpg.titles.includes(t.title)) {
        rpg.titles.push(t.title);
        newTitles.push(t.title);
      }
    }
  }
  return { levels, newTitles };
}

module.exports = { xpNeeded, grantXp, TITLES };

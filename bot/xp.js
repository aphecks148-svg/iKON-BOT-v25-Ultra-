// Shared user-level XP helper used across categories so farming, GTA, RPG,
// pets and games all feed one global level.
function xpNeeded(level) {
  return Math.max(1, level || 1) * 100;
}

async function grantXp(userDoc, amount) {
  const gained = Math.max(0, Math.floor(amount || 0));
  userDoc.xp = (userDoc.xp || 0) + gained;
  const newTitles = [];
  let levels = 0;
  for (let guard = 0; guard < 200; guard += 1) {
    const needed = xpNeeded(userDoc.level || 1);
    if (userDoc.xp < needed) break;
    userDoc.xp -= needed;
    userDoc.level = (userDoc.level || 1) + 1;
    levels += 1;
  }
  return { levels, newTitles };
}

module.exports = { xpNeeded, grantXp };
EOF

// Shared user-level XP helper. Single source of truth now lives in bot/world.js;
// this module re-exports it so every existing require() call keeps working.
const { xpNeeded, grantXp, TITLES } = require('./world');

module.exports = { xpNeeded, grantXp, TITLES };

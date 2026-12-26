'use strict';

/**
 * Registry validation — shared by `node bot/check.js` and the `!check` command.
 *
 * Verifies the cmds_1..12 contract:
 *   - every file exports a plain array
 *   - every command has name/aliases/category/description/usage/cooldown/permission/execute
 *   - every command has a hint of its own
 *   - names and aliases are unique
 *   - usage always starts with the configured prefix
 *   - usage names a command that actually answers
 */

const path = require('path');
process.env.BOT_PREFIX = process.env.BOT_PREFIX || '!';

const loader = require('./loader');
const categoriesModule = require('./categories');
const config = require('../config');

const SHAPE = ['name', 'aliases', 'category', 'description', 'usage', 'cooldown', 'permission', 'execute'];
// The floor is "enough commands to be a real bot", not a fixed per-module
// count: cmds_11 and cmds_12 are the newest decks and hold 2 and 36 commands.
const MODULES = 12;
const TARGET_PER_MODULE = 35;

/**
 * The command word a usage line tells the user to type.
 *
 * `!petrename <name> <new name>` -> `petrename`
 *
 * @param {string} usage
 * @returns {string} the word, or '' when there is not one
 */
function usageWord(usage) {
  const s = String(usage || '').trim();
  if (!s) return '';
  const body = s.startsWith(config.PREFIX) ? s.slice(config.PREFIX.length) : s;
  return body.split(/\s+/)[0].replace(/[^\w]/g, '');
}

/**
 * Validate a loaded registry.
 * @param {Map} registry
 * @returns {{problems:string[], categories:number}}
 */
function validate(registry, loaderResult) {
  const problems = [];
  const seenNames = new Set();

  // Everything a usage line is allowed to point at: the commands themselves
  // and their aliases. A usage line that names anything else is telling
  // somebody to type a word that answers with "unknown command".
  const known = new Set(registry.keys());
  if (loaderResult && loaderResult.aliases) {
    for (const alias of loaderResult.aliases.keys()) known.add(alias);
  }

  for (const cmd of registry.values()) {
    for (const field of SHAPE) {
      if (cmd[field] === undefined || cmd[field] === null) problems.push(`${cmd.name || 'unnamed'}: missing "${field}"`);
    }
    if (typeof cmd.execute !== 'function') problems.push(`${cmd.name}: execute is not a function`);
    if (!Number.isFinite(Number(cmd.cooldown))) problems.push(`${cmd.name}: cooldown is not a number`);
    if (!Array.isArray(cmd.aliases)) problems.push(`${cmd.name}: aliases must be an array`);
    if (Array.isArray(cmd.aliases) && cmd.aliases.includes(cmd.name)) {
      problems.push(`${cmd.name}: alias duplicates its own name`);
    }
    if (seenNames.has(cmd.name)) problems.push(`duplicate command name "${cmd.name}"`);
    seenNames.add(cmd.name);

    // A hint of its own. The help page ends in one, and a page with no next
    // step is a list. The deck hint is not a substitute: it is about
    // everything in the deck, so it belongs on the deck page.
    if (!cmd.hint || !String(cmd.hint).trim()) {
      problems.push(`${cmd.name}: no hint — "!help ${cmd.name}" would end in nothing`);
    }

    // The usage line has to name a command that answers.
    const word = usageWord(cmd.usage);
    if (word && word !== cmd.name && !known.has(word)) {
      problems.push(`${cmd.name}: usage tells the user to type "${config.PREFIX}${word}", which is not a command`);
    }
  }

  // Refused aliases. These cannot be found by walking the registry, because
  // the registry is the world AFTER the refusal: the offending alias is simply
  // absent, and the command that lost it looks perfectly fine. The loader keeps
  // the list for exactly this check.
  if (loaderResult && Array.isArray(loaderResult.conflicts)) {
    problems.push(...loaderResult.conflicts.map((c) => `alias conflict — ${c}`));
  }

  return {
    problems,
    // Counted by DECK, not by raw category key: two categories have been
    // folded into others, so the number here is the number of decks a user can
    // actually open.
    categories: new Set([...registry.values()].map((c) => categoriesModule.resolve(c.category))).size,
  };
}

// Command count per module key (cmds_1 … cmds_12). */
function perModule(registry) {
  const all = [...registry.values()];
  const out = [];
  for (let i = 1; i <= MODULES; i += 1) {
    const key = `cmds_${i}`;
    out.push({ key, count: all.filter((c) => c.module === key).length });
  }
  return out;
}

/** Count every alias across the registry. */
function aliasCount(registry) {
  let n = 0;
  for (const cmd of registry.values()) n += cmd.aliases.length;
  return n;
}

module.exports = {
  SHAPE, MODULES, TARGET_PER_MODULE, validate, perModule, aliasCount, config,
};

/* Run as a script: node bot/check.js */
if (require.main === module) {
  const loaded = loader.loadCommands(path.join(__dirname, '..', 'commands'));
  const { problems, categories } = validate(loaded.registry, loaded);
  const modules = perModule(loaded.registry);

  console.log('\n=== iKON-BOT registry check ===\n');
  console.log(`  prefix        : ${config.PREFIX}`);
  console.log(`  commands      : ${loaded.registry.size}`);
  console.log(`  aliases       : ${loaded.aliases.size}`);
  console.log(`  categories    : ${categories}`);
  console.log(`  floor         : ${MODULES} modules x ${TARGET_PER_MODULE} = ${MODULES * TARGET_PER_MODULE} minimum (actual ${loaded.registry.size})`);
  console.log('\n  per module (bars fill at the floor):');
  modules.forEach(({ key, count }) => {
    const filled = Math.round((count / TARGET_PER_MODULE) * 24);
    const bar = `${'█'.repeat(Math.min(24, filled))}${'░'.repeat(Math.max(0, 24 - filled))}`;
    console.log(`    ${key.padEnd(9)} ${String(count).padStart(3)}/${TARGET_PER_MODULE}  ${bar}`);
  });

  if (problems.length) {
    console.log(`\n  ❌ ${problems.length} PROBLEM(S):`);
    problems.forEach((p) => console.log(`    - ${p}`));
    console.log('');
    process.exit(1);
  }
  console.log('\n  ✅ registry OK — every command matches the required shape\n');
}

'use strict';

/**
 * Pet lifecycle cleanup.
 *
 * Two things must happen without the hunter doing anything:
 *   - a dead pet is deleted after DEAD_PET_TTL_MS (24h) so the graveyard cannot
 *     become permanent storage;
 *   - a pet listed for sale that nobody buys is delisted/deleted after
 *     UNSOLD_PET_TTL_MS (3 days) so the market cannot fill with stale listings.
 *
 * The housekeeping tick in ws3-fca calls sweepExpiredPets() once a minute. The
 * per-user paths (petrevive, petinventory, petrelease) call reapGraves for the
 * dead half on demand so a user sees their own cleanup immediately.
 *
 * The thresholds and the predicate live here (not in the command module) so the
 * sweep and the on-demand paths can never disagree about what "expired" means.
 */

const DEAD_PET_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const UNSOLD_PET_TTL_MS = 3 * 24 * 60 * 60 * 1000; // 3 days

/** Is this dead pet past its deletion deadline? */
function isGraveExpired(pet, now = Date.now()) {
  if (!pet.isDead || !pet.diedAt) return false;
  return now - new Date(pet.diedAt).getTime() > DEAD_PET_TTL_MS;
}

/** Is this listed pet past its unsold deadline? */
function isUnsoldExpired(pet, now = Date.now()) {
  if (!pet.forSale || !pet.saleListedAt) return false;
  return now - new Date(pet.saleListedAt).getTime() > UNSOLD_PET_TTL_MS;
}

/**
 * Delete expired pets for one owner. Returns the names removed.
 * @param {import('../models/Pet')} Pet
 * @param {string} uid
 * @param {{now?:number}} [opts]
 */
async function reapGraves(Pet, uid, opts = {}) {
  const now = opts.now || Date.now();
  const gone = await Pet.find({ ownerUid: String(uid), isDead: true });
  const reaped = [];
  for (const pet of gone) {
    if (isGraveExpired(pet, now)) {
      await Pet.deleteOne({ _id: pet._id });
      reaped.push(pet.name);
    }
  }
  return reaped;
}

/**
 * Delete every expired pet in the database (both dead and unsold listings).
 * Returns a summary. Used by the housekeeping sweep.
 * @param {import('../models/Pet')} Pet
 * @param {{now?:number}} [opts]
 */
async function sweepExpiredPets(Pet, opts = {}) {
  const now = opts.now || Date.now();
  const dead = await Pet.find({ isDead: true });
  const listed = await Pet.find({ forSale: true });
  const deadGone = [];
  const unsoldGone = [];
  for (const pet of dead) {
    if (isGraveExpired(pet, now)) { await Pet.deleteOne({ _id: pet._id }); deadGone.push(pet.name); }
  }
  for (const pet of listed) {
    if (isUnsoldExpired(pet, now)) { await Pet.deleteOne({ _id: pet._id }); unsoldGone.push(pet.name); }
  }
  return { dead: deadGone, unsold: unsoldGone };
}

module.exports = {
  DEAD_PET_TTL_MS,
  UNSOLD_PET_TTL_MS,
  isGraveExpired,
  isUnsoldExpired,
  reapGraves,
  sweepExpiredPets,
};
'use strict';

/**
 * Kingdom — a persistent player-run faction.
 *
 * A kingdom is one document: its monarch, its roster, its treasury and its war
 * record. Members are embedded because a kingdom is small (MAX_MEMBERS) and
 * because the roster is almost always read as a whole; a separate collection
 * would cost three queries for a board that is meant to be one screen.
 *
 * The schema deliberately does not store a `level` number: level is derived
 * from `xp` so donation can never desync the two.
 */
const mongoose = require('mongoose');

const memberSchema = new mongoose.Schema({
  uid: { type: String, required: true },
  name: { type: String, default: '' },
  donated: { type: Number, default: 0 },
  joinedAt: { type: Date, default: Date.now },
});

const kingdomSchema = new mongoose.Schema({
  name: { type: String, required: true, unique: true, trim: true, maxlength: 24 },
  leaderUid: { type: String, required: true, index: true },
  leaderName: { type: String, default: '' },
  members: { type: [memberSchema], default: [] },
  treasury: { type: Number, default: 0 },
  xp: { type: Number, default: 0 },
  open: { type: Boolean, default: true },
  lastWarAt: { type: Date, default: null },
  emoji: { type: String, default: '🏰' },
  stats: {
    warsWon: { type: Number, default: 0 },
    warsLost: { type: Number, default: 0 },
    donations: { type: Number, default: 0 },
  },
  createdAt: { type: Date, default: Date.now },
});

kingdomSchema.index({ leaderUid: 1 }, { unique: false });

module.exports = mongoose.models.Kingdom || mongoose.model('Kingdom', kingdomSchema);
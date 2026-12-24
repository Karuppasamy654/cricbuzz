import crypto from 'node:crypto';
import mongoose from 'mongoose';

const matchSchema = new mongoose.Schema(
  {
    _id: {
      type: String,
      required: true
    },
    title: {
      type: String,
      required: true
    },
    teams: {
      teamA: { type: String, required: true },
      teamB: { type: String, required: true },
      teamAShort: { type: String, required: true },
      teamBShort: { type: String, required: true },
      innings1Team: { type: String, required: true },
      innings2Team: { type: String, required: true }
    },
    status: {
      type: String,
      enum: ['upcoming', 'live', 'completed'],
      default: 'live'
    },
    format: {
      type: Number,
      default: 20,
      min: 1
    },
    // Monotonically incremented via findOneAndUpdate({ _id }, { $inc: { lastSeq: 1 } }, { new: true }).
    lastSeq: {
      type: Number,
      default: 0,
      min: 0
    },
    // Tracks simulator match cycle so `demo` can restart cleanly while `seq` keeps increasing.
    cycle: {
      type: Number,
      default: 1,
      min: 1
    },
    // Unique identifier per simulator run so predictions, overResults, and summaries
    // stay isolated per cycle while preserving historical records.
    cycleId: {
      type: String,
      required: true,
      default: () => crypto.randomUUID()
    },
    currentInnings: {
      type: Number,
      enum: [1, 2],
      default: 1
    },
    target: {
      type: Number,
      default: null
    },
    resultText: {
      type: String,
      default: null
    },
    createdAt: {
      type: Date,
      default: Date.now
    }
  },
  {
    collection: 'matches',
    versionKey: false
  }
);

export const Match = mongoose.models.Match || mongoose.model('Match', matchSchema);

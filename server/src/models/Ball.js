import mongoose from 'mongoose';

const ballSchema = new mongoose.Schema(
  {
    matchId: {
      type: String,
      required: true
    },
    seq: {
      type: Number,
      required: true,
      min: 1
    },
    cycle: {
      type: Number,
      default: 1,
      min: 1
    },
    cycleId: {
      type: String,
      default: 'legacy'
    },
    innings: {
      type: Number,
      enum: [1, 2],
      required: true
    },
    // 0-based over index (0..19 for T20).
    over: {
      type: Number,
      required: true,
      min: 0
    },
    ballInOver: {
      type: Number,
      required: true,
      min: 1
    },
    legal: {
      type: Boolean,
      required: true
    },
    batter: {
      type: String,
      required: true
    },
    nonStriker: {
      type: String,
      default: null
    },
    bowler: {
      type: String,
      required: true
    },
    runsBat: {
      type: Number,
      default: 0,
      min: 0
    },
    extras: {
      type: Number,
      default: 0,
      min: 0
    },
    extraType: {
      type: String,
      enum: ['wide', 'noball', 'bye', 'legbye', null],
      default: null
    },
    wicket: {
      type: Boolean,
      default: false
    },
    wicketKind: {
      type: String,
      default: null
    },
    dismissed: {
      type: String,
      default: null
    },
    commentary: {
      en: { type: String, default: null },
      hinglish: { type: String, default: null },
      hi: { type: String, default: null },
      ta: { type: String, default: null }
    },
    createdAt: {
      type: Date,
      default: Date.now
    }
  },
  {
    collection: 'balls',
    versionKey: false
  }
);

ballSchema.index({ matchId: 1, seq: 1 }, { unique: true });
ballSchema.index({ matchId: 1, innings: 1, over: 1 });
ballSchema.index({ matchId: 1, cycle: 1, seq: 1 });

export const Ball = mongoose.models.Ball || mongoose.model('Ball', ballSchema);

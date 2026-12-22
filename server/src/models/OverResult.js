import mongoose from 'mongoose';

const overResultSchema = new mongoose.Schema(
  {
    matchId: {
      type: String,
      required: true
    },
    cycle: {
      type: Number,
      default: 1,
      min: 1
    },
    innings: {
      type: Number,
      enum: [1, 2],
      required: true
    },
    over: {
      type: Number,
      required: true,
      min: 0
    },
    runs: {
      type: Number,
      required: true,
      min: 0
    },
    bucket: {
      type: String,
      enum: ['0-5', '6-10', '11+'],
      required: true
    },
    scoredAt: {
      type: Date,
      default: Date.now
    }
  },
  {
    collection: 'overResults',
    versionKey: false
  }
);

// Insert-first guard: duplicate key (E11000) prevents double-scoring an over.
overResultSchema.index({ matchId: 1, innings: 1, over: 1 }, { unique: true });

export const OverResult =
  mongoose.models.OverResult || mongoose.model('OverResult', overResultSchema);

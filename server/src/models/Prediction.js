import mongoose from 'mongoose';

const predictionSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true
    },
    matchId: {
      type: String,
      required: true
    },
    cycleId: {
      type: String,
      required: true,
      default: 'legacy'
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
    bucket: {
      type: String,
      enum: ['0-5', '6-10', '11+'],
      required: true
    },
    points: {
      type: Number,
      default: 0
    },
    scored: {
      type: Boolean,
      default: false
    },
    createdAt: {
      type: Date,
      default: Date.now
    }
  },
  {
    collection: 'predictions',
    versionKey: false
  }
);

// Enforces one prediction per user per match cycle over atomically at DB level (E11000 -> 409).
predictionSchema.index({ userId: 1, matchId: 1, cycleId: 1, innings: 1, over: 1 }, { unique: true });
predictionSchema.index({ matchId: 1, cycleId: 1, innings: 1, over: 1 });

export const Prediction =
  mongoose.models.Prediction || mongoose.model('Prediction', predictionSchema);

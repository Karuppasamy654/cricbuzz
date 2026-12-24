import mongoose from 'mongoose';

const summarySchema = new mongoose.Schema(
  {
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
    highlights: {
      type: [String],
      required: true,
      validate: {
        validator: (arr) => Array.isArray(arr) && arr.length === 3,
        message: 'Summary must contain exactly 3 highlights'
      }
    },
    text: {
      type: String,
      required: true
    },
    facts: {
      type: mongoose.Schema.Types.Mixed,
      default: {}
    },
    createdAt: {
      type: Date,
      default: Date.now
    }
  },
  {
    collection: 'summaries',
    versionKey: false
  }
);

summarySchema.index({ matchId: 1, cycleId: 1, innings: 1 }, { unique: true });

export const Summary = mongoose.models.Summary || mongoose.model('Summary', summarySchema);

import mongoose from 'mongoose';

const userSchema = new mongoose.Schema(
  {
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true
    },
    name: {
      type: String,
      required: true,
      trim: true,
      maxlength: 80
    },
    passwordHash: {
      type: String,
      required: true,
      select: false
    },
    role: {
      type: String,
      enum: ['fan', 'admin'],
      default: 'fan'
    },
    createdAt: {
      type: Date,
      default: Date.now
    }
  },
  {
    collection: 'users',
    versionKey: false
  }
);

export const User = mongoose.models.User || mongoose.model('User', userSchema);

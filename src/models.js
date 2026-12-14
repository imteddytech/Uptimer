const mongoose = require('mongoose');

const userSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true, maxlength: 80 },
  email: { type: String, required: true, unique: true, lowercase: true, trim: true, maxlength: 190 },
  passwordHash: { type: String, required: true },
  role: { type: String, enum: ['user', 'admin'], default: 'user' },
  active: { type: Boolean, default: true }
}, { timestamps: true });

const monitorSchema = new mongoose.Schema({
  owner: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  name: { type: String, required: true, trim: true, maxlength: 100 },
  url: { type: String, required: true, trim: true, maxlength: 2048 },
  enabled: { type: Boolean, default: true, index: true },
  lastCheckedAt: Date,
  lastStatus: { type: String, enum: ['up', 'down', 'pending'], default: 'pending' },
  lastStatusCode: Number,
  lastResponseTimeMs: Number,
  consecutiveFailures: { type: Number, default: 0 },
  totalChecks: { type: Number, default: 0 },
  successfulChecks: { type: Number, default: 0 }
}, { timestamps: true });
monitorSchema.index({ enabled: 1, createdAt: 1 });

const pingSchema = new mongoose.Schema({
  monitor: { type: mongoose.Schema.Types.ObjectId, ref: 'Monitor', required: true, index: true },
  owner: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  checkedAt: { type: Date, required: true, index: true },
  status: { type: String, enum: ['up', 'down'], required: true },
  statusCode: Number,
  responseTimeMs: Number,
  error: { type: String, maxlength: 500 }
}, { timestamps: true });
pingSchema.index({ monitor: 1, checkedAt: -1 });

// A shared lease prevents duplicate minute checks when multiple app instances run.
const lockSchema = new mongoose.Schema({
  _id: { type: String, required: true },
  lockedUntil: { type: Date, required: true },
  holder: { type: String, required: true }
}, { versionKey: false });

module.exports = {
  User: mongoose.model('User', userSchema),
  Monitor: mongoose.model('Monitor', monitorSchema),
  Ping: mongoose.model('Ping', pingSchema),
  JobLock: mongoose.model('JobLock', lockSchema)
};

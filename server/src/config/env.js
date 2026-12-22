const path = require('path');
const dotenv = require('dotenv');

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

function required(name, fallback) {
  const value = process.env[name] || fallback;
  if (!value) {
    // Fail fast on missing critical config, but allow tests to inject their own values.
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

const nodeEnv = process.env.NODE_ENV || 'development';
const isProd = nodeEnv === 'production';

// In production never fall back to the local-dev defaults: fail fast with a
// clear message instead of silently trying to reach a MongoDB on 127.0.0.1.
if (isProd) {
  if (!process.env.MONGODB_URI) {
    throw new Error(
      'Missing required environment variable: MONGODB_URI (set it to your MongoDB Atlas connection string)'
    );
  }
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
    throw new Error(
      'Missing or too short environment variable: JWT_SECRET (use a random string of at least 32 characters in production)'
    );
  }
}

const env = {
  nodeEnv,
  port: Number(process.env.PORT || 4000),
  mongoUri: process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/roster_intelligence',
  jwtSecret: process.env.JWT_SECRET || 'dev-only-insecure-secret-change-me',
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '12h',
  clientUrl: process.env.CLIENT_URL || 'http://localhost:5173',
  cookieName: process.env.COOKIE_NAME || 'rostar_session',
  seed: {
    managerEmail: process.env.SEED_MANAGER_EMAIL || 'manager@pvn.demo',
    managerPassword: process.env.SEED_MANAGER_PASSWORD || 'Manager@123',
    leadPassword: process.env.SEED_LEAD_PASSWORD || 'PodLead@123',
    force: process.env.SEED_FORCE === 'true',
    // Demo deployments start from an empty Atlas database; seed it once on
    // boot instead of leaving every login stuck at "Invalid email or password".
    // Tests never auto-seed because they seed their own isolated database.
    onEmpty:
      process.env.SEED_ON_EMPTY !== undefined
        ? !['false', '0', 'no'].includes(String(process.env.SEED_ON_EMPTY).toLowerCase())
        : nodeEnv !== 'test',
    // Also recreate configured demo login accounts if they are missing from an
    // existing (partially seeded/restored) database. Existing accounts and
    // passwords are left untouched.
    repairAccounts:
      process.env.SEED_REPAIR_ACCOUNTS !== undefined
        ? !['false', '0', 'no'].includes(String(process.env.SEED_REPAIR_ACCOUNTS).toLowerCase())
        : nodeEnv !== 'test',
  },
  isProd,
};

env.required = required;

module.exports = env;

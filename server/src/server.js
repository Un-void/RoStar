const env = require('./config/env');
const { connectDatabase } = require('./config/db');
const User = require('./models/User');
const Employee = require('./models/Employee');
const { seed } = require('./seed/seed');
const app = require('./app');

async function ensureDatabaseSeeded() {
  if (!env.seed.onEmpty) return;
  const [users, employees] = await Promise.all([
    User.estimatedDocumentCount(),
    Employee.estimatedDocumentCount(),
  ]);
  if (users === 0 && employees === 0) {
    console.log('[api] Database is empty — seeding demo dataset with configured SEED_* credentials…');
    await seed({ force: false });
  } else if (users === 0) {
    console.warn('[api] No user accounts found. Run `npm run seed -- --force` to rebuild the demo accounts.');
  }
}

async function start() {
  try {
    await connectDatabase();
    await ensureDatabaseSeeded();
    app.listen(env.port, () => {
      console.log(`[api] RoStar API listening on http://localhost:${env.port} (${env.nodeEnv})`);
    });
  } catch (error) {
    console.error('[api] Failed to start:', error.message);
    process.exit(1);
  }
}

start();

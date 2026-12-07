require('dotenv').config();
const db = require('./db');
(async () => {
  await db.seed();
  console.log(`Database ready (${db.mode}). Admin login: admin@shop.com / admin123`);
  await db.close();
})().catch(e => { console.error(e); process.exit(1); });

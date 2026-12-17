/**
 * Corrige cierre Vielka 26-ago tras ajuste CC-58 (6000→600).
 *   node src/scripts/fix-cierre-vielka-26ago.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { getConnection, pool } = require('../config/db');
const { recalcularCierreCajaSiExiste } = require('../utils/recalcularCierreCaja');

const COB1 = 'COB-mq879bqw';
const DIA = '2026-08-26';

(async () => {
  const conn = await getConnection();
  try {
    await conn.beginTransaction();
    const r = await recalcularCierreCajaSiExiste(conn, COB1, DIA);
    await conn.commit();
    console.log(JSON.stringify({ ok: true, cierre: r }, null, 2));
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
    await pool.end();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

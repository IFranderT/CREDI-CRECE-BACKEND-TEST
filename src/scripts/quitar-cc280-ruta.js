require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { getConnection, pool, query } = require('../config/db');
const { bumpCarteraVersion } = require('../utils/carteraVersion');

(async () => {
  const conn = await getConnection();
  try {
    const [r] = await conn.execute(
      `DELETE FROM Ruta_Clientes WHERE cliente_id = 'CC-280' AND ruta_id = 'RUTA-COB-mq879qxc'`
    );
    console.log('removed from route', r.affectedRows);
  } finally {
    conn.release();
  }
  const v = await bumpCarteraVersion(null, ['COB-mq879qxc']);
  console.log('bump', v);
  const still = await query(
    `SELECT cliente_id, orden_visita FROM Ruta_Clientes WHERE cliente_id IN ('CC-280','CC-290')`
  );
  console.log('ruta ahora', still);
  await pool.end();
})().catch(async (e) => {
  console.error(e);
  try {
    await pool.end();
  } catch {}
  process.exit(1);
});

require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { getConnection, pool, query } = require('../config/db');
const { bumpCarteraVersion } = require('../utils/carteraVersion');

(async () => {
  const conn = await getConnection();
  try {
    const [ex] = await conn.execute(
      `SELECT ruta_id, cliente_id FROM Ruta_Clientes WHERE cliente_id = 'CC-280' AND ruta_id = 'RUTA-COB-mq879qxc'`
    );
    if (!ex.length) {
      await conn.execute(
        `INSERT INTO Ruta_Clientes (ruta_id, cliente_id, orden_visita) VALUES (?, ?, ?)`,
        ['RUTA-COB-mq879qxc', 'CC-280', 94]
      );
      console.log('restored CC-280 on route orden 94');
    } else {
      console.log('CC-280 already on route');
    }
  } finally {
    conn.release();
  }
  const v = await bumpCarteraVersion(null, ['COB-mq879qxc']);
  console.log('bump', v);
  const still = await query(
    `SELECT cliente_id, orden_visita FROM Ruta_Clientes WHERE cliente_id IN ('CC-280','CC-290') ORDER BY cliente_id`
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

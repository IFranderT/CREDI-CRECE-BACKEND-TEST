/**
 * CC-226 Jelixa — reasignar a Álvaro (Cobrador 2), no Vielka.
 *   node src/scripts/reasignar-jelixa-cc226-alvaro.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query, pool } = require('../config/db');
const { sincronizarRutaClienteAsignado, optimizarOrdenRuta } = require('../utils/rutas');
const { bumpCarteraVersion } = require('../utils/carteraVersion');

const CLIENTE_ID = 'CC-226';
const COB2 = 'COB-mq879qxc';
const VIELKA = 'COB-mq879bqw';

(async () => {
  const prev = await query(
    `SELECT c.id, c.nombre_completo, c.cobrador_id, u.nombre_completo AS cobrador
     FROM Clientes c LEFT JOIN Usuarios u ON u.id = c.cobrador_id
     WHERE c.id = ? AND c.deleted_at IS NULL`,
    [CLIENTE_ID]
  );
  if (!prev.length) throw new Error('CC-226 no encontrado');

  const cob2 = await query(`SELECT nombre_completo FROM Usuarios WHERE id = ?`, [COB2]);
  await query(`UPDATE Clientes SET cobrador_id = ?, updated_at = NOW(), is_synced = 1 WHERE id = ?`, [
    COB2,
    CLIENTE_ID,
  ]);

  const rutaId = await sincronizarRutaClienteAsignado(CLIENTE_ID, COB2, cob2[0]?.nombre_completo);
  await optimizarOrdenRuta(rutaId);
  await bumpCarteraVersion(null, [prev[0].cobrador_id, COB2].filter(Boolean));

  const after = await query(
    `SELECT c.id, c.nombre_completo, u.nombre_completo AS cobrador, r.id AS ruta_id, r.nombre AS ruta
     FROM Clientes c
     LEFT JOIN Usuarios u ON u.id = c.cobrador_id
     LEFT JOIN Ruta_Clientes rc ON rc.cliente_id = c.id
     LEFT JOIN Rutas r ON r.id = rc.ruta_id AND r.activa = 1 AND r.deleted_at IS NULL
     WHERE c.id = ?`,
    [CLIENTE_ID]
  );

  console.log(
    JSON.stringify(
      {
        ok: true,
        antes: prev[0],
        despues: after[0],
        quitada_de: VIELKA,
      },
      null,
      2
    )
  );
  await pool.end();
})().catch(async (e) => {
  console.error(e);
  try {
    await pool.end();
  } catch (_) {}
  process.exit(1);
});

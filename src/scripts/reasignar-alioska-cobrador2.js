require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query, pool } = require('../config/db');
const { sincronizarRutaClienteAsignado, optimizarOrdenRuta } = require('../utils/rutas');
const { bumpCarteraVersion } = require('../utils/carteraVersion');

const CLIENTE_ID = 'CC-273';

(async () => {
  const cob2 = await query(
    `SELECT u.id, u.nombre_completo FROM Usuarios u
     JOIN Roles r ON r.id = u.rol_id
     WHERE u.deleted_at IS NULL AND u.activo = 1
       AND (u.nombre_completo LIKE '%Cobrador 2%' OR u.email LIKE '%cobrador2%')
     LIMIT 1`
  );
  if (!cob2.length) throw new Error('Cobrador 2 no encontrado');
  const cobradorId = cob2[0].id;

  const prev = await query(
    `SELECT c.id, c.nombre_completo, c.cobrador_id, u.nombre_completo AS cobrador
     FROM Clientes c LEFT JOIN Usuarios u ON u.id = c.cobrador_id
     WHERE c.id = ? AND c.deleted_at IS NULL LIMIT 1`,
    [CLIENTE_ID]
  );
  if (!prev.length) throw new Error('Cliente no encontrado');
  const prevCob = prev[0].cobrador_id;
  console.log('ANTES', prev[0]);

  await query(`UPDATE Clientes SET cobrador_id = ?, updated_at = NOW() WHERE id = ?`, [
    cobradorId,
    CLIENTE_ID,
  ]);

  const rutaId = await sincronizarRutaClienteAsignado(
    CLIENTE_ID,
    cobradorId,
    cob2[0].nombre_completo
  );
  await optimizarOrdenRuta(rutaId);
  await bumpCarteraVersion(null, [prevCob, cobradorId].filter(Boolean));

  const after = await query(
    `SELECT c.id, c.nombre_completo, u.nombre_completo AS cobrador, r.nombre AS ruta, r.id AS ruta_id
     FROM Clientes c
     LEFT JOIN Usuarios u ON u.id = c.cobrador_id
     LEFT JOIN Ruta_Clientes rc ON rc.cliente_id = c.id
     LEFT JOIN Rutas r ON r.id = rc.ruta_id AND r.deleted_at IS NULL AND r.activa = 1
     WHERE c.id = ?`,
    [CLIENTE_ID]
  );
  console.log('DESPUES', after[0]);
  await pool.end?.();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

/**
 * CC-279 Martha — cobrador Vielka pero sin fila en Ruta_Clientes (no aparece en ruta).
 *   node src/scripts/reparar-ruta-cc279-vielka.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query, pool } = require('../config/db');
const { sincronizarRutaClienteAsignado, optimizarOrdenRuta } = require('../utils/rutas');
const { bumpCarteraVersion } = require('../utils/carteraVersion');

const CODIGO = 'CC-279';
const VIELKA = 'COB-mq879bqw';

(async () => {
  const prev = await query(
    `SELECT c.id, c.nombre_completo, c.cobrador_id, u.nombre_completo AS cobrador,
            p.estado, p.dias_de_cobro, p.saldo_pendiente
     FROM Clientes c
     LEFT JOIN Usuarios u ON u.id = c.cobrador_id
     LEFT JOIN Prestamos p ON p.cliente_id = c.id AND p.estado = 'Activo' AND p.deleted_at IS NULL
     WHERE c.id = ? AND c.deleted_at IS NULL`,
    [CODIGO]
  );
  if (!prev.length) throw new Error('CC-279 no encontrado');

  const rutasPrev = await query(
    `SELECT r.id, r.nombre, u.nombre_completo AS cobrador
     FROM Ruta_Clientes rc
     JOIN Rutas r ON r.id = rc.ruta_id
     LEFT JOIN Usuarios u ON u.id = r.cobrador_id
     WHERE rc.cliente_id = ?`,
    [CODIGO]
  );

  if (prev[0].cobrador_id !== VIELKA) {
    await query(`UPDATE Clientes SET cobrador_id = ?, updated_at = NOW() WHERE id = ?`, [VIELKA, CODIGO]);
  }

  const [vielka] = await query(`SELECT nombre_completo FROM Usuarios WHERE id = ?`, [VIELKA]);
  const rutaId = await sincronizarRutaClienteAsignado(CODIGO, VIELKA, vielka?.nombre_completo);
  await optimizarOrdenRuta(rutaId);
  const version = await bumpCarteraVersion(null, [VIELKA]);

  const after = await query(
    `SELECT c.id, c.nombre_completo, u.nombre_completo AS cobrador,
            r.id AS ruta_id, r.nombre AS ruta, rc.orden_visita,
            p.dias_de_cobro, p.saldo_pendiente
     FROM Clientes c
     LEFT JOIN Usuarios u ON u.id = c.cobrador_id
     LEFT JOIN Ruta_Clientes rc ON rc.cliente_id = c.id
     LEFT JOIN Rutas r ON r.id = rc.ruta_id AND r.activa = 1 AND r.deleted_at IS NULL
     LEFT JOIN Prestamos p ON p.cliente_id = c.id AND p.estado = 'Activo' AND p.deleted_at IS NULL
     WHERE c.id = ?`,
    [CODIGO]
  );

  console.log(
    JSON.stringify(
      {
        ok: true,
        antes: { cliente: prev[0], rutas: rutasPrev },
        despues: after[0],
        ruta_id: rutaId,
        version,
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

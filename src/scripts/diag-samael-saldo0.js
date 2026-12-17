require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query, pool } = require('../config/db');

(async () => {
  // Relación entre CC-280 y CC-290
  for (const id of ['CC-280', 'CC-290', 'CC-202']) {
    const c = await query(`SELECT * FROM Clientes WHERE id = ?`, [id]);
    const p = await query(
      `SELECT id, estado, saldo_pendiente, renovacion_previa_id, fecha_desembolso, numero_recibo_fisico, monto_desembolsado
       FROM Prestamos WHERE cliente_id = ? AND deleted_at IS NULL ORDER BY fecha_desembolso DESC`,
      [id]
    );
    console.log(id, c[0]?.nombre_completo, c[0]?.cedula, 'ruta?', c[0]?.cobrador_id);
    console.log('prestamos', p);
  }

  // Pagos de hoy Alvaro (cobrador 2)
  const hoy = await query(
    `SELECT pg.id, pg.prestamo_id, pg.monto_pagado, pg.fecha_pago, pg.tipo_cobro, pg.is_synced,
            c.id AS cliente_id, c.nombre_completo, p.estado, p.saldo_pendiente
     FROM Pagos pg
     JOIN Prestamos p ON p.id = pg.prestamo_id
     JOIN Clientes c ON c.id = p.cliente_id
     WHERE pg.cobrador_id = 'COB-mq879qxc' AND pg.deleted_at IS NULL
       AND pg.fecha_pago >= '2026-09-26' AND pg.fecha_pago < '2026-09-27'
     ORDER BY pg.fecha_pago`
  );
  console.log('\npagos hoy Alvaro', hoy);

  // Ruta: ¿ambos Dannys en ruta?
  const ruta = await query(
    `SELECT rc.ruta_id, rc.cliente_id, rc.orden_visita, r.nombre, r.cobrador_id
     FROM Ruta_Clientes rc
     JOIN Rutas r ON r.id = rc.ruta_id
     WHERE rc.cliente_id IN ('CC-280','CC-290','CC-202')`
  );
  console.log('ruta', ruta);

  // Prestamos Pagado con saldo 0 que aún podrían estar en agenda (misma persona)
  const activosAlvaro = await query(
    `SELECT c.id, c.nombre_completo, p.id AS prestamo_id, p.estado, p.saldo_pendiente, p.cuota_semanal_base
     FROM Clientes c
     JOIN Prestamos p ON p.cliente_id = c.id AND p.deleted_at IS NULL AND p.estado = 'Activo'
     WHERE c.cobrador_id = 'COB-mq879qxc' AND c.deleted_at IS NULL
       AND UPPER(c.nombre_completo) LIKE '%SAMAEL%' OR (c.cobrador_id='COB-mq879qxc' AND UPPER(c.nombre_completo) LIKE '%SAMUEL%')`
  );
  console.log('activos samael/samuel Alvaro', activosAlvaro);

  await pool.end();
})().catch(async (e) => {
  console.error(e);
  try {
    await pool.end();
  } catch {}
  process.exit(1);
});

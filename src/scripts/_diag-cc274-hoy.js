/** Solo lectura: ¿CC-274 renovó hoy? */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
require('dotenv').config({ path: require('path').join(__dirname, '../../.env') });
const { query, pool } = require('../config/db');
const { fechaCalendarioISO } = require('../utils/diasCobro');
const { rangoDiaLocal } = require('../utils/fechasSql');

(async () => {
  const hoy = fechaCalendarioISO();
  const { inicio, fin } = rangoDiaLocal(hoy);
  console.log(JSON.stringify({ hoy, inicio, fin }, null, 2));

  const clientes = await query(
    `SELECT id, nombre_completo, cedula, cobrador_id
     FROM Clientes
     WHERE id = 'CC-274'
        OR REPLACE(REPLACE(cedula,'-',''),' ','') LIKE '%1611502600005%'
     LIMIT 5`
  );
  console.log('cliente', clientes);

  const cid = clientes[0]?.id || 'CC-274';

  const prestamos = await query(
    `SELECT id, estado,
            ROUND(saldo_pendiente, 2) AS saldo,
            ROUND(COALESCE(monto_desembolsado, 0), 2) AS desembolsado,
            ROUND(monto_total_pagar, 2) AS total,
            DATE_FORMAT(fecha_desembolso, '%Y-%m-%d') AS desembolso,
            plazo_semanas, dias_de_cobro
     FROM Prestamos
     WHERE cliente_id = ?
       AND (deleted_at IS NULL OR deleted_at = '')
     ORDER BY fecha_desembolso DESC`,
    [cid]
  );
  console.log('prestamos', prestamos);

  const pagosHoy = await query(
    `SELECT pg.id, pg.prestamo_id,
            ROUND(pg.monto_pagado, 2) AS monto,
            DATE_FORMAT(pg.fecha_pago, '%Y-%m-%d %H:%i') AS fecha,
            pg.tipo_cobro, p.estado AS estado_prestamo,
            ROUND(p.saldo_pendiente, 2) AS saldo_prestamo
     FROM Pagos pg
     JOIN Prestamos p ON p.id = pg.prestamo_id
     WHERE p.cliente_id = ?
       AND pg.fecha_pago >= ? AND pg.fecha_pago < ?
       AND (pg.deleted_at IS NULL OR pg.deleted_at = '')
     ORDER BY pg.fecha_pago DESC`,
    [cid, inicio, fin]
  );
  console.log('pagos_hoy', pagosHoy);

  const ultimos = await query(
    `SELECT pg.id, pg.prestamo_id,
            ROUND(pg.monto_pagado, 2) AS monto,
            DATE_FORMAT(pg.fecha_pago, '%Y-%m-%d %H:%i') AS fecha,
            pg.tipo_cobro, p.estado AS estado_prestamo
     FROM Pagos pg
     JOIN Prestamos p ON p.id = pg.prestamo_id
     WHERE p.cliente_id = ?
       AND (pg.deleted_at IS NULL OR pg.deleted_at = '')
     ORDER BY pg.fecha_pago DESC
     LIMIT 10`,
    [cid]
  );
  console.log('ultimos_pagos', ultimos);

  const todosInclDeleted = await query(
    `SELECT id, estado, ROUND(saldo_pendiente,2) saldo,
            DATE_FORMAT(fecha_desembolso,'%Y-%m-%d') desembolso,
            deleted_at
     FROM Prestamos WHERE cliente_id = ?
     ORDER BY fecha_desembolso DESC`,
    [cid]
  );
  console.log('todos_prestamos_inc_deleted', todosInclDeleted);

  const activos = prestamos.filter((p) => String(p.estado).toLowerCase() === 'activo');
  const desembolsosHoy = prestamos.filter((p) => p.desembolso === hoy);
  const liquidadosHoy = pagosHoy.filter(
    (p) =>
      String(p.estado_prestamo).toLowerCase() === 'pagado' ||
      Number(p.saldo_prestamo) <= 0.01
  );

  console.log(
    'resumen',
    JSON.stringify(
      {
        activos: activos.length,
        desembolsos_hoy: desembolsosHoy.map((p) => ({ id: p.id, estado: p.estado, saldo: p.saldo })),
        pagos_hoy: pagosHoy.length,
        liquidados_via_pago_hoy: liquidadosHoy.length,
        parece_renovacion_hoy: desembolsosHoy.length > 0 && (liquidadosHoy.length > 0 || pagosHoy.length > 0),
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

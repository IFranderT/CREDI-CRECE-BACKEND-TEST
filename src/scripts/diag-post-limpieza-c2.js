/**
 * Verifica estado tras eliminar-cobros-hoy-cobrador2: liquidaciones, no pago, descuadres.
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query, pool } = require('../config/db');
const { rangoDiaLocal } = require('../utils/fechasSql');

const COB = 'COB-mq879qxc';
const fecha = process.argv[2] || '2026-07-06';

(async () => {
  const { inicio, fin } = rangoDiaLocal(fecha);

  const pagos = await query(
    `SELECT pg.id, pg.prestamo_id, pg.monto_pagado,
            c.nombre_completo, p.estado, p.saldo_pendiente, p.monto_total_pagar
     FROM Pagos pg
     JOIN Prestamos p ON p.id = pg.prestamo_id
     JOIN Clientes c ON c.id = p.cliente_id
     WHERE pg.cobrador_id = ? AND pg.fecha_pago >= ? AND pg.fecha_pago < ?
       AND pg.deleted_at IS NOT NULL
     ORDER BY pg.monto_pagado DESC`,
    [COB, inicio, fin]
  );
  console.log('\n=== Pagos anulados Cobrador 2', fecha, '===', pagos.length);

  const grandes = pagos.filter((p) => Number(p.monto_pagado) > 2000);
  console.log('\n--- Posibles liquidaciones revirtiéndose ---', grandes.length);
  for (const p of grandes) {
    console.log(
      `  ${p.nombre_completo} | cobrado C$ ${Number(p.monto_pagado).toFixed(2)} | estado=${p.estado} saldo=${Number(p.saldo_pendiente).toFixed(2)}`
    );
  }

  const stuckPagado = pagos.filter((p) => p.estado === 'Pagado' || Number(p.saldo_pendiente) <= 0.01);
  console.log('\n--- Aún Pagado o saldo ~0 (deberían estar Activo) ---', stuckPagado.length);
  for (const p of stuckPagado) {
    console.log(`  ${p.nombre_completo} | estado=${p.estado} saldo=${Number(p.saldo_pendiente).toFixed(2)}`);
  }

  const descuadres = await query(
    `SELECT c.nombre_completo, p.id AS prestamo_id, p.estado, p.saldo_pendiente,
            (SELECT COALESCE(SUM(GREATEST(0, monto_programado - COALESCE(monto_pagado,0))),0)
             FROM Cuotas_Calendario cc WHERE cc.prestamo_id=p.id AND cc.deleted_at IS NULL) AS saldo_cuotas,
            (SELECT COALESCE(SUM(monto_pagado),0) FROM Pagos pg2
             WHERE pg2.prestamo_id=p.id AND pg2.deleted_at IS NULL) AS pagos_activos
     FROM Pagos pg
     JOIN Prestamos p ON p.id = pg.prestamo_id
     JOIN Clientes c ON c.id = p.cliente_id
     WHERE pg.cobrador_id = ? AND pg.fecha_pago >= ? AND pg.fecha_pago < ?
       AND pg.deleted_at IS NOT NULL`,
    [COB, inicio, fin]
  );
  const mal = descuadres.filter(
    (d) =>
      Math.abs(Number(d.saldo_pendiente) - Number(d.saldo_cuotas)) > 0.05 ||
      (d.estado === 'Pagado' && Number(d.saldo_cuotas) > 0.05)
  );
  console.log('\n--- Descuadre saldo préstamo vs cuotas ---', mal.length);
  for (const d of mal) {
    console.log(
      `  ${d.nombre_completo} | ${d.estado} saldo=${Number(d.saldo_pendiente).toFixed(2)} cuotas=${Number(d.saldo_cuotas).toFixed(2)} pagos_act=${Number(d.pagos_activos).toFixed(2)}`
    );
  }

  const gest = await query(
    `SELECT g.id, c.nombre_completo, g.motivo,
            CASE WHEN g.deleted_at IS NULL THEN 'activa' ELSE 'anulada' END AS estado_gestion
     FROM Gestiones_No_Pago g
     JOIN Prestamos p ON p.id = g.prestamo_id
     JOIN Clientes c ON c.id = p.cliente_id
     WHERE g.cobrador_id = ? AND g.fecha_gestion >= ? AND g.fecha_gestion < ?`,
    [COB, inicio, fin]
  );
  console.log('\n--- Gestiones no pago Cobrador 2 ---', gest.length);
  for (const g of gest) {
    console.log(`  ${g.nombre_completo} | ${g.motivo} | ${g.estado_gestion}`);
  }

  const gestActivas = gest.filter((g) => g.estado_gestion === 'activa');
  console.log('\nGestiones activas (clientes siguen como no pago):', gestActivas.length);
  console.log('Gestiones anuladas (clientes vuelven a pendiente en agenda):', gest.length - gestActivas.length);

  await pool.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

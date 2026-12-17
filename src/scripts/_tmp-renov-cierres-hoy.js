require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query, pool } = require('../config/db');
const { rangoDiaLocal } = require('../utils/fechasSql');

const DIA = process.argv[2] || '2026-09-01';
const { inicio, fin } = rangoDiaLocal(DIA);

(async () => {
  const renovaciones = await query(
    `SELECT
       u.id AS cobrador_id,
       u.nombre_completo AS cobrador,
       c.id AS codigo,
       c.nombre_completo AS cliente,
       p.numero_recibo_fisico AS recibo,
       ROUND(r.saldo_pendiente_anterior, 2) AS saldo_anterior,
       ROUND(r.nuevo_desembolso, 2) AS nuevo_monto,
       ROUND(r.efectivo_entregar, 2) AS efectivo,
       ROUND(r.monto_total_a_pagar, 2) AS total_pagar,
       r.plazo_semanas AS plazo,
       ROUND(r.tasa_aplicada * 100, 2) AS tasa_pct
     FROM Renovaciones_Log r
     JOIN Prestamos p ON p.id = r.prestamo_nuevo_id AND p.deleted_at IS NULL
     JOIN Clientes c ON c.id = p.cliente_id
     JOIN Usuarios u ON u.id = r.cobrador_opero_id
     WHERE r.deleted_at IS NULL
       AND r.fecha_renovacion >= ? AND r.fecha_renovacion < ?
     ORDER BY u.nombre_completo, c.id`,
    [inicio, fin]
  );

  const porCobrador = {};
  for (const r of renovaciones) {
    if (!porCobrador[r.cobrador_id]) {
      porCobrador[r.cobrador_id] = {
        cobrador: r.cobrador,
        cantidad: 0,
        efectivo_total: 0,
        renovaciones: [],
      };
    }
    porCobrador[r.cobrador_id].cantidad += 1;
    porCobrador[r.cobrador_id].efectivo_total += Number(r.efectivo);
    porCobrador[r.cobrador_id].renovaciones.push({
      codigo: r.codigo,
      cliente: r.cliente,
      recibo: r.recibo,
      saldo_anterior: Number(r.saldo_anterior),
      nuevo_monto: Number(r.nuevo_monto),
      efectivo: Number(r.efectivo),
      total_pagar: Number(r.total_pagar),
      plazo: r.plazo,
      tasa_pct: Number(r.tasa_pct),
    });
  }
  for (const k of Object.keys(porCobrador)) {
    porCobrador[k].efectivo_total = Number(porCobrador[k].efectivo_total.toFixed(2));
  }

  const cierres = await query(
    `SELECT
       u.id AS cobrador_id,
       u.nombre_completo AS cobrador,
       ROUND(cc.monto_efectivo, 2) AS monto_efectivo,
       cc.transacciones,
       cc.fecha_cierre
     FROM Cierre_Caja cc
     JOIN Usuarios u ON u.id = cc.cobrador_id
     WHERE cc.deleted_at IS NULL AND DATE(cc.fecha_cierre) = ?
     ORDER BY u.nombre_completo`,
    [DIA]
  );

  const pagosPorCobrador = await query(
    `SELECT
       u.id AS cobrador_id,
       u.nombre_completo AS cobrador,
       COUNT(*) AS transacciones,
       ROUND(SUM(p.monto_pagado), 2) AS monto_pagos
     FROM Pagos p
     JOIN Usuarios u ON u.id = p.cobrador_id
     WHERE p.deleted_at IS NULL
       AND p.fecha_pago >= ? AND p.fecha_pago < ?
     GROUP BY u.id, u.nombre_completo
     ORDER BY u.nombre_completo`,
    [inicio, fin]
  );

  const cierresConCuadre = cierres.map((c) => {
    const pagos = pagosPorCobrador.find((p) => p.cobrador_id === c.cobrador_id);
    return {
      cobrador: c.cobrador,
      monto_efectivo: Number(c.monto_efectivo),
      transacciones: c.transacciones,
      pagos_suma: pagos ? Number(pagos.monto_pagos) : null,
      pagos_tx: pagos ? Number(pagos.transacciones) : null,
      cuadra:
        pagos &&
        Number(c.monto_efectivo) === Number(pagos.monto_pagos) &&
        Number(c.transacciones) === Number(pagos.transacciones),
    };
  });

  console.log(
    JSON.stringify(
      {
        fecha: DIA,
        renovaciones_por_cobrador: Object.values(porCobrador),
        total_renovaciones: renovaciones.length,
        cierres: cierresConCuadre,
        totales_cierres: {
          monto: Number(cierres.reduce((s, c) => s + Number(c.monto_efectivo), 0).toFixed(2)),
          transacciones: cierres.reduce((s, c) => s + Number(c.transacciones), 0),
        },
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

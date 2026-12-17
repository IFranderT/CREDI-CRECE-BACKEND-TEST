require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query, pool } = require('../config/db');

const ids = ['CC-33', 'CC-276', 'CC-165', 'CC-73', 'CC-146', 'CC-55', 'CC-16', 'CC-217', 'CC-184', 'CC-236'];

(async () => {
  for (const id of ids) {
    const p = await query(
      `SELECT p.id, p.estado, p.monto_desembolsado, p.monto_total_pagar, p.saldo_pendiente,
              p.plazo_semanas, p.tasa_interes_aplicada, p.cuota_semanal_base,
              p.fecha_desembolso, p.numero_recibo_fisico,
              (SELECT COALESCE(SUM(semanas_extra),0) FROM Historial_Prorrogas h
               WHERE h.prestamo_id=p.id AND h.deleted_at IS NULL) AS prorroga
       FROM Prestamos p WHERE p.cliente_id=? AND p.deleted_at IS NULL
       ORDER BY p.fecha_desembolso DESC LIMIT 3`,
      [id]
    );
    console.log('\n====', id);
    for (const row of p) {
      const pct =
        Number(row.monto_desembolsado) > 0
          ? Number(((Number(row.monto_total_pagar) / Number(row.monto_desembolsado) - 1) * 100).toFixed(2))
          : null;
      console.log(' prestamo', {
        estado: row.estado,
        mon: Number(row.monto_desembolsado),
        tot: Number(row.monto_total_pagar),
        saldo: Number(row.saldo_pendiente),
        pct,
        plazo: row.plazo_semanas,
        pro: Number(row.prorroga),
        cuota: Number(row.cuota_semanal_base),
        recibo: row.numero_recibo_fisico,
        fecha: row.fecha_desembolso,
      });
      const pagos = await query(
        `SELECT fecha_pago, monto_pagado FROM Pagos WHERE prestamo_id=? AND deleted_at IS NULL
         ORDER BY fecha_pago DESC LIMIT 8`,
        [row.id]
      );
      console.log(
        '  pagos',
        pagos.map((x) => `${String(x.fecha_pago).slice(0, 10)}=${Number(x.monto_pagado)}`)
      );
    }
  }
  await pool.end?.();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

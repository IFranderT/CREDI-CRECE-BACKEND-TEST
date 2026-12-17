require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query, pool } = require('../config/db');
const { rangoDiaLocal } = require('../utils/fechasSql');

(async () => {
  const { inicio, fin } = rangoDiaLocal('2026-08-12');

  const renov = await query(`
    SELECT c.id, c.nombre_completo, p.numero_recibo_fisico, p.monto_desembolsado,
           p.monto_total_pagar, p.plazo_semanas, p.saldo_pendiente, p.tasa_interes_aplicada,
           p.cuota_semanal_base,
           (SELECT COALESCE(SUM(semanas_extra),0) FROM Historial_Prorrogas h
            WHERE h.prestamo_id=p.id AND h.deleted_at IS NULL) AS prorroga
    FROM Prestamos p JOIN Clientes c ON c.id=p.cliente_id
    WHERE p.numero_recibo_fisico IN ('001981','001982') AND p.deleted_at IS NULL
  `);
  console.log('RENOV NUEVOS', renov);

  const grupos = await query(
    `SELECT cobrador_id, COUNT(*) n, SUM(monto_pagado) monto
     FROM Pagos WHERE deleted_at IS NULL AND fecha_pago>=? AND fecha_pago<?
     GROUP BY cobrador_id`,
    [inicio, fin]
  );
  console.log('PAGOS DIA', grupos);

  const cierres = await query(
    `SELECT cobrador_id, monto_efectivo, transacciones, observaciones
     FROM Cierre_Caja WHERE deleted_at IS NULL AND DATE(fecha_cierre)='2026-08-12'`
  );
  console.log('CIERRES', cierres);

  // Update Vielka cierre if short
  const vielka = 'COB-mq879bqw';
  const g = grupos.find((x) => x.cobrador_id === vielka);
  const c = cierres.find((x) => x.cobrador_id === vielka);
  if (g && c) {
    const monto = Number(g.monto);
    const n = Number(g.n);
    if (Math.abs(Number(c.monto_efectivo) - monto) > 1 || Number(c.transacciones) !== n) {
      await query(
        `UPDATE Cierre_Caja SET monto_efectivo=?, transacciones=?, observaciones=CONCAT(IFNULL(observaciones,''),' | +renov 12-ago'), updated_at=NOW()
         WHERE cobrador_id=? AND deleted_at IS NULL AND DATE(fecha_cierre)='2026-08-12'`,
        [monto, n, vielka]
      );
      console.log('CIERRE VIELKA ACTUALIZADO', { antes: c, ahora: { monto, n } });
    } else {
      console.log('CIERRE VIELKA OK');
    }
  }

  const sumDia = await query(
    `SELECT COUNT(*) n, SUM(monto_pagado) monto FROM Pagos
     WHERE deleted_at IS NULL AND fecha_pago>=? AND fecha_pago<?`,
    [inicio, fin]
  );
  console.log('TOTAL DIA', sumDia[0]);

  await pool.end?.();
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

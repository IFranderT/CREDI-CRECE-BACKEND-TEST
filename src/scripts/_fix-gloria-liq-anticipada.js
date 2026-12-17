/**
 * CC-291 Gloria: alinear monto_total_pagar tras liquidación anticipada.
 * Total contractual debe = suma de pagos (interés ya recalculado al liquidar).
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { getConnection } = require('../config/db');

const PRESTAMO_ID = '7a0fbb92-58a6-4dcf-be21-c7f9438720f8';
const DRY = process.argv.includes('--dry-run');

(async () => {
  const conn = await getConnection();
  try {
    const [[p]] = await conn.execute(
      `SELECT id, cliente_id, estado, monto_total_pagar, saldo_pendiente, monto_desembolsado
       FROM Prestamos WHERE id = ? AND deleted_at IS NULL`,
      [PRESTAMO_ID]
    );
    if (!p) throw new Error('Préstamo no encontrado');

    const [[s]] = await conn.execute(
      `SELECT COALESCE(SUM(monto_pagado),0) AS total_pagos, COUNT(*) AS n
       FROM Pagos WHERE prestamo_id = ? AND deleted_at IS NULL`,
      [PRESTAMO_ID]
    );
    const sumPagos = Number(s.total_pagos);
    const totalActual = Number(p.monto_total_pagar);
    console.log(
      JSON.stringify(
        {
          dry_run: DRY,
          prestamo_id: p.id,
          cliente_id: p.cliente_id,
          estado: p.estado,
          total_antes: totalActual,
          sum_pagos: sumPagos,
          n_pagos: Number(s.n),
          saldo: Number(p.saldo_pendiente),
          total_despues: sumPagos,
        },
        null,
        2
      )
    );

    if (p.estado !== 'Pagado' || Number(p.saldo_pendiente) > 0.01) {
      throw new Error('Solo aplica a crédito Pagado con saldo 0.');
    }
    if (Math.abs(totalActual - sumPagos) <= 1.5) {
      console.log('Ya cuadra; nada que hacer.');
      return;
    }

    if (DRY) {
      console.log('DRY-RUN: no se escribió.');
      return;
    }

    await conn.execute(
      `UPDATE Prestamos
       SET monto_total_pagar = ?, saldo_pendiente = 0, estado = 'Pagado',
           updated_at = NOW(), is_synced = 1
       WHERE id = ?`,
      [sumPagos, PRESTAMO_ID]
    );
    console.log('OK: monto_total_pagar actualizado a', sumPagos);
  } finally {
    try {
      conn.release?.();
    } catch (_) {}
    process.exit(0);
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

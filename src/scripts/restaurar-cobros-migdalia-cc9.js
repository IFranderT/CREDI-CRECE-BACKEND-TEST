/**
 * Restaura los 3 cobros de C$ 100 de Migdalia CC-9 (6, 12 y 14 ago)
 * que se anularon como duplicados. El form los tiene como días distintos
 * después de la carga 1,600 (saldo 5,300).
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { getConnection, pool, query } = require('../config/db');
const { recalcularSaldoPrestamoDesdePagos } = require('../utils/registrarPagoNube');
const { bumpCarteraVersion } = require('../utils/carteraVersion');

const PRESTAMO_ID = '62aa3464-f594-40df-a305-6c10d66c24ff';
const PAGOS = [
  'f411d6a2-c9d3-4cae-8e5b-fc5fcf330a3c', // 6 ago
  'c78dedfd-dd66-4cfe-94ca-034bb686e92f', // 12 ago
  'ac9efa8b-62c2-4a22-8c62-1fa08c75dbaa', // 14 ago
];

(async () => {
  const conn = await getConnection();
  try {
    await conn.beginTransaction();
    for (const id of PAGOS) {
      const [rows] = await conn.execute(
        `SELECT id, monto_pagado, fecha_pago, deleted_at FROM Pagos WHERE id = ? LIMIT 1`,
        [id]
      );
      if (!rows.length) throw new Error(`pago no encontrado ${id}`);
      console.log('RESTAURAR', rows[0]);
      await conn.execute(
        `UPDATE Pagos SET deleted_at = NULL, updated_at = NOW(), is_synced = 1 WHERE id = ?`,
        [id]
      );
    }
    const saldo = await recalcularSaldoPrestamoDesdePagos(conn, PRESTAMO_ID);
    await conn.commit();
    console.log('SALDO', saldo);

    const [cli] = await query(
      `SELECT cobrador_id FROM Clientes WHERE id = 'CC-9' LIMIT 1`
    );
    await bumpCarteraVersion(null, cli.cobrador_id);

    const pagos = await query(
      `SELECT fecha_pago, monto_pagado, deleted_at
       FROM Pagos WHERE prestamo_id = ? AND deleted_at IS NULL
       ORDER BY fecha_pago`,
      [PRESTAMO_ID]
    );
    let saldoRun = 6900;
    console.log('\nESTADO DE CUENTA');
    for (const p of pagos) {
      const d = new Date(p.fecha_pago);
      const ni = new Date(d.getTime() - 6 * 3600 * 1000).toISOString().slice(0, 10);
      saldoRun = Number((saldoRun - Number(p.monto_pagado)).toFixed(2));
      console.log(ni, Number(p.monto_pagado), '→', saldoRun);
    }
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
    await pool.end();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

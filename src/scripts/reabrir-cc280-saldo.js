/**
 * Reabre CC-280 (Dannys Samael): estaba Pagado/0 por liquidación mal cerrada.
 * Saldo = total 6000 − pagos 5030 = 970.
 *
 *   CONFIRM_REABRIR_CC280=yes node src/scripts/reabrir-cc280-saldo.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { getConnection, pool, query } = require('../config/db');
const { bumpCarteraVersion } = require('../utils/carteraVersion');

const PRESTAMO_ID = 'ff55e384-4ffd-4446-a72b-03df913c5eb7';
const CLIENTE_ID = 'CC-280';
const COBRADOR_ID = 'COB-mq879qxc';

(async () => {
  const pRows = await query(
    `SELECT id, cliente_id, estado, saldo_pendiente, monto_total_pagar
     FROM Prestamos WHERE id = ? AND deleted_at IS NULL`,
    [PRESTAMO_ID]
  );
  if (!pRows.length) throw new Error('Préstamo no encontrado');
  const p = pRows[0];

  const sumRows = await query(
    `SELECT COALESCE(SUM(monto_pagado), 0) AS t
     FROM Pagos WHERE prestamo_id = ? AND deleted_at IS NULL`,
    [PRESTAMO_ID]
  );
  const pagado = Number(sumRows[0].t);
  const total = Number(p.monto_total_pagar);
  const saldo = Number((total - pagado).toFixed(2));

  console.log('antes', {
    cliente: p.cliente_id,
    estado: p.estado,
    saldo: p.saldo_pendiente,
    total,
    pagado,
    saldo_correcto: saldo,
  });

  if (saldo <= 0.01) {
    console.log('Nada que reabrir: ya está cubierto.');
    await pool.end();
    return;
  }

  if (process.env.CONFIRM_REABRIR_CC280 !== 'yes') {
    console.log('Dry-run. Ejecute con CONFIRM_REABRIR_CC280=yes');
    await pool.end();
    return;
  }

  const conn = await getConnection();
  try {
    await conn.beginTransaction();
    await conn.execute(
      `UPDATE Prestamos SET
         estado = 'Activo',
         saldo_pendiente = ?,
         updated_at = NOW(),
         is_synced = 1
       WHERE id = ?`,
      [saldo, PRESTAMO_ID]
    );
    await conn.commit();
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }

  const version = await bumpCarteraVersion(null, [COBRADOR_ID]);
  const despues = await query(
    `SELECT id, cliente_id, estado, saldo_pendiente, monto_total_pagar
     FROM Prestamos WHERE id = ?`,
    [PRESTAMO_ID]
  );
  console.log(JSON.stringify({ ok: true, cliente: CLIENTE_ID, despues: despues[0], version }, null, 2));
  await pool.end();
})().catch(async (e) => {
  console.error(e);
  try {
    await pool.end();
  } catch {}
  process.exit(1);
});

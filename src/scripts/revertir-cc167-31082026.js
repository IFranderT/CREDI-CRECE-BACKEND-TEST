/** Revierte CC-167 al saldo nube previo (4450) si fue ajustado por operar-saldos. */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { getConnection, pool } = require('../config/db');
const { bumpCarteraVersion } = require('../utils/carteraVersion');

(async () => {
  const conn = await getConnection();
  try {
    const [rows] = await conn.execute(
      `SELECT p.id, ROUND(p.saldo_pendiente,2) saldo, p.estado, c.cobrador_id
       FROM Prestamos p JOIN Clientes c ON c.id=p.cliente_id
       WHERE c.id='CC-167' AND p.deleted_at IS NULL AND p.estado='Activo'
       ORDER BY p.updated_at DESC LIMIT 1`
    );
    if (!rows.length) {
      console.log(JSON.stringify({ ok: true, accion: 'sin_prestamo_activo' }));
      return;
    }
    const p = rows[0];
    const saldo = Number(p.saldo);
    if (Math.abs(saldo - 4600) > 1) {
      console.log(JSON.stringify({ ok: true, accion: 'sin_cambio', saldo_actual: saldo }));
      return;
    }
    await conn.beginTransaction();
    await conn.execute(
      `UPDATE Prestamos SET saldo_pendiente=4450, estado='Activo', is_synced=1, updated_at=NOW() WHERE id=?`,
      [p.id]
    );
    await conn.commit();
    await bumpCarteraVersion(null, [p.cobrador_id]);
    console.log(JSON.stringify({ ok: true, accion: 'revertido', saldo_antes: saldo, saldo_despues: 4450 }));
  } catch (e) {
    try {
      await conn.rollback();
    } catch (_) {}
    throw e;
  } finally {
    conn.release();
  }
  await pool.end();
})().catch(async (e) => {
  console.error(e);
  try {
    await pool.end();
  } catch (_) {}
  process.exit(1);
});

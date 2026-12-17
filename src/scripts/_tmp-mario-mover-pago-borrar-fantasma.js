/**
 * CC-31 Mario: mover pago C$200 del fantasma 7f0607e5… al válido 856e5b92…
 * y soft-delete del crédito fantasma (+ su Renovaciones_Log).
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.vercel.tokyo-import') });
const mysql = require('mysql2/promise');
const { bumpCarteraVersion } = require('../utils/carteraVersion');
const { recalcularSaldoPrestamoDesdePagos } = require('../utils/registrarPagoNube');

const VALIDO = '856e5b92-a767-4373-a692-1abdd83dc48d';
const FANTASMA = '7f0607e5-29e3-41cd-a485-a8b3be16314c';
const PAGO = '0bca9985-81fb-44d5-8234-d3fe0b819f13';
const ACNER = 'COB-mq879bqw';
const LOG_FANTASMA = 'dc5b3688-77b9-4f90-b2ce-c941764a233d';

(async () => {
  const pool = mysql.createPool({
    host: process.env.DB_HOST,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    port: 4000,
    ssl: { minVersion: 'TLSv1.2', rejectUnauthorized: true },
  });
  const conn = await pool.getConnection();
  try {
    const [[v]] = await conn.execute(
      `SELECT id, estado, saldo_pendiente, monto_total_pagar, deleted_at FROM Prestamos WHERE id = ?`,
      [VALIDO]
    );
    const [[f]] = await conn.execute(
      `SELECT id, estado, saldo_pendiente, monto_total_pagar, deleted_at FROM Prestamos WHERE id = ?`,
      [FANTASMA]
    );
    const [[pg]] = await conn.execute(
      `SELECT id, prestamo_id, monto_pagado, deleted_at FROM Pagos WHERE id = ?`,
      [PAGO]
    );
    if (!v || !f || !pg) throw new Error('Faltan registros');
    if (pg.prestamo_id !== FANTASMA) throw new Error(`Pago no está en fantasma: ${pg.prestamo_id}`);
    if (pg.deleted_at) throw new Error('Pago ya borrado');
    if (Number(pg.monto_pagado) !== 200) throw new Error(`Monto inesperado ${pg.monto_pagado}`);

    console.log('antes', {
      valido: { saldo: Number(v.saldo_pendiente), estado: v.estado },
      fantasma: { saldo: Number(f.saldo_pendiente), estado: f.estado },
      pago: { monto: Number(pg.monto_pagado), prestamo: pg.prestamo_id.slice(0, 8) },
    });

    await conn.beginTransaction();

    // 1) Mover pago al crédito válido
    await conn.execute(
      `UPDATE Pagos SET prestamo_id = ?, updated_at = NOW(), is_synced = 1 WHERE id = ?`,
      [VALIDO, PAGO]
    );

    // 2) Recalcular saldos
    await recalcularSaldoPrestamoDesdePagos(conn, VALIDO);
    await recalcularSaldoPrestamoDesdePagos(conn, FANTASMA);

    // 3) Soft-delete fantasma + log + historial prórrogas
    await conn.execute(
      `UPDATE Prestamos
       SET deleted_at = NOW(), estado = 'Cancelado', updated_at = NOW(), is_synced = 1
       WHERE id = ? AND deleted_at IS NULL`,
      [FANTASMA]
    );
    await conn.execute(
      `UPDATE Renovaciones_Log
       SET deleted_at = NOW(), updated_at = NOW(), is_synced = 1
       WHERE prestamo_nuevo_id = ? AND deleted_at IS NULL`,
      [FANTASMA]
    );
    // por id conocido también
    await conn.execute(
      `UPDATE Renovaciones_Log
       SET deleted_at = NOW(), updated_at = NOW(), is_synced = 1
       WHERE id = ? AND deleted_at IS NULL`,
      [LOG_FANTASMA]
    );
    await conn.execute(
      `UPDATE Historial_Prorrogas
       SET deleted_at = NOW(), is_synced = 1
       WHERE prestamo_id = ? AND deleted_at IS NULL`,
      [FANTASMA]
    );

    await conn.commit();

    const [[v2]] = await conn.execute(
      `SELECT saldo_pendiente, estado, deleted_at FROM Prestamos WHERE id = ?`,
      [VALIDO]
    );
    const [[f2]] = await conn.execute(
      `SELECT saldo_pendiente, estado, deleted_at FROM Prestamos WHERE id = ?`,
      [FANTASMA]
    );
    const [[pg2]] = await conn.execute(
      `SELECT prestamo_id, monto_pagado, deleted_at FROM Pagos WHERE id = ?`,
      [PAGO]
    );
    const [activos] = await conn.execute(
      `SELECT id, saldo_pendiente, deleted_at FROM Prestamos
       WHERE cliente_id = 'CC-31' AND estado = 'Activo' AND deleted_at IS NULL`
    );

    console.log('despues', {
      valido: { saldo: Number(v2.saldo_pendiente), estado: v2.estado },
      fantasma: { saldo: Number(f2.saldo_pendiente), estado: f2.estado, deleted: !!f2.deleted_at },
      pago: { prestamo: pg2.prestamo_id.slice(0, 8), monto: Number(pg2.monto_pagado) },
      activos_cc31: activos.map((a) => ({ id: a.id.slice(0, 8), saldo: Number(a.saldo_pendiente) })),
    });

    await bumpCarteraVersion(null, [ACNER]);
  } catch (e) {
    try {
      await conn.rollback();
    } catch (_) {}
    console.error(e);
    process.exitCode = 1;
  } finally {
    conn.release();
    await pool.end();
  }
})();

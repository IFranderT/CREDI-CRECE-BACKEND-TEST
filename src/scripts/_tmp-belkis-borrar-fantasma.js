/**
 * CC-217 Belkis: si el fantasma 3bd0cef6… no tiene pagos, soft-delete
 * y dejar solo el válido 084edde7… (10 sem, 7500).
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.vercel.tokyo-import') });
const mysql = require('mysql2/promise');
const { bumpCarteraVersion } = require('../utils/carteraVersion');

const VALIDO = '084edde7-b161-4cd4-be48-f53f659fdd2b';
const FANTASMA = '3bd0cef6-ccd3-4054-90b1-8840cdcbfe72';
const ACNER = 'COB-mq879bqw';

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
      `SELECT id, estado, saldo_pendiente, plazo_semanas, monto_total_pagar, deleted_at
       FROM Prestamos WHERE id = ?`,
      [VALIDO]
    );
    const [[f]] = await conn.execute(
      `SELECT id, estado, saldo_pendiente, plazo_semanas, monto_total_pagar, deleted_at
       FROM Prestamos WHERE id = ?`,
      [FANTASMA]
    );
    const [pagosF] = await conn.execute(
      `SELECT id, monto_pagado, fecha_pago, deleted_at FROM Pagos WHERE prestamo_id = ?`,
      [FANTASMA]
    );
    const [pagosV] = await conn.execute(
      `SELECT id, monto_pagado, fecha_pago, deleted_at FROM Pagos WHERE prestamo_id = ?`,
      [VALIDO]
    );

    console.log('antes', {
      valido: {
        estado: v?.estado,
        plazo: v?.plazo_semanas,
        saldo: Number(v?.saldo_pendiente),
        total: Number(v?.monto_total_pagar),
        pagos: pagosV.length,
      },
      fantasma: {
        estado: f?.estado,
        plazo: f?.plazo_semanas,
        saldo: Number(f?.saldo_pendiente),
        total: Number(f?.monto_total_pagar),
        pagos_total_filas: pagosF.length,
        pagos_vivos: pagosF.filter((x) => !x.deleted_at).length,
        detalle: pagosF,
      },
    });

    if (!v || !f) throw new Error('Faltan préstamos');
    if (f.deleted_at) {
      console.log('Fantasma ya borrado — nada que hacer');
      return;
    }
    const vivos = pagosF.filter((x) => !x.deleted_at);
    if (vivos.length > 0) {
      throw new Error(`Fantasma tiene ${vivos.length} pago(s) vivo(s); no borrar automáticamente.`);
    }

    await conn.beginTransaction();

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
    await conn.execute(
      `UPDATE Historial_Prorrogas
       SET deleted_at = NOW(), is_synced = 1
       WHERE prestamo_id = ? AND deleted_at IS NULL`,
      [FANTASMA]
    );

    await conn.commit();

    const [activos] = await conn.execute(
      `SELECT id, plazo_semanas, saldo_pendiente, monto_total_pagar, estado
       FROM Prestamos
       WHERE cliente_id = 'CC-217' AND estado = 'Activo' AND deleted_at IS NULL`
    );
    const [[f2]] = await conn.execute(
      `SELECT estado, deleted_at FROM Prestamos WHERE id = ?`,
      [FANTASMA]
    );

    console.log('despues', {
      fantasma: { estado: f2.estado, deleted: !!f2.deleted_at },
      activos_cc217: activos.map((a) => ({
        id: a.id.slice(0, 8),
        plazo: a.plazo_semanas,
        saldo: Number(a.saldo_pendiente),
        total: Number(a.monto_total_pagar),
      })),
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

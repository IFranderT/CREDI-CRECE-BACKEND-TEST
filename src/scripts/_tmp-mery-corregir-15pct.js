/**
 * Mery CC-24 renovación 19-oct: corregir a 6 sem base + 1 prórroga, interés global 15%.
 * Válido: 5ff1ec91-…  |  Fantasma dup: 5a7f71ef-… (soft-delete)
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.vercel.tokyo-import') });
const { v4: uuidv4 } = require('uuid');
const mysql = require('mysql2/promise');
const { bumpCarteraVersion } = require('../utils/carteraVersion');

const VALIDO = '5ff1ec91-0dda-47f5-9877-7c7c2d67ccc1';
const DUP = '5a7f71ef-b820-4657-80b0-6064d9f1cf9d';
const LOG_VALIDO = 'cca912d3-e137-49d7-aa92-818a4ffd0161';
const LOG_DUP = '5e9f88d1-8f9a-45bf-930d-c5e0d1e16f48';
const ACNER = 'COB-mq879bqw';

const DESEMBOLSO = 6000;
const TASA = 0.15;
const TOTAL = 6900; // 6000 * 1.15
const PLAZO_TOTAL = 7; // 6 base + 1 prórroga
const CUOTA = 985.71; // 6900 / 7
const EFECTIVO = 3300; // 6000 - 2700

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
    const [[antes]] = await conn.execute(
      `SELECT id, tasa_interes_aplicada, monto_total_pagar, cuota_semanal_base,
              saldo_pendiente, plazo_semanas, estado
       FROM Prestamos WHERE id = ?`,
      [VALIDO]
    );
    console.log('antes', antes);

    const [pagos] = await conn.execute(
      `SELECT id, monto_pagado FROM Pagos WHERE prestamo_id = ? AND deleted_at IS NULL`,
      [VALIDO]
    );
    if (pagos.length) {
      throw new Error(`Hay cobros en el crédito nuevo (${pagos.length}); no auto-corregir saldo.`);
    }

    await conn.beginTransaction();

    await conn.execute(
      `UPDATE Prestamos SET
         tasa_interes_aplicada = ?,
         monto_total_pagar = ?,
         cuota_semanal_base = ?,
         saldo_pendiente = ?,
         plazo_semanas = ?,
         monto_desembolsado = ?,
         updated_at = NOW(),
         is_synced = 1
       WHERE id = ? AND deleted_at IS NULL`,
      [TASA, TOTAL, CUOTA, TOTAL, PLAZO_TOTAL, DESEMBOLSO, VALIDO]
    );

    await conn.execute(
      `UPDATE Renovaciones_Log SET
         tasa_aplicada = ?,
         monto_total_a_pagar = ?,
         cuota_semanal = ?,
         plazo_semanas = ?,
         nuevo_desembolso = ?,
         base_nominal = ?,
         efectivo_entregar = ?,
         updated_at = NOW(),
         is_synced = 1
       WHERE id = ?`,
      [TASA, TOTAL, CUOTA, PLAZO_TOTAL, DESEMBOLSO, DESEMBOLSO, EFECTIVO, LOG_VALIDO]
    );

    const [hist] = await conn.execute(
      `SELECT id, semanas_extra FROM Historial_Prorrogas
       WHERE prestamo_id = ? AND deleted_at IS NULL`,
      [VALIDO]
    );
    if (!hist.length) {
      await conn.execute(
        `INSERT INTO Historial_Prorrogas (
           id, prestamo_id, semanas_extra, saldo_anterior, nueva_cuota_semanal,
           fecha_prorroga, comentario, is_synced
         ) VALUES (?, ?, 1, ?, ?, NOW(), ?, 1)`,
        [
          uuidv4(),
          VALIDO,
          TOTAL,
          CUOTA,
          'Renovación: 6+1 sem (prórroga al crear) — corrección post-doble-submit',
        ]
      );
      console.log('historial prórroga +1 creado');
    } else {
      console.log('historial ya existe', hist);
    }

    // Soft-delete crédito fantasma + su log
    await conn.execute(
      `UPDATE Prestamos SET deleted_at = NOW(), estado = 'Cancelado', updated_at = NOW(), is_synced = 1
       WHERE id = ? AND deleted_at IS NULL`,
      [DUP]
    );
    await conn.execute(
      `UPDATE Renovaciones_Log SET deleted_at = NOW(), updated_at = NOW(), is_synced = 1
       WHERE id = ? AND deleted_at IS NULL`,
      [LOG_DUP]
    );
    await conn.execute(
      `UPDATE Historial_Prorrogas SET deleted_at = NOW(), is_synced = 1
       WHERE prestamo_id = ? AND deleted_at IS NULL`,
      [DUP]
    );

    await conn.commit();

    const [[despues]] = await conn.execute(
      `SELECT id, tasa_interes_aplicada, monto_total_pagar, cuota_semanal_base,
              saldo_pendiente, plazo_semanas,
              (SELECT COALESCE(SUM(semanas_extra),0) FROM Historial_Prorrogas
               WHERE prestamo_id = Prestamos.id AND deleted_at IS NULL) AS sem_prorroga
       FROM Prestamos WHERE id = ?`,
      [VALIDO]
    );
    const [[dup]] = await conn.execute(
      `SELECT id, estado, deleted_at FROM Prestamos WHERE id = ?`,
      [DUP]
    );
    console.log('despues', despues);
    console.log('dup', dup);
    console.log('plazo_base', Number(despues.plazo_semanas) - Number(despues.sem_prorroga));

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

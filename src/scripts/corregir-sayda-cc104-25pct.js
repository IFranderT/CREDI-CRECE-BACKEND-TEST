require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query, getConnection, pool } = require('../config/db');
const { bumpCarteraVersion } = require('../utils/carteraVersion');
const { v4: uuidv4 } = require('uuid');

const PRESTAMO_ID = '3aa21db1-223d-4122-bb65-d7077ae01952';
const MONTO = 7000;
const PCT = 0.25;
const TOTAL = 8750; // 7000 * 1.25
const PLAZO_BASE = 10;
const PRORROGA = 1;
const PLAZO_FINAL = 11;
const CUOTA = 875; // 8750/10
const PAGO_YA = 700;
const SALDO = TOTAL - PAGO_YA; // 8050

(async () => {
  const conn = await getConnection();
  try {
    await conn.beginTransaction();

    const [pr] = await conn.execute(
      `SELECT p.*, c.cobrador_id, c.nombre_completo
       FROM Prestamos p JOIN Clientes c ON c.id = p.cliente_id
       WHERE p.id = ? AND p.deleted_at IS NULL LIMIT 1`,
      [PRESTAMO_ID]
    );
    if (!pr.length) throw new Error('préstamo no encontrado');
    const p = pr[0];
    console.log('ANTES', {
      nombre: p.nombre_completo,
      mon: p.monto_desembolsado,
      tot: p.monto_total_pagar,
      saldo: p.saldo_pendiente,
      tasa: p.tasa_interes_aplicada,
      plazo: p.plazo_semanas,
      cuota: p.cuota_semanal_base,
    });

    const [pagos] = await conn.execute(
      `SELECT COALESCE(SUM(monto_pagado),0) AS s FROM Pagos
       WHERE prestamo_id = ? AND deleted_at IS NULL`,
      [PRESTAMO_ID]
    );
    const sumPagos = Number(pagos[0].s);
    if (Math.abs(sumPagos - PAGO_YA) > 0.01) {
      throw new Error(`suma pagos ${sumPagos} != esperado ${PAGO_YA}`);
    }

    // Soft-delete prorrogas viejas incorrectas
    await conn.execute(
      `UPDATE Historial_Prorrogas SET deleted_at = NOW(), is_synced = 1
       WHERE prestamo_id = ? AND deleted_at IS NULL`,
      [PRESTAMO_ID]
    );

    await conn.execute(
      `UPDATE Prestamos SET
         tasa_interes_aplicada = ?,
         monto_total_pagar = ?,
         saldo_pendiente = ?,
         plazo_semanas = ?,
         cuota_semanal_base = ?,
         updated_at = NOW(),
         is_synced = 1
       WHERE id = ?`,
      [PCT, TOTAL, SALDO, PLAZO_BASE, CUOTA, PRESTAMO_ID]
    );

    // Prórroga 1 semana (modelo % manda: 10 base + 1)
    const prorrogaId = uuidv4();
    await conn.execute(
      `INSERT INTO Historial_Prorrogas (
         id, prestamo_id, semanas_extra, saldo_anterior, nueva_cuota_semanal,
         fecha_prorroga, comentario, is_synced
       ) VALUES (?, ?, ?, ?, ?, NOW(), ?, 1)`,
      [
        prorrogaId,
        PRESTAMO_ID,
        PRORROGA,
        SALDO,
        CUOTA,
        'Corrección Sayda CC-104: 25% → 10 sem interés + 1 prórroga (antes 20%/8+3)',
      ]
    );
    await conn.execute(
      `UPDATE Prestamos SET plazo_semanas = ?, updated_at = NOW(), is_synced = 1 WHERE id = ?`,
      [PLAZO_FINAL, PRESTAMO_ID]
    );

    await conn.commit();

    const [after] = await conn.execute(
      `SELECT monto_desembolsado, monto_total_pagar, saldo_pendiente, tasa_interes_aplicada,
              plazo_semanas, cuota_semanal_base,
              (SELECT COALESCE(SUM(semanas_extra),0) FROM Historial_Prorrogas h
               WHERE h.prestamo_id=p.id AND h.deleted_at IS NULL) AS prorroga
       FROM Prestamos p WHERE id = ?`,
      [PRESTAMO_ID]
    );
    console.log('DESPUES', after[0]);
    console.log('Form 12-ago calza:', Number(after[0].saldo_pendiente) === 8050);

    await bumpCarteraVersion(null, p.cobrador_id);
  } catch (e) {
    try {
      await conn.rollback();
    } catch {
      /* */
    }
    throw e;
  } finally {
    conn.release();
  }
  await pool.end?.();
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

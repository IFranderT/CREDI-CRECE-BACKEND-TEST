/**
 * Restaura cobro CC-305 C$2,272 del 20-oct 17:57 (comprobante WhatsApp ref E704F1F5)
 * que se generó en el celular pero no llegó a la nube.
 * Nota: existe otro cobro 2272 hoy en CC-315 (Alex/2) con id distinto — no se toca.
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.vercel.tokyo-import') });
const { v4: uuidv4 } = require('uuid');
const mysql = require('mysql2/promise');
const { actualizarPrestamoTrasCobro } = require('../utils/registrarPagoNube');
const { bumpCarteraVersion } = require('../utils/carteraVersion');
const { rangoDiaLocal } = require('../utils/fechasSql');

const CLIENTE = 'CC-305';
const PRESTAMO = '30cc9a39-ebb2-479d-bf0f-168fc21914c5';
const COB = 'COB-mq879qxc'; // Alvaro Flores
const MONTO = 2272;
const DIA = '2026-10-20';
const FECHA_PAGO = '2026-10-20 17:57:00';
const PAGO_ID = `e704f1f5-${uuidv4().slice(9)}`;

(async () => {
  const pool = mysql.createPool({
    host: process.env.DB_HOST,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    port: 4000,
    ssl: { minVersion: 'TLSv1.2', rejectUnauthorized: true },
    waitForConnections: true,
  });

  const conn = await pool.getConnection();
  try {
    const { inicio, fin } = rangoDiaLocal(DIA);

    const [[cli]] = await conn.execute(
      `SELECT c.id, c.nombre_completo, c.cobrador_id FROM Clientes c WHERE c.id = ?`,
      [CLIENTE]
    );
    const [[pr]] = await conn.execute(
      `SELECT * FROM Prestamos WHERE id = ? AND deleted_at IS NULL`,
      [PRESTAMO]
    );
    if (!pr) throw new Error('Préstamo no encontrado');
    console.log('cliente', cli);
    console.log('prestamo antes', { saldo: pr.saldo_pendiente, estado: pr.estado });

    const [ya] = await conn.execute(
      `SELECT id, monto_pagado, fecha_pago, deleted_at FROM Pagos
       WHERE prestamo_id = ? AND deleted_at IS NULL
         AND fecha_pago >= ? AND fecha_pago < ? AND ABS(monto_pagado - ?) < 0.05`,
      [PRESTAMO, inicio, fin, MONTO]
    );
    if (ya.length) {
      console.log('Ya hay cobro 2272 hoy en CC-305 — no duplicar', ya);
      return;
    }

    const [byRef] = await conn.execute(
      `SELECT id, monto_pagado, deleted_at, prestamo_id FROM Pagos WHERE id LIKE 'e704f1f5%'`
    );
    if (byRef.length) {
      console.log('Ya existe id con ref E704F1F5', byRef);
      return;
    }

    const saldoAntes = Number(pr.saldo_pendiente);
    if (MONTO > saldoAntes + 0.01) throw new Error(`monto ${MONTO} > saldo ${saldoAntes}`);

    await conn.beginTransaction();

    await conn.execute(
      `INSERT INTO Pagos (
         id, prestamo_id, cobrador_id, monto_pagado, fecha_pago,
         latitud, longitud, registrado_por_admin, operador_id, tipo_cobro, is_synced
       ) VALUES (?, ?, ?, ?, ?, 0, 0, 0, ?, 'personalizado', 1)`,
      [PAGO_ID, PRESTAMO, COB, MONTO, FECHA_PAGO, COB]
    );

    await actualizarPrestamoTrasCobro(conn, PRESTAMO, {
      esLiquidacion: false,
      prestamo: pr,
      montoEfectivo: MONTO,
    });

    const [cierre] = await conn.execute(
      `SELECT id, monto_efectivo, transacciones FROM Cierre_Caja
       WHERE cobrador_id = ? AND deleted_at IS NULL AND DATE(fecha_cierre) = ?
       ORDER BY updated_at DESC LIMIT 1`,
      [COB, DIA]
    );
    if (cierre.length) {
      const c = cierre[0];
      await conn.execute(
        `UPDATE Cierre_Caja
         SET monto_efectivo = ?, transacciones = ?, updated_at = NOW(), is_synced = 1
         WHERE id = ?`,
        [Number(c.monto_efectivo) + MONTO, Number(c.transacciones) + 1, c.id]
      );
      console.log('cierre actualizado', c.id);
    }

    await conn.commit();

    const [[prAfter]] = await conn.execute(
      `SELECT saldo_pendiente, estado FROM Prestamos WHERE id = ?`,
      [PRESTAMO]
    );
    console.log('OK', {
      pago_id: PAGO_ID,
      saldo_antes: saldoAntes,
      saldo_despues: Number(prAfter.saldo_pendiente),
      esperado_comprobante: 6820,
    });

    await bumpCarteraVersion(null, [COB]);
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

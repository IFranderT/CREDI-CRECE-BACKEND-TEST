/**
 * Restaura cobro CC-52 C$500 del 19-oct 14:04 (comprobante WhatsApp ref 3F3460CF)
 * que se generó en el celular pero no llegó a la nube.
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.vercel.tokyo-import') });
const { v4: uuidv4 } = require('uuid');
const mysql = require('mysql2/promise');
const { actualizarPrestamoTrasCobro } = require('../utils/registrarPagoNube');
const { bumpCarteraVersion } = require('../utils/carteraVersion');
const { rangoDiaLocal } = require('../utils/fechasSql');

const PRESTAMO = 'b61345df-cd37-43a1-adfe-a561f807dd4c';
const COB = 'COB-mq879qxc'; // Alvaro Flores
const MONTO = 500;
const DIA = '2026-10-19';
const FECHA_PAGO = '2026-10-19 14:04:00';
const PAGO_ID = `3f3460cf-${uuidv4().slice(9)}`;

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
      `SELECT c.id, c.nombre_completo, c.cobrador_id FROM Clientes c WHERE c.id = 'CC-52'`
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
         AND fecha_pago >= ? AND fecha_pago < ? AND monto_pagado = ?`,
      [PRESTAMO, inicio, fin, MONTO]
    );
    if (ya.length) {
      console.log('Ya hay cobro 500 hoy — no duplicar', ya);
      return;
    }

    const [byRef] = await conn.execute(
      `SELECT id, monto_pagado, deleted_at FROM Pagos WHERE id LIKE '3f3460cf%'`
    );
    if (byRef.length) {
      console.log('Ya existe id con ref 3F3460CF', byRef);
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

    try {
      await bumpCarteraVersion(conn, COB);
    } catch (e) {
      console.warn('bump cartera:', e.message);
    }

    const [[pr2]] = await conn.execute(
      `SELECT saldo_pendiente, estado FROM Prestamos WHERE id = ?`,
      [PRESTAMO]
    );
    const [[pg]] = await conn.execute(
      `SELECT id, monto_pagado, fecha_pago, cobrador_id, tipo_cobro FROM Pagos WHERE id = ?`,
      [PAGO_ID]
    );
    console.log('OK', { pago: pg, prestamo: pr2, saldo_esperado: 56700 });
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

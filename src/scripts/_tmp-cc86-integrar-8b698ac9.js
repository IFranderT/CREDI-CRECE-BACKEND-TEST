/**
 * Integra cobro CC-86 C$1,000 del 20-oct 14:38 (comprobante WhatsApp ref 8B698AC9)
 * que se generó en el celular de Alvaro pero no llegó a la nube (antes del OTA).
 * Ajusta saldo del préstamo y el cierre del 20-oct.
 * Tras esto el saldo correcto (con el cobro de hoy E587B050) queda en C$5,600.
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.vercel.tokyo-import') });
const { v4: uuidv4 } = require('uuid');
const mysql = require('mysql2/promise');
const { actualizarPrestamoTrasCobro } = require('../utils/registrarPagoNube');
const { bumpCarteraVersion } = require('../utils/carteraVersion');
const { rangoDiaLocal } = require('../utils/fechasSql');

const CLIENTE = 'CC-86';
const PRESTAMO = '76aae170-68da-43b5-a2ab-7d092cde18f0';
const COB = 'COB-mq879qxc'; // Alvaro Flores
const MONTO = 1000;
const DIA = '2026-10-20';
const FECHA_PAGO = '2026-10-20 14:38:00';
const REF = '8b698ac9';
const PAGO_ID = `${REF}-${uuidv4().slice(9)}`;
const SALDO_ESPERADO_FINAL = 5600; // 9600 - 4000 (incl. cobro hoy)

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
    console.log('prestamo antes', {
      saldo: Number(pr.saldo_pendiente),
      estado: pr.estado,
      total: Number(pr.monto_total_pagar),
    });

    const [byRef] = await conn.execute(
      `SELECT id, monto_pagado, deleted_at, prestamo_id, fecha_pago
       FROM Pagos WHERE UPPER(id) LIKE ?`,
      [`%${REF.toUpperCase()}%`]
    );
    if (byRef.length) {
      console.log('Ya existe id con ref 8B698AC9 — no duplicar', byRef);
      return;
    }

    const [ya] = await conn.execute(
      `SELECT id, monto_pagado, fecha_pago, deleted_at FROM Pagos
       WHERE prestamo_id = ? AND deleted_at IS NULL
         AND fecha_pago >= ? AND fecha_pago < ? AND ABS(monto_pagado - ?) < 0.05`,
      [PRESTAMO, inicio, fin, MONTO]
    );
    if (ya.length) {
      console.log('Ya hay cobro 1000 el 20-oct en CC-86 — no duplicar', ya);
      return;
    }

    const [cierreAntes] = await conn.execute(
      `SELECT id, monto_efectivo, transacciones, fecha_cierre
       FROM Cierre_Caja
       WHERE cobrador_id = ? AND deleted_at IS NULL AND DATE(fecha_cierre) = ?
       ORDER BY updated_at DESC LIMIT 1`,
      [COB, DIA]
    );
    console.log('cierre 20-oct antes', cierreAntes[0] || '(sin cierre)');

    const [[hoyPago]] = await conn.execute(
      `SELECT id, monto_pagado, fecha_pago FROM Pagos
       WHERE id LIKE 'e587b050%' AND deleted_at IS NULL LIMIT 1`
    );
    console.log('cobro hoy E587B050', hoyPago || '(no encontrado)');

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

    if (cierreAntes.length) {
      const c = cierreAntes[0];
      await conn.execute(
        `UPDATE Cierre_Caja
         SET monto_efectivo = ?, transacciones = ?, updated_at = NOW(), is_synced = 1
         WHERE id = ?`,
        [Number(c.monto_efectivo) + MONTO, Number(c.transacciones) + 1, c.id]
      );
      console.log('cierre 20-oct actualizado', c.id, {
        monto_antes: Number(c.monto_efectivo),
        monto_despues: Number(c.monto_efectivo) + MONTO,
        tx_antes: Number(c.transacciones),
        tx_despues: Number(c.transacciones) + 1,
      });
    } else {
      console.log('AVISO: no había cierre el 20-oct; pago insertado sin tocar Cierre_Caja');
    }

    await conn.commit();

    const [[prAfter]] = await conn.execute(
      `SELECT saldo_pendiente, estado, monto_total_pagar FROM Prestamos WHERE id = ?`,
      [PRESTAMO]
    );
    const [[sum]] = await conn.execute(
      `SELECT COALESCE(SUM(monto_pagado), 0) AS total FROM Pagos
       WHERE prestamo_id = ? AND deleted_at IS NULL`,
      [PRESTAMO]
    );
    const [cierreDespues] = await conn.execute(
      `SELECT id, monto_efectivo, transacciones FROM Cierre_Caja
       WHERE cobrador_id = ? AND deleted_at IS NULL AND DATE(fecha_cierre) = ?
       ORDER BY updated_at DESC LIMIT 1`,
      [COB, DIA]
    );

    const saldoDespues = Number(prAfter.saldo_pendiente);
    console.log('OK', {
      pago_id: PAGO_ID,
      saldo_antes: saldoAntes,
      saldo_despues: saldoDespues,
      saldo_esperado: SALDO_ESPERADO_FINAL,
      ok_saldo: Math.abs(saldoDespues - SALDO_ESPERADO_FINAL) < 0.02,
      suma_pagos: Number(sum.total),
      cierre_despues: cierreDespues[0] || null,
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

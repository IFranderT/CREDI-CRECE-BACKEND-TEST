/**
 * Integra cobro CC-28 C$500 del 26-oct 13:39 (comprobante WhatsApp ref EF43C6DF)
 * que Alvaro generó en el celular pero no llegó a la nube.
 * Ajusta saldo del préstamo y el cierre del día si existe.
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.vercel.tokyo-import') });
const { v4: uuidv4 } = require('uuid');
const mysql = require('mysql2/promise');
const { actualizarPrestamoTrasCobro } = require('../utils/registrarPagoNube');
const { bumpCarteraVersion } = require('../utils/carteraVersion');
const { rangoDiaLocal } = require('../utils/fechasSql');

const CLIENTE = 'CC-28';
const COB = 'COB-mq879qxc'; // Alvaro Flores
const MONTO = 500;
const DIA = '2026-10-26';
const FECHA_PAGO = '2026-10-26 13:39:00';
const REF = 'ef43c6df';
const PAGO_ID = `${REF}-${uuidv4().slice(9)}`;
const SALDO_ESPERADO_FINAL = 5700; // 6200 - 500 (comprobante)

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
    if (!cli) throw new Error('Cliente no encontrado');

    const [[pr]] = await conn.execute(
      `SELECT * FROM Prestamos
       WHERE cliente_id = ? AND estado = 'Activo' AND deleted_at IS NULL
       ORDER BY fecha_desembolso DESC LIMIT 1`,
      [CLIENTE]
    );
    if (!pr) throw new Error('Préstamo activo no encontrado');

    console.log('cliente', cli);
    console.log('prestamo antes', {
      id: pr.id,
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
      console.log('Ya existe id con ref EF43C6DF — no duplicar', byRef);
      return;
    }

    const [ya] = await conn.execute(
      `SELECT id, monto_pagado, fecha_pago, deleted_at FROM Pagos
       WHERE prestamo_id = ? AND deleted_at IS NULL
         AND fecha_pago >= ? AND fecha_pago < ? AND ABS(monto_pagado - ?) < 0.05`,
      [pr.id, inicio, fin, MONTO]
    );
    if (ya.length) {
      console.log('Ya hay cobro 500 hoy en CC-28 — no duplicar', ya);
      return;
    }

    const [cierreAntes] = await conn.execute(
      `SELECT id, monto_efectivo, transacciones, fecha_cierre
       FROM Cierre_Caja
       WHERE cobrador_id = ? AND deleted_at IS NULL AND DATE(fecha_cierre) = ?
       ORDER BY updated_at DESC LIMIT 1`,
      [COB, DIA]
    );
    console.log('cierre 26-oct antes', cierreAntes[0] || '(sin cierre aún)');

    const saldoAntes = Number(pr.saldo_pendiente);
    if (MONTO > saldoAntes + 0.01) throw new Error(`monto ${MONTO} > saldo ${saldoAntes}`);

    await conn.beginTransaction();

    await conn.execute(
      `INSERT INTO Pagos (
         id, prestamo_id, cobrador_id, monto_pagado, fecha_pago,
         latitud, longitud, registrado_por_admin, operador_id, tipo_cobro, is_synced
       ) VALUES (?, ?, ?, ?, ?, 0, 0, 0, ?, 'fuera_dia', 1)`,
      [PAGO_ID, pr.id, COB, MONTO, FECHA_PAGO, COB]
    );

    await actualizarPrestamoTrasCobro(conn, pr.id, {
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
      console.log('cierre actualizado', {
        id: c.id,
        monto_antes: Number(c.monto_efectivo),
        monto_despues: Number(c.monto_efectivo) + MONTO,
      });
    } else {
      console.log('Sin cierre del día — solo pago + saldo (caja aún abierta)');
    }

    await conn.commit();

    const [[prAfter]] = await conn.execute(
      `SELECT saldo_pendiente, estado, monto_total_pagar FROM Prestamos WHERE id = ?`,
      [pr.id]
    );
    const [[sum]] = await conn.execute(
      `SELECT COALESCE(SUM(monto_pagado), 0) AS total FROM Pagos
       WHERE prestamo_id = ? AND deleted_at IS NULL`,
      [pr.id]
    );

    const saldoDespues = Number(prAfter.saldo_pendiente);
    console.log('OK', {
      pago_id: PAGO_ID,
      saldo_antes: saldoAntes,
      saldo_despues: saldoDespues,
      saldo_esperado_comprobante: SALDO_ESPERADO_FINAL,
      ok_saldo: Math.abs(saldoDespues - SALDO_ESPERADO_FINAL) < 0.02,
      suma_pagos: Number(sum.total),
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

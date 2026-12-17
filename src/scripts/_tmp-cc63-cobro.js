require('dotenv').config({ path: require('path').join(__dirname, '../../.env.vercel.tokyo-import') });
const { v4: uuidv4 } = require('uuid');
const mysql = require('mysql2/promise');
const { actualizarPrestamoTrasCobro } = require('../utils/registrarPagoNube');
const { bumpCarteraVersion } = require('../utils/carteraVersion');
const { rangoDiaLocal } = require('../utils/fechasSql');

const CODIGO = 'CC-63';
const COB = 'COB-mq879qxc';
const MONTO = 1000;
const DIA = '2026-10-17';
const FECHA_PAGO = '2026-10-17 12:21:00';
const REF = 'c750ef6c';
const PAGO_ID = `${REF}-${uuidv4().slice(9)}`;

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
    const [[cli]] = await conn.execute(
      `SELECT c.id, c.nombre_completo, c.cobrador_id, u.nombre_completo AS cobrador
       FROM Clientes c LEFT JOIN Usuarios u ON u.id = c.cobrador_id
       WHERE c.id = ?`,
      [CODIGO]
    );
    console.log('cliente', cli);

    const [[pr]] = await conn.execute(
      `SELECT * FROM Prestamos
       WHERE cliente_id = ? AND estado = 'Activo' AND deleted_at IS NULL
       ORDER BY fecha_desembolso DESC LIMIT 1`,
      [CODIGO]
    );
    console.log('prestamo', {
      id: pr?.id,
      saldo: pr?.saldo_pendiente,
      total: pr?.monto_total_pagar,
      cuota: pr?.cuota_semanal_base,
    });

    const [byRef] = await conn.execute(
      `SELECT id, monto_pagado, fecha_pago, deleted_at, cobrador_id
       FROM Pagos WHERE LOWER(id) LIKE ?`,
      [`${REF}%`]
    );
    console.log('por ref', byRef);

    const { inicio, fin } = rangoDiaLocal(DIA);
    const [hoy] = await conn.execute(
      `SELECT pg.id, pg.monto_pagado, pg.fecha_pago, pg.deleted_at, pg.cobrador_id, u.nombre_completo AS quien
       FROM Pagos pg
       JOIN Prestamos p ON p.id = pg.prestamo_id
       LEFT JOIN Usuarios u ON u.id = pg.cobrador_id
       WHERE p.cliente_id = ? AND pg.fecha_pago >= ? AND pg.fecha_pago < ?`,
      [CODIGO, inicio, fin]
    );
    console.log('pagos hoy', hoy);

    if (!pr) throw new Error('Sin crédito activo');
    if (byRef.some((r) => !r.deleted_at)) {
      console.log('YA_EN_NUBE ref');
      return;
    }
    if (hoy.some((r) => !r.deleted_at && Math.abs(Number(r.monto_pagado) - MONTO) < 0.01)) {
      console.log('YA_EN_NUBE monto hoy', hoy);
      return;
    }

    const saldoAntes = Number(pr.saldo_pendiente);
    // Comprobante: restante 15100 → antes debía ser 16100
    console.log('esperado_antes_segun_recibo', 15100 + MONTO, 'actual', saldoAntes);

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
      console.warn('bump', e.message);
    }

    const [[pr2]] = await conn.execute(
      `SELECT saldo_pendiente FROM Prestamos WHERE id = ?`,
      [pr.id]
    );
    console.log('OK_REGISTRADO', {
      ref: PAGO_ID.slice(0, 8).toUpperCase(),
      id: PAGO_ID,
      saldo_antes: saldoAntes,
      saldo_despues: Number(pr2.saldo_pendiente),
    });
  } catch (e) {
    try {
      await conn.rollback();
    } catch (_) {}
    throw e;
  } finally {
    conn.release();
    await pool.end();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

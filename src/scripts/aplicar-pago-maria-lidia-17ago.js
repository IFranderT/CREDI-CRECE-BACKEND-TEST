require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { v4: uuidv4 } = require('uuid');
const { getConnection, pool, query } = require('../config/db');
const { actualizarPrestamoTrasCobro } = require('../utils/registrarPagoNube');
const { bumpCarteraVersion } = require('../utils/carteraVersion');
const { rangoDiaLocal } = require('../utils/fechasSql');

const CODIGO = 'CC-33';
const DIA = '2026-08-17';
const FECHA_PAGO = '2026-08-17 12:00:00';
const MONTO = 300;
const COB1 = 'COB-mq879bqw';

const money = (n) => Number(Number(n || 0).toFixed(2));

(async () => {
  const { inicio, fin } = rangoDiaLocal(DIA);

  const [activo] = await query(
    `SELECT p.*, c.cobrador_id, c.nombre_completo
     FROM Prestamos p
     JOIN Clientes c ON c.id = p.cliente_id
     WHERE p.cliente_id = ? AND p.estado = 'Activo' AND p.deleted_at IS NULL
     ORDER BY p.fecha_desembolso DESC LIMIT 1`,
    [CODIGO]
  );
  if (!activo) throw new Error('Sin crédito activo');

  const ya = await query(
    `SELECT id, monto_pagado, fecha_pago FROM Pagos
     WHERE prestamo_id = ? AND deleted_at IS NULL
       AND fecha_pago >= ? AND fecha_pago < ?`,
    [activo.id, inicio, fin]
  );
  if (ya.length) {
    console.log('Ya hay pago(s) el 17-ago', ya);
    await pool.end();
    return;
  }

  const saldoAntes = money(activo.saldo_pendiente);
  if (MONTO > saldoAntes + 0.01) throw new Error(`pago ${MONTO} > saldo ${saldoAntes}`);

  const cierre = await query(
    `SELECT id, monto_efectivo, transacciones FROM Cierre_Caja
     WHERE cobrador_id = ? AND deleted_at IS NULL AND DATE(fecha_cierre) = ? LIMIT 1`,
    [COB1, DIA]
  );

  const conn = await getConnection();
  const pagoId = uuidv4();
  try {
    await conn.beginTransaction();
    try {
      await conn.execute(
        `INSERT INTO Pagos (
           id, prestamo_id, cobrador_id, monto_pagado, fecha_pago,
           latitud, longitud, registrado_por_admin, operador_id, tipo_cobro, is_synced
         ) VALUES (?, ?, ?, ?, ?, 0, 0, 1, ?, 'abono', 1)`,
        [pagoId, activo.id, COB1, MONTO, FECHA_PAGO, COB1]
      );
    } catch (e) {
      if (!/tipo_cobro/i.test(String(e.message || ''))) throw e;
      await conn.execute(
        `INSERT INTO Pagos (
           id, prestamo_id, cobrador_id, monto_pagado, fecha_pago,
           latitud, longitud, registrado_por_admin, operador_id, is_synced
         ) VALUES (?, ?, ?, ?, ?, 0, 0, 1, ?, 1)`,
        [pagoId, activo.id, COB1, MONTO, FECHA_PAGO, COB1]
      );
    }

    await actualizarPrestamoTrasCobro(conn, activo.id, {
      esLiquidacion: false,
      prestamo: activo,
      montoEfectivo: MONTO,
    });

    // Si ya había cierre el 17, sumar este cobro al cierre
    if (cierre.length) {
      await conn.execute(
        `UPDATE Cierre_Caja
         SET monto_efectivo = monto_efectivo + ?,
             transacciones = transacciones + 1,
             observaciones = CONCAT(IFNULL(observaciones,''), ' | +CC-33 pago omitido 300'),
             is_synced = 1, updated_at = NOW()
         WHERE id = ?`,
        [MONTO, cierre[0].id]
      );
    }

    await conn.commit();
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

  try {
    await bumpCarteraVersion(null, [COB1]);
  } catch (e) {
    console.warn('bump', e.message);
  }

  const despues = await query(
    `SELECT p.saldo_pendiente, p.estado,
            (SELECT GROUP_CONCAT(CONCAT(DATE(pg.fecha_pago),'=',pg.monto_pagado) ORDER BY pg.fecha_pago SEPARATOR ' | ')
             FROM Pagos pg WHERE pg.prestamo_id = p.id AND pg.deleted_at IS NULL) AS pagos
     FROM Prestamos p WHERE p.id = ?`,
    [activo.id]
  );

  console.log(
    JSON.stringify(
      {
        ok: true,
        cliente: activo.nombre_completo,
        codigo: CODIGO,
        pago_id: pagoId,
        fecha: FECHA_PAGO,
        monto: MONTO,
        saldo_antes: saldoAntes,
        saldo_despues: money(despues[0].saldo_pendiente),
        cierre_17_actualizado: !!cierre.length,
        pagos: despues[0].pagos,
      },
      null,
      2
    )
  );
  await pool.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

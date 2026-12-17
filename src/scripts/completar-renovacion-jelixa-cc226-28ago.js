/**
 * CC-226 Jelixa Castro — el 28-8-26 se aplicó como liquidación; era renovación.
 * Cobro C$ 1,400 ya registrado; falta crédito nuevo C$ 5,000 · 12 sem · 30% · sábados.
 *
 *   CONFIRM_CC226_RENOV=yes node src/scripts/completar-renovacion-jelixa-cc226-28ago.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { v4: uuidv4 } = require('uuid');
const { getConnection, pool, query } = require('../config/db');
const { calcularCuotaYDistribucion } = require('../utils/finanzasNube');
const { bumpCarteraVersion } = require('../utils/carteraVersion');
const { sincronizarRutaClienteAsignado } = require('../utils/rutas');

const CLIENTE = 'CC-226';
const VIEJO = '4931cff2-6987-4636-8d28-7f9835a31b62';
const PAGO_SALDO = '456af248-d71b-46e8-addf-6e3839ab8a9e';
const MONTO = 5000;
const PLAZO_BASE = 12;
const SALDO_ANT = 1400;
const TASA_MENSUAL = 0.1;
const DIAS = ['SABADO'];
const COB_OPERO = 'COB-mq879qxc'; // Álvaro cobró en campo
const FECHA = '2026-08-28';
const FECHA_RENOV = '2026-08-28 17:00:00';

(async () => {
  const cliente = await query(
    `SELECT id, nombre_completo, cobrador_id FROM Clientes WHERE id = ? AND deleted_at IS NULL`,
    [CLIENTE]
  );
  if (!cliente.length) throw new Error('Cliente no encontrado');

  const viejo = await query(`SELECT * FROM Prestamos WHERE id = ?`, [VIEJO]);
  if (!viejo.length) throw new Error('Préstamo anterior no encontrado');
  if (String(viejo[0].estado) !== 'Pagado' || Number(viejo[0].saldo_pendiente) > 0.01) {
    throw new Error(
      `Préstamo anterior no liquidado: estado=${viejo[0].estado} saldo=${viejo[0].saldo_pendiente}`
    );
  }

  const pago = await query(`SELECT * FROM Pagos WHERE id = ? AND deleted_at IS NULL`, [PAGO_SALDO]);
  if (!pago.length || Math.abs(Number(pago[0].monto_pagado) - SALDO_ANT) > 0.5) {
    throw new Error('No está el cobro de saldo C$ 1,400 del 28-ago');
  }

  const activos = await query(
    `SELECT id FROM Prestamos WHERE cliente_id = ? AND deleted_at IS NULL AND estado = 'Activo'`,
    [CLIENTE]
  );
  if (activos.length) {
    console.log(JSON.stringify({ ok: true, ya_tiene_activo: activos }, null, 2));
    await pool.end();
    return;
  }

  const yaLog = await query(
    `SELECT id, prestamo_nuevo_id FROM Renovaciones_Log WHERE prestamo_anterior_id = ? LIMIT 1`,
    [VIEJO]
  );
  if (yaLog.length) {
    console.log(JSON.stringify({ ok: true, ya_renovacion_log: yaLog }, null, 2));
    await pool.end();
    return;
  }

  const calc = calcularCuotaYDistribucion(MONTO, PLAZO_BASE, DIAS, TASA_MENSUAL);
  if (Math.abs(calc.tasaInteresAplicada - 0.3) > 0.0001) {
    throw new Error(`tasa inesperada ${calc.tasaInteresAplicada}`);
  }
  if (Math.abs(calc.montoTotalPagar - 6500) > 0.5) {
    throw new Error(`total inesperado ${calc.montoTotalPagar}`);
  }

  if (process.env.CONFIRM_CC226_RENOV !== 'yes') {
    console.log(
      JSON.stringify(
        {
          dry_run: true,
          cliente: cliente[0],
          viejo: { id: VIEJO, estado: viejo[0].estado },
          pago: { id: PAGO_SALDO, monto: pago[0].monto_pagado },
          nuevo: {
            monto: MONTO,
            plazo: PLAZO_BASE,
            tasa: '30%',
            total: calc.montoTotalPagar,
            cuota: calc.cuotaSemanalBase,
            saldo: calc.montoTotalPagar,
            efectivo_entregar: MONTO - SALDO_ANT,
            dias: DIAS,
          },
        },
        null,
        2
      )
    );
    await pool.end();
    return;
  }

  const nuevoId = uuidv4();
  const logId = uuidv4();
  const efectivo = Number((MONTO - SALDO_ANT).toFixed(2));
  const cobradorCliente = cliente[0].cobrador_id;
  const conn = await getConnection();

  try {
    await conn.beginTransaction();

    await conn.execute(
      `UPDATE Pagos SET tipo_cobro = 'renovacion', updated_at = NOW() WHERE id = ?`,
      [PAGO_SALDO]
    );

    await conn.execute(
      `INSERT INTO Prestamos (
        id, cliente_id, monto_desembolsado, plazo_semanas, tasa_interes_aplicada,
        cuota_semanal_base, monto_total_pagar, saldo_pendiente, frecuencia_semana, dias_de_cobro,
        periodicidad, renovacion_previa_id, estado, fecha_desembolso,
        cobrador_registro_id, cobrador_entrega_id, is_synced
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'SEMANAL', ?, 'Activo', ?, ?, ?, 1)`,
      [
        nuevoId,
        CLIENTE,
        MONTO,
        PLAZO_BASE,
        calc.tasaInteresAplicada,
        calc.cuotaSemanalBase,
        calc.montoTotalPagar,
        calc.montoTotalPagar,
        1,
        JSON.stringify(DIAS),
        VIEJO,
        FECHA,
        COB_OPERO,
        COB_OPERO,
      ]
    );

    await conn.execute(
      `INSERT INTO Renovaciones_Log (
        id, prestamo_anterior_id, prestamo_nuevo_id, saldo_pendiente_anterior, nuevo_desembolso,
        base_nominal, tasa_aplicada, monto_total_a_pagar, cuota_semanal, fecha_renovacion,
        cobrador_opero_id, cobrador_entrega_id, plazo_semanas, efectivo_entregar, is_synced
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
      [
        logId,
        VIEJO,
        nuevoId,
        SALDO_ANT,
        MONTO,
        MONTO,
        calc.tasaInteresAplicada,
        calc.montoTotalPagar,
        calc.cuotaSemanalBase,
        FECHA_RENOV,
        COB_OPERO,
        COB_OPERO,
        PLAZO_BASE,
        efectivo,
      ]
    );

    await conn.commit();
  } catch (e) {
    try {
      await conn.rollback();
    } catch (_) {}
    throw e;
  } finally {
    conn.release();
  }

  const cob2Nombre = (await query(`SELECT nombre_completo FROM Usuarios WHERE id = ?`, [COB_OPERO]))[0]
    ?.nombre_completo;
  await query(`UPDATE Clientes SET cobrador_id = ?, updated_at = NOW(), is_synced = 1 WHERE id = ?`, [
    COB_OPERO,
    CLIENTE,
  ]);
  await sincronizarRutaClienteAsignado(CLIENTE, COB_OPERO, cob2Nombre);
  await bumpCarteraVersion(null, [COB_OPERO, cobradorCliente].filter(Boolean));

  const after = await query(
    `SELECT id, estado, monto_desembolsado, plazo_semanas, tasa_interes_aplicada,
            cuota_semanal_base, monto_total_pagar, saldo_pendiente, dias_de_cobro,
            renovacion_previa_id, fecha_desembolso
     FROM Prestamos WHERE id = ?`,
    [nuevoId]
  );

  console.log(
    JSON.stringify(
      {
        ok: true,
        cliente: cliente[0].nombre_completo,
        liquidacion: { pago_id: PAGO_SALDO, monto: SALDO_ANT, tipo: 'renovacion' },
        nuevo: after[0],
        efectivo_entregar: efectivo,
        renovacion_log_id: logId,
      },
      null,
      2
    )
  );
  await pool.end();
})().catch(async (e) => {
  console.error(e);
  try {
    await pool.end();
  } catch (_) {}
  process.exit(1);
});

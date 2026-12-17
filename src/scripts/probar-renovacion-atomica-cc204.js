/**
 * Migra tipo_cobro + prueba renovación atómica CC-204.
 *   node src/scripts/probar-renovacion-atomica-cc204.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { v4: uuidv4 } = require('uuid');
const { getConnection, pool, query } = require('../config/db');
const { calcularCuotaYDistribucion } = require('../utils/finanzasNube');
const { ejecutarRenovacionAtomica } = require('../utils/renovacionNube');
const { bumpCarteraVersion } = require('../utils/carteraVersion');

const CLIENTE = 'CC-204';
const VIEJO = 'a2c4134c-ae4b-4286-9a3c-91681c2adbae';
const MONTO = 10000;
const PLAZO = 10;
const TASA_MENSUAL = 0.1; // 25% global en 10 sem
const DIAS = ['JUEVES'];
const COB = 'COB-mq879bqw';
const FECHA = '2026-08-20';

(async () => {
  // 1) Migrar columna
  try {
    await query(
      "ALTER TABLE Pagos ADD COLUMN tipo_cobro VARCHAR(30) DEFAULT NULL COMMENT 'cobro|liquidacion|renovacion|fuera_dia|espontaneo'"
    );
    console.log('Columna tipo_cobro creada');
  } catch (e) {
    console.log('tipo_cobro:', /Duplicate|exists/i.test(e.message) ? 'ya existía' : e.message);
  }

  const antes = await query(
    `SELECT id, estado, saldo_pendiente, monto_desembolsado, plazo_semanas, tasa_interes_aplicada, dias_de_cobro
     FROM Prestamos WHERE id = ?`,
    [VIEJO]
  );
  if (!antes.length) throw new Error('Préstamo CC-204 no encontrado');
  if (String(antes[0].estado) !== 'Activo') {
    throw new Error(`Préstamo no activo: ${antes[0].estado}`);
  }
  const saldoAnt = Number(antes[0].saldo_pendiente);
  console.log('Antes', antes[0]);

  const calc = calcularCuotaYDistribucion(MONTO, PLAZO, DIAS, TASA_MENSUAL);
  if (Math.abs(calc.tasaInteresAplicada - 0.25) > 0.0001) {
    throw new Error(`tasa ${calc.tasaInteresAplicada} != 0.25`);
  }

  const nuevoId = uuidv4();
  const logId = uuidv4();
  const pagoId = uuidv4();
  const conn = await getConnection();
  try {
    await conn.beginTransaction();
    const out = await ejecutarRenovacionAtomica(conn, {
      prestamo_anterior_id: VIEJO,
      pago_id: pagoId,
      operador: { id: COB, nombre: 'Vielka' },
      nuevo_prestamo: {
        id: nuevoId,
        cliente_id: CLIENTE,
        monto_desembolsado: MONTO,
        plazo_semanas: PLAZO,
        plazo_base_semanas: PLAZO,
        semanas_prorroga: 0,
        tasa_interes_aplicada: calc.tasaInteresAplicada,
        cuota_semanal_base: calc.cuotaSemanalBase,
        monto_total_pagar: calc.montoTotalPagar,
        saldo_pendiente: calc.montoTotalPagar,
        dias_de_cobro: DIAS,
        fecha_desembolso: FECHA,
        cobrador_registro_id: COB,
        cobrador_entrega_id: COB,
      },
      log: {
        id: logId,
        saldo_pendiente_anterior: saldoAnt,
        nuevo_desembolso: MONTO,
        base_nominal: MONTO,
        tasa_aplicada: calc.tasaInteresAplicada,
        monto_total_a_pagar: calc.montoTotalPagar,
        cuota_semanal: calc.cuotaSemanalBase,
        plazo_semanas: PLAZO,
        efectivo_entregar: Number((MONTO - saldoAnt).toFixed(2)),
        semanas_prorroga: 0,
      },
    });
    await conn.commit();
    await bumpCarteraVersion(null, COB);

    const pago = await query(`SELECT id, monto_pagado, tipo_cobro, prestamo_id FROM Pagos WHERE id = ?`, [
      pagoId,
    ]);
    const viejo = await query(
      `SELECT id, estado, saldo_pendiente FROM Prestamos WHERE id = ?`,
      [VIEJO]
    );
    const nuevo = await query(
      `SELECT id, estado, monto_desembolsado, saldo_pendiente, tasa_interes_aplicada,
              plazo_semanas, dias_de_cobro, renovacion_previa_id, cuota_semanal_base, monto_total_pagar
       FROM Prestamos WHERE id = ?`,
      [nuevoId]
    );
    const log = await query(`SELECT * FROM Renovaciones_Log WHERE id = ?`, [logId]);

    console.log(
      JSON.stringify(
        {
          ok: true,
          out,
          verificacion: {
            pago_tipo_cobro: pago[0]?.tipo_cobro,
            pago_monto: pago[0]?.monto_pagado,
            viejo: viejo[0],
            nuevo: nuevo[0],
            log_ok: !!log.length,
            efectivo: Number((MONTO - saldoAnt).toFixed(2)),
          },
        },
        null,
        2
      )
    );
  } catch (e) {
    try {
      await conn.rollback();
    } catch {
      /* */
    }
    throw e;
  } finally {
    conn.release();
    await pool.end();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

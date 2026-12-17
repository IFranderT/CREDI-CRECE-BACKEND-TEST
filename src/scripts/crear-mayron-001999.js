/**
 * Crea el crédito 001999 de Mayron (CC-239) que la app dio por renovado
 * pero nunca llegó a la nube. El viejo ya está Pagado (cobro C$ 2,000).
 *
 *   node src/scripts/crear-mayron-001999.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { v4: uuidv4 } = require('uuid');
const { getConnection, pool, query } = require('../config/db');
const { calcularCuotaYDistribucion } = require('../utils/finanzasNube');
const { bumpCarteraVersion } = require('../utils/carteraVersion');

const CLIENTE = 'CC-239';
const VIEJO = '3f2d7d03-7e29-4ba8-8305-5a38d960aaaf';
const RECIBO = '001999';
const MONTO = 10000;
const PCT = 40;
const PLAZO = 16;
const SALDO_ANT = 2000;
const COB2 = 'COB-mq879qxc';
const FECHA = '2026-08-17';
const FECHA_RENOV = '2026-08-17 15:00:00';

(async () => {
  const ya = await query(
    `SELECT id FROM Prestamos WHERE numero_recibo_fisico = ? AND deleted_at IS NULL LIMIT 1`,
    [RECIBO]
  );
  if (ya.length) {
    console.log('Ya existe', ya[0].id);
    await pool.end();
    return;
  }

  const calc = calcularCuotaYDistribucion(MONTO, PLAZO, [15, 30], 0.1);
  const totalEsp = Number((MONTO * (1 + PCT / 100)).toFixed(2));
  if (Math.abs(calc.montoTotalPagar - totalEsp) > 1) {
    throw new Error(`total calc ${calc.montoTotalPagar} != ${totalEsp}`);
  }

  const conn = await getConnection();
  const nuevoId = uuidv4();
  const logId = uuidv4();
  try {
    await conn.beginTransaction();
    await conn.execute(
      `INSERT INTO Prestamos (
        id, cliente_id, monto_desembolsado, plazo_semanas, tasa_interes_aplicada,
        cuota_semanal_base, monto_total_pagar, saldo_pendiente, dias_de_cobro, periodicidad,
        renovacion_previa_id, estado, fecha_desembolso, numero_recibo_fisico,
        cobrador_registro_id, cobrador_entrega_id, is_synced
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'SEMANAL', ?, 'Activo', ?, ?, ?, ?, 1)`,
      [
        nuevoId,
        CLIENTE,
        MONTO,
        PLAZO,
        calc.tasaInteresAplicada,
        calc.cuotaSemanalBase,
        calc.montoTotalPagar,
        calc.montoTotalPagar,
        JSON.stringify([15, 30]),
        VIEJO,
        FECHA,
        RECIBO,
        COB2,
        COB2,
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
        COB2,
        COB2,
        PLAZO,
        MONTO - SALDO_ANT,
      ]
    );
    await conn.commit();
    console.log('CREADO', {
      nuevoId,
      total: calc.montoTotalPagar,
      cuota: calc.cuotaSemanalBase,
      tasa: calc.tasaInteresAplicada,
      efectivo: MONTO - SALDO_ANT,
    });
    await bumpCarteraVersion(null, COB2);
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

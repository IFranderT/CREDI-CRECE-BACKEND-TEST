/**
 * Préstamo CC-288 · Katherine Concepción Blandon Meza · recibo 002027
 * 28-ago-2026 · C$ 4,000 · 30% · 12 sem · días 15 y 30 · Vielka
 *
 *   node src/scripts/crear-prestamo-katherine-blandon-cc288-002027-28ago.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { v4: uuidv4 } = require('uuid');
const { getConnection, pool, query } = require('../config/db');
const { calcularCuotaYDistribucion } = require('../utils/finanzasNube');
const { bumpCarteraVersion } = require('../utils/carteraVersion');

const CODIGO = 'CC-288';
const RECIBO = '002027';
const FECHA = '2026-08-28 12:00:00';
const MONTO = 4000;
const TASA_MENSUAL = 0.1;
const PLAZO = 12;
const PCT_GLOBAL = 0.3;
const DIAS = [15, 30];
const COB = 'COB-mq879bqw'; // Vielka
const ADMIN = 'USER-ADMIN-1';
const SALDO_ESPERADO = 5200;

const money = (n) => Number(Number(n || 0).toFixed(2));

(async () => {
  const yaRecibo = await query(
    `SELECT id, cliente_id, estado FROM Prestamos
     WHERE numero_recibo_fisico IN (?, ?) AND deleted_at IS NULL LIMIT 1`,
    [RECIBO, '102027']
  );
  if (yaRecibo.length) {
    console.log(JSON.stringify({ ok: false, motivo: 'recibo_existe', data: yaRecibo[0] }, null, 2));
    await pool.end();
    return;
  }

  const cliente = await query(
    `SELECT c.id, c.nombre_completo, c.cedula, c.cobrador_id, u.nombre_completo cobrador
     FROM Clientes c
     LEFT JOIN Usuarios u ON u.id = c.cobrador_id
     WHERE c.id = ? AND c.deleted_at IS NULL LIMIT 1`,
    [CODIGO]
  );
  if (!cliente.length) throw new Error(`Cliente ${CODIGO} no encontrado`);

  const activo = await query(
    `SELECT id, estado, saldo_pendiente FROM Prestamos
     WHERE cliente_id = ? AND deleted_at IS NULL AND estado = 'Activo' LIMIT 1`,
    [CODIGO]
  );
  if (activo.length) {
    console.log(JSON.stringify({ ok: false, motivo: 'ya_tiene_activo', data: activo[0] }, null, 2));
    await pool.end();
    return;
  }

  const calc = calcularCuotaYDistribucion(MONTO, PLAZO, DIAS, TASA_MENSUAL, {
    tipo_frecuencia: 'DIAS_MES',
  });
  const totalEsp = money(MONTO * (1 + PCT_GLOBAL));
  if (Math.abs(calc.montoTotalPagar - totalEsp) > 0.5) {
    throw new Error(`total calc ${calc.montoTotalPagar} != ${totalEsp}`);
  }

  const cobradorId = cliente[0].cobrador_id || COB;
  const prestamoId = uuidv4();
  const conn = await getConnection();
  try {
    await conn.beginTransaction();
    await conn.execute(
      `INSERT INTO Prestamos (
        id, cliente_id, monto_desembolsado, plazo_semanas, tasa_interes_aplicada,
        cuota_semanal_base, monto_total_pagar, saldo_pendiente, frecuencia_semana,
        dias_de_cobro, periodicidad, estado, fecha_desembolso, numero_recibo_fisico,
        cobrador_registro_id, cobrador_entrega_id, is_synced
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'DIAS_MES', 'Activo', ?, ?, ?, ?, 1)`,
      [
        prestamoId,
        CODIGO,
        MONTO,
        PLAZO,
        calc.tasaInteresAplicada,
        calc.cuotaSemanalBase,
        calc.montoTotalPagar,
        calc.montoTotalPagar,
        calc.frecuenciaSemanal,
        JSON.stringify(DIAS),
        FECHA,
        RECIBO,
        ADMIN,
        cobradorId,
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

  await bumpCarteraVersion(null, [cobradorId]);

  const ver = await query(
    `SELECT c.id, c.nombre_completo, c.cedula, u.nombre_completo AS cobrador,
            p.id AS prestamo_id, p.numero_recibo_fisico, p.monto_desembolsado, p.plazo_semanas,
            p.tasa_interes_aplicada, p.cuota_semanal_base, p.monto_total_pagar,
            p.saldo_pendiente, p.dias_de_cobro, p.periodicidad, p.fecha_desembolso
     FROM Clientes c
     JOIN Prestamos p ON p.cliente_id = c.id AND p.estado = 'Activo' AND p.deleted_at IS NULL
     LEFT JOIN Usuarios u ON u.id = c.cobrador_id
     WHERE c.id = ?`,
    [CODIGO]
  );

  const row = ver[0];
  if (!row || Math.abs(money(row.saldo_pendiente) - SALDO_ESPERADO) > 1) {
    throw new Error(`saldo final ${row?.saldo_pendiente} != ${SALDO_ESPERADO}`);
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        codigo: row.id,
        cliente: row.nombre_completo,
        cedula: row.cedula,
        cobrador: row.cobrador,
        recibo: row.numero_recibo_fisico,
        fecha_desembolso: row.fecha_desembolso,
        monto: money(row.monto_desembolsado),
        tasa_pct: money(Number(row.tasa_interes_aplicada) * 100),
        plazo: Number(row.plazo_semanas),
        total: money(row.monto_total_pagar),
        cuota_semanal: money(row.cuota_semanal_base),
        cuota_visita: calc.cuotaPorDiaDeCobro,
        saldo: money(row.saldo_pendiente),
        dias: row.dias_de_cobro,
        periodicidad: row.periodicidad,
        prestamo_id: row.prestamo_id,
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

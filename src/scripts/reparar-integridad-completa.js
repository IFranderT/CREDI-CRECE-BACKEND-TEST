/**
 * Repara integridad completa demo: borra pagos duplicados, regenera calendario,
 * un solo pago histórico coherente con cuotas y saldo.
 * Uso: node src/scripts/reparar-integridad-completa.js
 *      node src/scripts/reparar-integridad-completa.js --dry-run
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { v4: uuidv4 } = require('uuid');
const { query, getConnection, pool } = require('../config/db');
const { calcularCuotaYDistribucion, generarAgendaDeCobro } = require('../utils/finanzasNube');
const { aplicarMontoACuotas } = require('../utils/registrarPagoNube');
const { runAuditoriaIntegridad } = require('../utils/auditoriaIntegridad');
const { hoyISO } = require('../utils/zonaHoraria');

const dryRun = process.argv.includes('--dry-run');
const TOLERANCIA = 1.5;

function parseDias(raw) {
  if (!raw) return ['LUNES', 'MIERCOLES', 'VIERNES'];
  try {
    const arr = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return Array.isArray(arr) && arr.length ? arr.map((d) => String(d).toUpperCase()) : ['LUNES', 'MIERCOLES', 'VIERNES'];
  } catch {
    return ['LUNES', 'MIERCOLES', 'VIERNES'];
  }
}

function pctPagadoIndice(i) {
  return 0.28 + (i % 31) * 0.018;
}

async function rebuildPrestamoIntegridad(conn, prestamo, idx) {
  const dias = parseDias(prestamo.dias_de_cobro);
  const monto = Number(prestamo.monto_desembolsado) || 5000;
  const plazo = Math.max(8, Number(prestamo.plazo_semanas) || 16);
  const tasaMensual = Number(prestamo.tasa_interes_aplicada) > 1
    ? Number(prestamo.tasa_interes_aplicada) / 100
    : Number(prestamo.tasa_interes_aplicada) || 0.10;

  const rawFecha = prestamo.fecha_desembolso;
  const fechaInicio = rawFecha instanceof Date
    ? rawFecha.toISOString().slice(0, 10)
    : String(rawFecha || hoyISO()).match(/^(\d{4}-\d{2}-\d{2})/)?.[1] || hoyISO();

  const fin = calcularCuotaYDistribucion(monto, plazo, dias, tasaMensual);
  const agenda = generarAgendaDeCobro(fechaInicio, plazo, dias, fin.cuotaPorDiaDeCobro);
  if (!agenda.length) return null;

  const sumAgenda = Number(agenda.reduce((s, c) => s + Number(c.monto_programado || 0), 0).toFixed(2));
  const diffAgenda = Number((fin.montoTotalPagar - sumAgenda).toFixed(2));
  if (Math.abs(diffAgenda) > 0.001) {
    const ult = agenda[agenda.length - 1];
    ult.monto_programado = Number((Number(ult.monto_programado) + diffAgenda).toFixed(2));
  }

  const pct = pctPagadoIndice(idx);
  const cuotasCompletas = Math.min(
    agenda.length - 1,
    Math.floor((fin.montoTotalPagar * pct) / fin.cuotaPorDiaDeCobro)
  );
  const pagadoHist = Number((cuotasCompletas * fin.cuotaPorDiaDeCobro).toFixed(2));
  const saldoEsperado = Number((fin.montoTotalPagar - pagadoHist).toFixed(2));

  if (dryRun) {
    return { saldo: saldoEsperado, pagadoHist, cuotaDia: fin.cuotaPorDiaDeCobro };
  }

  await conn.execute('DELETE FROM Cuotas_Calendario WHERE prestamo_id = ?', [prestamo.id]);
  await conn.execute(
    `UPDATE Pagos SET deleted_at = NOW(), is_synced = 1
     WHERE prestamo_id = ? AND deleted_at IS NULL`,
    [prestamo.id]
  );

  for (const c of agenda) {
    await conn.execute(
      `INSERT INTO Cuotas_Calendario (id, prestamo_id, fecha_programada, monto_programado, monto_pagado, estado, is_synced)
       VALUES (?, ?, ?, ?, 0, 'Programada', 1)`,
      [uuidv4(), prestamo.id, c.fecha_programada, c.monto_programado]
    );
  }

  if (pagadoHist > 0.01) {
    await aplicarMontoACuotas(conn, prestamo.id, pagadoHist, fechaInicio);
  }

  const [[cal]] = await conn.execute(
    `SELECT COALESCE(SUM(monto_pagado), 0) AS pagado_cuotas,
            COALESCE(SUM(GREATEST(0, monto_programado - monto_pagado)), 0) AS saldo_cal
     FROM Cuotas_Calendario WHERE prestamo_id = ? AND deleted_at IS NULL`,
    [prestamo.id]
  );

  const sumCuotas = Number(Number(cal.pagado_cuotas || 0).toFixed(2));
  const saldoCal = Number(Number(cal.saldo_cal || 0).toFixed(2));

  if (sumCuotas > 0.01) {
    const cobradorId = prestamo.cobrador_id || prestamo.cliente_cobrador_id;
    await conn.execute(
      `INSERT INTO Pagos (id, prestamo_id, cobrador_id, monto_pagado, fecha_pago, latitud, longitud, is_synced, registrado_por_admin)
       VALUES (?, ?, ?, ?, ?, 0, 0, 1, 1)`,
      [uuidv4(), prestamo.id, cobradorId, sumCuotas, `${fechaInicio}T12:00:00.000Z`]
    );
  }

  const totalPagos = sumCuotas;
  const saldoPorPagos = Number((fin.montoTotalPagar - totalPagos).toFixed(2));

  if (Math.abs(saldoPorPagos - saldoCal) > 0.02) {
    throw new Error(`${prestamo.id}: saldo pagos ${saldoPorPagos} != cal ${saldoCal}`);
  }
  const saldoFinal = saldoPorPagos;

  await conn.execute(
    `UPDATE Prestamos SET
       plazo_semanas = ?, tasa_interes_aplicada = ?, cuota_semanal_base = ?,
       monto_total_pagar = ?, saldo_pendiente = ?, frecuencia_semana = ?,
       dias_de_cobro = ?, estado = 'Activo', updated_at = NOW(), is_synced = 1
     WHERE id = ?`,
    [
      plazo,
      fin.tasaInteresAplicada,
      fin.cuotaSemanalBase,
      fin.montoTotalPagar,
      saldoFinal,
      fin.frecuenciaSemanal,
      JSON.stringify(dias),
      prestamo.id,
    ]
  );

  return { saldo: saldoFinal, pagadoHist: totalPagos, cuotaDia: fin.cuotaPorDiaDeCobro };
}

async function bumpCarteraVersion(conn) {
  const version = new Date().toISOString();
  const [exVer] = await conn.execute(
    `SELECT id FROM Parametros_Globales WHERE clave = 'CARTERA_DEMO_VERSION' LIMIT 1`
  );
  if (exVer.length) {
    await conn.execute(
      `UPDATE Parametros_Globales SET valor = ?, updated_at = NOW() WHERE clave = 'CARTERA_DEMO_VERSION'`,
      [version]
    );
  } else {
    await conn.execute(
      `INSERT INTO Parametros_Globales (id, clave, valor, descripcion, is_synced)
       VALUES (?, 'CARTERA_DEMO_VERSION', ?, 'Versión cartera demo para sync app', 1)`,
      [uuidv4(), version]
    );
  }
  return version;
}

async function main() {
  const prestamos = await query(
    `SELECT p.*, c.cobrador_id AS cliente_cobrador_id
     FROM Prestamos p
     JOIN Clientes c ON c.id = p.cliente_id
     WHERE p.estado = 'Activo' AND p.deleted_at IS NULL
     ORDER BY c.id`
  );

  console.log(`${dryRun ? 'DRY-RUN' : 'APLICAR'} — ${prestamos.length} préstamos activos\n`);

  const antes = await runAuditoriaIntegridad();
  console.log(`Antes: ${antes.problemas_total} alertas (${antes.saldos_activos.criticos.length} saldos)\n`);

  let ok = 0;
  for (let i = 0; i < prestamos.length; i += 1) {
    if (dryRun) {
      const r = await rebuildPrestamoIntegridad(null, prestamos[i], i);
      if (r) ok += 1;
      continue;
    }
    const conn = await getConnection();
    try {
      await conn.beginTransaction();
      const r = await rebuildPrestamoIntegridad(conn, prestamos[i], i);
      await conn.commit();
      if (r) ok += 1;
    } catch (e) {
      await conn.rollback();
      console.error(`❌ ${prestamos[i].id}:`, e.message);
      throw e;
    } finally {
      conn.release();
    }
    if ((i + 1) % 20 === 0 || i === prestamos.length - 1) {
      process.stdout.write(`  ${i + 1}/${prestamos.length}\r`);
    }
  }

  if (!dryRun) {
    const conn = await getConnection();
    try {
      const version = await bumpCarteraVersion(conn);
      console.log(`\nCARTERA_DEMO_VERSION = ${version}`);
    } finally {
      conn.release();
    }
  }

  console.log(`\n✅ Reconstruidos: ${ok}/${prestamos.length}`);

  if (!dryRun) {
    const despues = await runAuditoriaIntegridad();
    console.log(`Después: ${despues.problemas_total} alertas (${despues.saldos_activos.criticos.length} saldos)`);
    console.log(`  pagos≠cuotas: ${despues.pagos_vs_cuotas.length}`);
    console.log(`  pagos dup/día: ${despues.pagos_duplicados_dia.length}`);
    console.log(`  Calificación: ${despues.calificacion}`);
  }
}

main()
  .catch((e) => {
    console.error('❌', e.message);
    process.exit(1);
  })
  .finally(() => pool.end());

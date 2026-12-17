/**
 * Auditoría del día: cobros, cierres de caja y cuadre por cobrador.
 * Uso: node src/scripts/auditar-cierre-dia.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env') });
const { query, pool } = require('../config/db');
const { rangoDiaLocal } = require('../utils/fechasSql');
const { hoyISO } = require('../utils/zonaHoraria');
const { buildAgendaCobrador, buildCumplimientoBatch } = require('../utils/agendaCobrador');

const TOLERANCIA = 1.5;

function n(v) {
  return Number(v || 0);
}

function fmt(m) {
  return `C$ ${n(m).toLocaleString('es-NI', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

async function auditarCobrador(cob, hoy, inicio, fin) {
  const pagos = await query(
    `SELECT pg.id, pg.monto_pagado, pg.fecha_pago, pg.registrado_por_admin,
            pg.latitud, pg.longitud, c.id AS cliente_id, c.nombre_completo
     FROM Pagos pg
     JOIN Prestamos p ON p.id = pg.prestamo_id
     JOIN Clientes c ON c.id = p.cliente_id
     WHERE pg.deleted_at IS NULL AND pg.fecha_pago >= ? AND pg.fecha_pago < ?
       AND (
         pg.cobrador_id = ?
         OR (pg.registrado_por_admin = 1 AND c.cobrador_id = ?)
       )
     ORDER BY pg.fecha_pago`,
    [inicio, fin, cob.id, cob.id]
  );

  const totalPagos = pagos.reduce((s, p) => s + n(p.monto_pagado), 0);
  const porAdmin = pagos.filter((p) => Number(p.registrado_por_admin) === 1);
  const porCobrador = pagos.filter((p) => Number(p.registrado_por_admin) !== 1);

  const gestiones = await query(
    `SELECT COUNT(*) AS n FROM Gestiones_No_Pago gn
     JOIN Prestamos p ON p.id = gn.prestamo_id
     JOIN Clientes c ON c.id = p.cliente_id
     WHERE gn.deleted_at IS NULL AND gn.fecha_gestion >= ? AND gn.fecha_gestion < ?
       AND (gn.cobrador_id = ? OR c.cobrador_id = ?)`,
    [inicio, fin, cob.id, cob.id]
  );

  const [cierre] = await query(
    `SELECT id, monto_efectivo, transacciones, fecha_cierre, observaciones
     FROM Cierre_Caja
     WHERE cobrador_id = ? AND deleted_at IS NULL
       AND DATE(fecha_cierre) = DATE(?)
     ORDER BY fecha_cierre DESC LIMIT 1`,
    [cob.id, hoy]
  );

  const agenda = await buildAgendaCobrador(query, cob.id, hoy);
  const resumen = agenda.resumen || {};
  const visitas = agenda.agenda || [];

  const cobradas = visitas.filter((v) => v.estado_visita === 'cobrado' || v.estado_visita === 'cobrado_admin');
  const noPago = visitas.filter((v) => v.estado_visita === 'no_pago');
  const pendientes = visitas.filter((v) => !v.estado_visita || v.estado_visita === 'pendiente');

  const diffCierre = cierre ? n(cierre.monto_efectivo) - totalPagos : null;

  const sinGps = pagos.filter((p) => !n(p.latitud) && !n(p.longitud));

  return {
    cobrador: cob.nombre_completo,
    email: cob.email,
    pagos: pagos.length,
    totalPagos,
    porAdmin: porAdmin.length,
    montoAdmin: porAdmin.reduce((s, p) => s + n(p.monto_pagado), 0),
    porCobrador: porCobrador.length,
    montoCobrador: porCobrador.reduce((s, p) => s + n(p.monto_pagado), 0),
    gestiones: Number(gestiones[0]?.n || 0),
    cierre,
    diffCierre,
    agenda: {
      total: visitas.length,
      cobradas: cobradas.length,
      noPago: noPago.length,
      pendientes: pendientes.length,
      resumen,
    },
    sinGps: sinGps.length,
    pagosLista: pagos,
  };
}

async function main() {
  const hoy = hoyISO();
  const { inicio, fin } = rangoDiaLocal(hoy);

  console.log('\n📋 AUDITORÍA CIERRE DEL DÍA');
  console.log(`Fecha Nicaragua: ${hoy}`);
  console.log(`Rango: ${inicio} → ${fin}\n`);

  const cobradores = await query(
    `SELECT u.id, u.nombre_completo, u.email
     FROM Usuarios u
     JOIN Roles r ON u.rol_id = r.id
     WHERE r.nombre = 'COBRADOR' AND u.activo = 1
     ORDER BY u.email`
  );

  const resultados = [];
  for (const cob of cobradores) {
    resultados.push(await auditarCobrador(cob, hoy, inicio, fin));
  }

  let totalDia = 0;
  let problemas = 0;

  for (const r of resultados) {
    console.log('='.repeat(60));
    console.log(`${r.cobrador} (${r.email})`);
    console.log('='.repeat(60));
    console.log(`  Pagos en nube hoy:     ${r.pagos}  →  ${fmt(r.totalPagos)}`);
    console.log(`    · Por cobrador:      ${r.porCobrador}  (${fmt(r.montoCobrador)})`);
    console.log(`    · Por administrador: ${r.porAdmin}  (${fmt(r.montoAdmin)})`);
    console.log(`  Gestiones no pago:     ${r.gestiones}`);
    console.log(`  Agenda nube:           ${r.agenda.total} visitas`);
    console.log(`    · Cobradas:          ${r.agenda.cobradas}`);
    console.log(`    · No pago:           ${r.agenda.noPago}`);
    console.log(`    · Pendientes:        ${r.agenda.pendientes}`);
    if (r.agenda.resumen) {
      console.log(`    · Resumen agenda:    ${JSON.stringify(r.agenda.resumen)}`);
    }
    if (r.cierre) {
      console.log(`  Cierre caja:           ${fmt(r.cierre.monto_efectivo)} (${r.cierre.transacciones || 0} trans.)`);
      const ok = Math.abs(r.diffCierre) <= TOLERANCIA;
      console.log(
        `  Cuadre cierre vs pagos: ${ok ? '✅' : '⚠'} diff ${fmt(r.diffCierre)} (cierre − pagos nube)`
      );
      if (!ok) problemas += 1;
    } else if (r.pagos > 0 || r.email === 'cobrador1') {
      console.log('  Cierre caja:           ⚠ NO REGISTRADO');
      if (r.email === 'cobrador1') problemas += 1;
    } else {
      console.log('  Cierre caja:           — (sin cobros propios / cobró admin)');
    }
    if (r.sinGps > 0) {
      console.log(`  ⚠ Pagos sin GPS:       ${r.sinGps}`);
      problemas += 1;
    }
    totalDia += r.totalPagos;
  }

  const batch = await buildCumplimientoBatch(query, cobradores, hoy);
  console.log('\n' + '='.repeat(60));
  console.log('CUMPLIMIENTO GPS (vista admin)');
  console.log('='.repeat(60));
  for (const f of batch.cobradores) {
    console.log(
      `  ${f.cobrador}: ${f.visitadas}/${f.total_visitas} (${f.porcentaje}%) — cobrado ${fmt(f.monto_cobrado)}`
    );
  }
  console.log(`\n  Total cobrado día (cumplimiento): ${fmt(batch.total_monto_cobrado || batch.monto_total)}`);

  const dupHoy = await query(
    `SELECT c.nombre_completo, c.cedula, p.id AS prestamo_id, COUNT(*) AS n,
            SUM(pg.monto_pagado) AS total
     FROM Pagos pg
     JOIN Prestamos p ON pg.prestamo_id = p.id
     JOIN Clientes c ON p.cliente_id = c.id
     WHERE pg.deleted_at IS NULL AND pg.fecha_pago >= ? AND pg.fecha_pago < ?
     GROUP BY p.id, c.nombre_completo, c.cedula
     HAVING COUNT(*) > 1`,
    [inicio, fin]
  );

  console.log('\n' + '='.repeat(60));
  console.log(`DOBLE COBRO MISMO DÍA — ${dupHoy.length}`);
  console.log('='.repeat(60));
  if (!dupHoy.length) console.log('  ✅ Ninguno');
  for (const d of dupHoy) {
    console.log(`  ⚠ ${d.nombre_completo} — ${d.n} pagos, ${fmt(d.total)}`);
    problemas += 1;
  }

  const saldosMal = await query(
    `SELECT c.nombre_completo, c.cedula, pr.saldo_pendiente, pr.monto_total_pagar,
            (SELECT COALESCE(SUM(monto_pagado),0) FROM Pagos pg
             WHERE pg.prestamo_id = pr.id AND pg.deleted_at IS NULL) AS pagado
     FROM Prestamos pr
     JOIN Clientes c ON pr.cliente_id = c.id
     WHERE pr.estado = 'Activo' AND pr.deleted_at IS NULL AND c.deleted_at IS NULL
       AND ABS(pr.saldo_pendiente - GREATEST(0, pr.monto_total_pagar - (
         SELECT COALESCE(SUM(monto_pagado),0) FROM Pagos pg
         WHERE pg.prestamo_id = pr.id AND pg.deleted_at IS NULL
       ))) > ${TOLERANCIA}
     ORDER BY ABS(pr.saldo_pendiente - (pr.monto_total_pagar - (
       SELECT COALESCE(SUM(monto_pagado),0) FROM Pagos pg
       WHERE pg.prestamo_id = pr.id AND pg.deleted_at IS NULL
     ))) DESC
     LIMIT 15`
  );

  console.log('\n' + '='.repeat(60));
  console.log(`SALDOS ACTIVOS DESCUADRADOS (top 15) — ${saldosMal.length}`);
  console.log('='.repeat(60));
  if (!saldosMal.length) console.log('  ✅ Ninguno en tolerancia');
  for (const s of saldosMal) {
    const esperado = Math.max(0, n(s.monto_total_pagar) - n(s.pagado));
    console.log(
      `  ⚠ ${s.nombre_completo} — saldo ${fmt(s.saldo_pendiente)}, esperado ${fmt(esperado)} (pagado ${fmt(s.pagado)})`
    );
    problemas += 1;
  }

  console.log('\n' + '='.repeat(60));
  console.log('RESUMEN FINAL');
  console.log('='.repeat(60));
  console.log(`  Total cobrado hoy (nube): ${fmt(totalDia)}`);
  console.log(`  Cobradores activos:       ${cobradores.length}`);

  if (problemas === 0) {
    console.log('\n  ✅ DÍA CUADRADO — cobros, cierres y saldos consistentes en nube.\n');
  } else {
    console.log(`\n  ⚠ ${problemas} hallazgo(s) — revisar arriba.\n`);
  }

  await pool.end();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

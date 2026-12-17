/**
 * Auditoría 12-8-26.xlsx + renovaciones recibos vs nube (solo lectura).
 * Recibos fotos:
 *   001981 Arlen Alberto Peralta Chavarria — 8000 · 12 sem · 30% (CC-197)
 *     → % manda: 12 sem interés + 0 prórroga; total 10,400
 *   001982 Maria Auxiliadora Iglesias G. — 18000 · 24 sem papel · 40% (CC-216)
 *     → % manda: 16 sem interés + 8 prórroga; total 25,200
 *
 *   node src/scripts/auditar-form-12-8-26.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const XLSX = require('xlsx');
const { query, pool } = require('../config/db');
const { rangoDiaLocal } = require('../utils/fechasSql');

const ROOT = path.join(__dirname, '../../..');
const FILE = path.join(ROOT, '12-8-26.xlsx');
const OUT = path.join(ROOT, 'Auditoria_cobros_12-8-26.xlsx');
const TOL = 1.01;
const DIA = '2026-08-12';

/** IDs form = liquidación renovación (no cobro normal) */
const IDS_RENOV = new Set([197, 216]);

const RECIBOS = [
  {
    recibo: '001981',
    codigo: 'CC-197',
    nombre: 'Arlen Alberto Peralta Chavarria',
    monto: 8000,
    plazo_papel: 12,
    pct_papel: 30,
    cedula: '161-110798-1005E',
    ciudad: 'Esteli',
  },
  {
    recibo: '001982',
    codigo: 'CC-216',
    nombre: 'Maria Auxiliadora Iglesias G.',
    monto: 18000,
    plazo_papel: 24,
    pct_papel: 40,
    cedula: '324-280977-0002N',
    ciudad: 'Palacaguina',
  },
];

const money = (n) => Number(Number(n || 0).toFixed(2));

/** % global manda: semanas interés = (pct/10)*4; resto del plazo = prórroga */
function planDesdePct(monto, pct, plazoPapel) {
  const semInt = Math.round((Number(pct) / 10) * 4);
  const plazo = Math.max(1, Math.floor(Number(plazoPapel) || semInt));
  const prorroga = Math.max(0, plazo - semInt);
  const total = money(monto * (1 + Number(pct) / 100));
  return {
    sem_interes: semInt,
    plazo_total: plazo,
    prorroga,
    total,
    cuota: money(total / plazo),
  };
}

async function main() {
  const wb = XLSX.readFile(FILE, { raw: true, cellDates: true });
  const sheet = wb.SheetNames[0];
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[sheet], { defval: null, raw: true });
  const form = rows
    .map((r, i) => ({
      fila: i + 1,
      id: Number(r['ID del Cliente']),
      nombre: String(r['Nombre del Cliente'] || '').trim(),
      pago: money(r['Pago: '] ?? r['Pago:'] ?? 0),
      saldo_form: money(r['Saldo: '] ?? r['Saldo:'] ?? NaN),
      usuario: String(r.Usuario || '').trim(),
      obs: r.Observaciones || null,
    }))
    .filter((p) => p.pago > 0);

  const cloud = await query(`
    SELECT c.id AS codigo, c.nombre_completo, c.cedula, c.cobrador_id,
           u.email AS cobrador_email, u.nombre_completo AS cobrador,
           p.id AS prestamo_id, p.estado, p.saldo_pendiente, p.monto_total_pagar,
           p.monto_desembolsado, p.plazo_semanas, p.tasa_interes_aplicada,
           p.numero_recibo_fisico, p.renovacion_previa_id, p.fecha_desembolso,
           (SELECT COALESCE(SUM(semanas_extra),0) FROM Historial_Prorrogas h
            WHERE h.prestamo_id=p.id AND h.deleted_at IS NULL) AS prorroga
    FROM Prestamos p
    JOIN Clientes c ON c.id = p.cliente_id AND c.deleted_at IS NULL
    LEFT JOIN Usuarios u ON u.id = c.cobrador_id
    WHERE p.deleted_at IS NULL
      AND p.estado IN ('Activo','Pagado','Cerrado por Renovación')
  `);

  const byCodigo = new Map();
  for (const c of cloud) {
    const keys = [String(c.codigo).toUpperCase()];
    const m = String(c.codigo).match(/(\d+)/);
    if (m) keys.push(String(Number(m[1])), `CC-${Number(m[1])}`);
    for (const k of keys) {
      const prev = byCodigo.get(k);
      if (!prev || (prev.estado !== 'Activo' && c.estado === 'Activo')) byCodigo.set(k, c);
    }
  }
  const resolve = (id) =>
    byCodigo.get(`CC-${Number(id)}`) || byCodigo.get(String(Number(id))) || null;

  const { inicio, fin } = rangoDiaLocal(DIA);
  const pagosYa = await query(
    `SELECT pg.prestamo_id, pg.monto_pagado, pg.fecha_pago, c.id AS codigo, c.nombre_completo
     FROM Pagos pg
     JOIN Prestamos p ON p.id = pg.prestamo_id
     JOIN Clientes c ON c.id = p.cliente_id
     WHERE pg.deleted_at IS NULL AND pg.fecha_pago >= ? AND pg.fecha_pago < ?`,
    [inicio, fin]
  );
  const sumYa = money(pagosYa.reduce((s, p) => s + Number(p.monto_pagado), 0));

  const detalle = [];
  let calzan = 0;
  let descuadres = 0;
  let yaEnNube = 0;
  let pendientesAplicar = 0;
  let renovSkip = 0;
  let noMatch = 0;
  let sumPago = 0;

  for (const p of form) {
    const esRenov = IDS_RENOV.has(p.id);
    const match = resolve(p.id);
    sumPago += p.pago;

    if (!match) {
      noMatch += 1;
      detalle.push({
        fila: p.fila,
        codigo: `CC-${p.id}`,
        nombre_form: p.nombre,
        pago_form: p.pago,
        saldo_form: p.saldo_form,
        usuario: p.usuario,
        resultado: 'NO_MATCH_NUBE',
        calza_saldo: false,
        es_renov_form: esRenov ? 'SI' : 'NO',
      });
      continue;
    }

    const salNube = money(match.saldo_pendiente);
    const post = money(Math.max(0, salNube - p.pago));
    const ya = pagosYa.filter((x) => x.prestamo_id === match.prestamo_id);
    const yaMonto = money(ya.reduce((s, x) => s + Number(x.monto_pagado || 0), 0));
    let calza = false;
    let resultado;

    if (esRenov) {
      renovSkip += 1;
      const liqOk = Math.abs(p.pago - salNube) <= TOL;
      const sal0 = !Number.isFinite(p.saldo_form) || Math.abs(p.saldo_form) <= TOL;
      // Si ya renovó, el activo viejo puede estar cerrado: buscar pago liquidación ese día
      const cerrado = String(match.estado || '').toLowerCase().includes('renov');
      if (cerrado || ya.length) {
        calza = Math.abs(yaMonto - p.pago) <= TOL || (liqOk && sal0);
        resultado = calza ? 'RENOV_YA_EN_NUBE' : 'RENOV_LIQ_DESCUADRE';
      } else {
        calza = liqOk && sal0;
        resultado = calza ? 'RENOV_LIQ_LISTA' : 'RENOV_LIQ_DESCUADRE';
      }
      if (!calza) descuadres += 1;
      else calzan += 1;
    } else if (ya.length && Math.abs(yaMonto - p.pago) <= TOL) {
      yaEnNube += 1;
      calza = Number.isFinite(p.saldo_form) && Math.abs(p.saldo_form - salNube) <= TOL;
      resultado = calza ? 'YA_EN_NUBE_CALZA' : 'YA_EN_NUBE_DESCUADRE';
      if (calza) calzan += 1;
      else descuadres += 1;
    } else {
      pendientesAplicar += 1;
      calza = Number.isFinite(p.saldo_form) && Math.abs(p.saldo_form - post) <= TOL;
      resultado = calza ? 'PENDIENTE_CALZA' : 'PENDIENTE_DESCUADRE';
      if (calza) calzan += 1;
      else descuadres += 1;
    }

    const pct =
      Number(match.monto_desembolsado) > 0
        ? money((Number(match.monto_total_pagar) / Number(match.monto_desembolsado) - 1) * 100)
        : null;

    detalle.push({
      fila: p.fila,
      codigo: match.codigo,
      nombre_form: p.nombre,
      nombre_nube: match.nombre_completo,
      estado_nube: match.estado,
      cobrador: match.cobrador || match.cobrador_email,
      mon: money(match.monto_desembolsado),
      tot: money(match.monto_total_pagar),
      pct_global: pct,
      plazo: Number(match.plazo_semanas),
      prorroga: Number(match.prorroga || 0),
      pago_form: p.pago,
      saldo_form: p.saldo_form,
      saldo_nube_hoy: salNube,
      saldo_post_esperado: esRenov ? 0 : post,
      diff: esRenov
        ? money(p.pago - salNube)
        : money((Number.isFinite(p.saldo_form) ? p.saldo_form : 0) - (ya.length ? salNube : post)),
      pagos_nube_ese_dia: yaMonto,
      es_renov_form: esRenov ? 'SI' : 'NO',
      resultado,
      calza_saldo: calza,
      usuario: p.usuario,
      obs: p.obs,
    });
  }

  // Recibos renov (fotos)
  const renovAudit = [];
  for (const r of RECIBOS) {
    const plan = planDesdePct(r.monto, r.pct_papel, r.plazo_papel);
    const cActivo = resolve(r.codigo.replace('CC-', ''));
    const formLiq = form.find((f) => Number(f.id) === Number(String(r.codigo).replace(/\D/g, '')));

    const yaRecibo = await query(
      `SELECT p.id, p.estado, p.monto_desembolsado, p.monto_total_pagar, p.plazo_semanas,
              p.tasa_interes_aplicada, p.saldo_pendiente, p.fecha_desembolso,
              p.numero_recibo_fisico, p.renovacion_previa_id, c.id AS codigo, c.nombre_completo,
              (SELECT COALESCE(SUM(semanas_extra),0) FROM Historial_Prorrogas h
               WHERE h.prestamo_id=p.id AND h.deleted_at IS NULL) AS prorroga
       FROM Prestamos p JOIN Clientes c ON c.id=p.cliente_id
       WHERE (p.numero_recibo_fisico = ? OR p.numero_recibo_fisico = ?)
         AND p.deleted_at IS NULL
       ORDER BY p.fecha_desembolso DESC LIMIT 3`,
      [r.recibo, String(Number(r.recibo))]
    );

    // historial del cliente
    const hist = await query(
      `SELECT p.id, p.estado, p.monto_desembolsado, p.monto_total_pagar, p.plazo_semanas,
              p.saldo_pendiente, p.numero_recibo_fisico, p.fecha_desembolso,
              (SELECT COALESCE(SUM(semanas_extra),0) FROM Historial_Prorrogas h
               WHERE h.prestamo_id=p.id AND h.deleted_at IS NULL) AS prorroga
       FROM Prestamos p
       WHERE p.cliente_id = ? AND p.deleted_at IS NULL
       ORDER BY p.fecha_desembolso DESC LIMIT 5`,
      [r.codigo]
    );

    const issues = [];
    if (!cActivo) issues.push('sin prestamo activo');
    else {
      if (formLiq) {
        const sal = money(cActivo.saldo_pendiente);
        if (Math.abs(formLiq.pago - sal) > TOL && cActivo.estado === 'Activo') {
          issues.push(`liq form ${formLiq.pago} vs saldo activo ${sal}`);
        }
      }
    }
    if (yaRecibo.length) {
      const nr = yaRecibo[0];
      const totN = money(nr.monto_total_pagar);
      const monN = money(nr.monto_desembolsado);
      const plazoN = Number(nr.plazo_semanas);
      const proN = Number(nr.prorroga || 0);
      if (Math.abs(monN - r.monto) > TOL) issues.push(`monto nube ${monN} != ${r.monto}`);
      if (Math.abs(totN - plan.total) > TOL) issues.push(`total nube ${totN} != esp ${plan.total}`);
      if (plazoN !== plan.plazo_total && plazoN !== plan.sem_interes)
        issues.push(`plazo nube ${plazoN} (esp ${plan.plazo_total} o base ${plan.sem_interes})`);
      if (proN !== plan.prorroga && plazoN === plan.sem_interes && plan.prorroga > 0)
        issues.push(`prorroga nube ${proN} != esp ${plan.prorroga}`);
    } else {
      issues.push('recibo AUN NO en nube');
    }

    renovAudit.push({
      recibo: r.recibo,
      codigo: r.codigo,
      nombre: r.nombre,
      monto_recibo: r.monto,
      plazo_papel: r.plazo_papel,
      pct_papel: r.pct_papel,
      plan_sem_interes: plan.sem_interes,
      plan_prorroga: plan.prorroga,
      plan_plazo_total: plan.plazo_total,
      plan_total: plan.total,
      plan_cuota: plan.cuota,
      form_liq: formLiq ? formLiq.pago : null,
      form_saldo: formLiq ? formLiq.saldo_form : null,
      activo_hoy: cActivo
        ? {
            estado: cActivo.estado,
            saldo: money(cActivo.saldo_pendiente),
            mon: money(cActivo.monto_desembolsado),
            tot: money(cActivo.monto_total_pagar),
            plazo: Number(cActivo.plazo_semanas),
            recibo: cActivo.numero_recibo_fisico,
            prorroga: Number(cActivo.prorroga || 0),
          }
        : null,
      recibo_en_nube: yaRecibo[0]
        ? {
            id: yaRecibo[0].id,
            estado: yaRecibo[0].estado,
            mon: money(yaRecibo[0].monto_desembolsado),
            tot: money(yaRecibo[0].monto_total_pagar),
            plazo: Number(yaRecibo[0].plazo_semanas),
            saldo: money(yaRecibo[0].saldo_pendiente),
            prorroga: Number(yaRecibo[0].prorroga || 0),
            fecha: yaRecibo[0].fecha_desembolso,
          }
        : null,
      historial: hist.map((h) => ({
        id: h.id,
        estado: h.estado,
        mon: money(h.monto_desembolsado),
        tot: money(h.monto_total_pagar),
        plazo: Number(h.plazo_semanas),
        saldo: money(h.saldo_pendiente),
        recibo: h.numero_recibo_fisico,
        prorroga: Number(h.prorroga || 0),
        fecha: h.fecha_desembolso,
      })),
      issues: issues.join(' | ') || 'OK',
    });
  }

  const resumen = {
    dia: DIA,
    filas_form: form.length,
    sum_pagos_form: money(sumPago),
    sum_pagos_nube_dia: sumYa,
    ya_en_nube_cobros: yaEnNube,
    pendientes_aplicar: pendientesAplicar,
    renov_en_form: renovSkip,
    calzan,
    descuadres,
    no_match: noMatch,
    pagos_nube_count: pagosYa.length,
  };

  console.log('\n=== RESUMEN 12-8-26 ===');
  console.log(JSON.stringify(resumen, null, 2));
  console.log('\n=== RENOVACIONES FOTOS ===');
  for (const r of renovAudit) {
    console.log(
      [
        r.recibo,
        r.codigo,
        r.nombre,
        `papel ${r.monto}@${r.pct_papel}% ${r.plazo_papel}sem`,
        `→ ${r.plan_sem_interes}+${r.plan_prorroga} =${r.plan_plazo_total} tot ${r.plan_total}`,
        `issues: ${r.issues}`,
      ].join(' | ')
    );
    if (r.recibo_en_nube) console.log('  nube recibo:', r.recibo_en_nube);
    if (r.activo_hoy) console.log('  activo hoy:', r.activo_hoy);
    console.log('  historial:', JSON.stringify(r.historial));
  }

  const des = detalle.filter((d) => !d.calza_saldo || String(d.resultado).includes('DESCUADRE') || d.resultado === 'NO_MATCH_NUBE');
  console.log('\n=== DESCUADRES / PENDIENTES ===', des.length);
  for (const d of des) {
    console.log(
      [
        d.codigo,
        d.nombre_form,
        d.resultado,
        `pago=${d.pago_form}`,
        `salForm=${d.saldo_form}`,
        `salNube=${d.saldo_nube_hoy}`,
        `pagoNubeDia=${d.pagos_nube_ese_dia}`,
        `diff=${d.diff}`,
      ].join(' | ')
    );
  }

  const okYa = detalle.filter((d) => d.resultado === 'YA_EN_NUBE_CALZA');
  console.log('\n=== YA EN NUBE Y CALZAN ===', okYa.length);

  const outWb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(outWb, XLSX.utils.json_to_sheet([resumen]), 'Resumen');
  XLSX.utils.book_append_sheet(outWb, XLSX.utils.json_to_sheet(detalle), 'Cobros');
  XLSX.utils.book_append_sheet(outWb, XLSX.utils.json_to_sheet(renovAudit), 'Renovaciones');
  XLSX.utils.book_append_sheet(
    outWb,
    XLSX.utils.json_to_sheet(
      pagosYa.map((p) => ({
        codigo: p.codigo,
        nombre: p.nombre_completo,
        monto: money(p.monto_pagado),
        fecha: p.fecha_pago,
      }))
    ),
    'PagosNubeDia'
  );
  XLSX.writeFile(outWb, OUT);
  console.log('\nExcel:', OUT);

  await pool.end?.();
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

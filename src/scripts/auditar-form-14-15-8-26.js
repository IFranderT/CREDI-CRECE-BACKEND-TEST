/**
 * Auditoría 14 y 15 agosto 2026.xlsx + recibos carpeta renovaciones/nuevos (solo lectura).
 * % manda: sem interés = (pct/10)*4; resto del plazo papel = prórroga.
 *
 *   node src/scripts/auditar-form-14-15-8-26.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const XLSX = require('xlsx');
const { query, pool } = require('../config/db');
const { rangoDiaLocal } = require('../utils/fechasSql');

const ROOT = path.join(__dirname, '../../..');
const FILE = path.join(ROOT, '14 y 15 agosto 2026.xlsx');
const OUT = path.join(ROOT, 'Auditoria_cobros_14-15-8-26.xlsx');
const TOL = 1.01;

const RECIBOS = [
  {
    recibo: '001986',
    tipo: 'nuevo',
    fecha: '2026-08-14',
    nombre: 'Denis Samuel Espinoza Gonzales',
    monto: 15000,
    plazo_papel: 13,
    pct_papel: 30,
    dias: ['SABADO'],
    cobrador: 'Cobrador 2',
    cedula: '243-090890-0000J',
    tel: '57762354',
  },
  {
    recibo: '001987',
    tipo: 'renov',
    fecha: '2026-08-14',
    codigo: 'CC-55',
    nombre: 'Irela Massiel Siles',
    monto: 12000,
    plazo_papel: 13,
    pct_papel: 30,
    dias: ['SABADO'],
    cedula: '161-200189-0006X',
  },
  {
    recibo: '001988',
    tipo: 'renov',
    fecha: '2026-08-14',
    codigo: 'CC-86',
    nombre: 'Juana Francisca Herrera Valdivia',
    monto: 8000,
    plazo_papel: 9,
    pct_papel: 20,
    dias: ['MARTES', 'SABADO'],
  },
  {
    recibo: '001989',
    tipo: 'renov',
    fecha: '2026-08-14',
    codigo: 'CC-217',
    nombre: 'Belkis Paola Torrez Arce',
    monto: 6000,
    plazo_papel: 10,
    pct_papel: 25,
    dias: ['15', '30'],
    cedula: '161-130101-1004A',
  },
  {
    recibo: '001990',
    tipo: 'renov',
    fecha: '2026-08-14',
    codigo: 'CC-70',
    nombre: 'Claudia Azucena Rodriguez',
    monto: 15000,
    plazo_papel: 7,
    pct_papel: 15,
    dias: ['MARTES', 'VIERNES'],
    cedula: '246-020684-0003T',
  },
  {
    recibo: '001991',
    tipo: 'nuevo',
    fecha: '2026-08-14',
    nombre: 'Martha Vanessa Gutierrez Ortega',
    monto: 4000,
    plazo_papel: 8,
    pct_papel: 20,
    dias: ['VIERNES'],
    cobrador: 'Vielka',
    cedula: '161-260994-0016W',
    tel: '58796699',
  },
  {
    recibo: '001992',
    tipo: 'renov',
    fecha: '2026-08-14',
    codigo: 'CC-16',
    nombre: 'Reyna Yasmina Ramirez Castellon',
    monto: 3400,
    plazo_papel: 7,
    pct_papel: 15,
    dias: ['LUNES', 'MARTES', 'MIERCOLES', 'JUEVES', 'VIERNES', 'SABADO'],
  },
  {
    recibo: '001993',
    tipo: 'renov',
    fecha: '2026-08-15',
    codigo: 'CC-210',
    nombre: 'Johanna Vanessa Sobalbarro Ubeda',
    monto: 12000,
    plazo_papel: 13,
    pct_papel: 30,
    dias: ['SABADO'],
    cedula: '244-120481-0000F',
  },
  {
    recibo: '001994',
    tipo: 'renov',
    fecha: '2026-08-15',
    codigo: 'CC-236',
    nombre: 'Niky Alexandra Solis Guerrero',
    monto: 10000,
    plazo_papel: 16,
    pct_papel: 40,
    dias: ['VIERNES'],
    cedula: '001-050897-0074T',
  },
  {
    recibo: '001995',
    tipo: 'renov',
    fecha: '2026-08-15',
    codigo: 'CC-212',
    nombre: 'Perla Azucena Estrada Arauz',
    monto: 5000,
    plazo_papel: 12,
    pct_papel: 30,
    dias: ['SABADO'],
  },
  {
    recibo: '001996',
    tipo: 'renov',
    fecha: '2026-08-15',
    codigo: 'CC-116',
    nombre: 'Olga Maria Martinez Gutierrez',
    monto: 15000,
    plazo_papel: 6,
    pct_papel: 10,
    dias: ['MIERCOLES', 'SABADO'],
  },
  {
    recibo: '001997',
    tipo: 'nuevo',
    fecha: '2026-08-15',
    nombre: 'Dannys Samael Cerda Peralta',
    monto: 5000,
    plazo_papel: 8,
    pct_papel: 20,
    dias: ['SABADO'],
    cobrador: 'Cobrador 2',
    cedula: '161-040389-0000U',
    tel: '58076923',
  },
];

const IDS_RENOV = new Set(
  RECIBOS.filter((r) => r.tipo === 'renov' && r.codigo).map((r) => Number(String(r.codigo).replace(/\D/g, '')))
);

const money = (n) => Number(Number(n || 0).toFixed(2));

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

function parseTs(ts) {
  if (!ts) return { dia: null, raw: '' };
  const s = String(ts);
  const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (m) {
    const mm = m[1].padStart(2, '0');
    const dd = m[2].padStart(2, '0');
    return { dia: `${m[3]}-${mm}-${dd}`, raw: s };
  }
  return { dia: null, raw: s };
}

async function main() {
  const wb = XLSX.readFile(FILE, { raw: true, cellDates: true });
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: null, raw: true });
  const form = rows
    .map((r, i) => {
      const ts = parseTs(r.Timestamp);
      return {
        fila: i + 1,
        ts: ts.raw,
        dia: ts.dia,
        id: Number(r['ID del Cliente']),
        nombre: String(r['Nombre del Cliente'] || '').trim(),
        pago: money(r['Pago:'] ?? r['Pago: '] ?? 0),
        saldo_form: money(r['Saldo:'] ?? r['Saldo: '] ?? NaN),
        usuario: String(r.Usuario || '').trim(),
        obs: r.Observaciones || null,
      };
    })
    .filter((p) => p.pago > 0);

  const cloud = await query(`
    SELECT c.id AS codigo, c.nombre_completo, c.cedula, c.telefono, c.cobrador_id,
           u.nombre_completo AS cobrador,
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

  const r14 = rangoDiaLocal('2026-08-14');
  const r15 = rangoDiaLocal('2026-08-15');
  const pagosYa = await query(
    `SELECT pg.prestamo_id, pg.monto_pagado, pg.fecha_pago, c.id AS codigo, c.nombre_completo
     FROM Pagos pg
     JOIN Prestamos p ON p.id = pg.prestamo_id
     JOIN Clientes c ON c.id = p.cliente_id
     WHERE pg.deleted_at IS NULL AND pg.fecha_pago >= ? AND pg.fecha_pago < ?`,
    [r14.inicio, r15.fin]
  );
  const pagosPorPrestamo = new Map();
  for (const p of pagosYa) {
    const arr = pagosPorPrestamo.get(p.prestamo_id) || [];
    arr.push(p);
    pagosPorPrestamo.set(p.prestamo_id, arr);
  }

  const detalle = [];
  let calzan = 0;
  let descuadres = 0;
  let yaEnNube = 0;
  let pendientes = 0;
  let renovSkip = 0;
  let noMatch = 0;
  let sumPago = 0;
  const porDia = { '2026-08-14': { n: 0, sum: 0 }, '2026-08-15': { n: 0, sum: 0 } };

  for (const p of form) {
    const esRenov =
      IDS_RENOV.has(p.id) && (!Number.isFinite(p.saldo_form) || Math.abs(p.saldo_form) <= TOL);
    const match = resolve(p.id);
    sumPago += p.pago;
    if (porDia[p.dia]) {
      porDia[p.dia].n += 1;
      porDia[p.dia].sum += p.pago;
    }

    if (!match) {
      noMatch += 1;
      detalle.push({
        fila: p.fila,
        dia: p.dia,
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
    const ya = pagosPorPrestamo.get(match.prestamo_id) || [];
    const yaMonto = money(ya.reduce((s, x) => s + Number(x.monto_pagado || 0), 0));
    let calza = false;
    let resultado;

    if (esRenov) {
      renovSkip += 1;
      const cerrado = String(match.estado || '').toLowerCase().includes('renov') || match.estado === 'Pagado';
      const liqOk = Math.abs(p.pago - salNube) <= TOL;
      const sal0 = !Number.isFinite(p.saldo_form) || Math.abs(p.saldo_form) <= TOL;
      if (cerrado || ya.length) {
        calza = Math.abs(yaMonto - p.pago) <= TOL || (liqOk && sal0) || (cerrado && sal0);
        resultado = calza ? 'RENOV_YA_EN_NUBE' : 'RENOV_LIQ_DESCUADRE';
      } else {
        calza = liqOk && sal0;
        resultado = calza ? 'RENOV_LIQ_LISTA' : 'RENOV_LIQ_DESCUADRE';
      }
      if (calza) calzan += 1;
      else descuadres += 1;
    } else if (ya.length && Math.abs(yaMonto - p.pago) <= TOL) {
      yaEnNube += 1;
      calza = Number.isFinite(p.saldo_form) && Math.abs(p.saldo_form - salNube) <= TOL;
      resultado = calza ? 'YA_EN_NUBE_CALZA' : 'YA_EN_NUBE_DESCUADRE';
      if (calza) calzan += 1;
      else descuadres += 1;
    } else if (ya.length && Math.abs(yaMonto - p.pago) > TOL) {
      // puede haber más de un pago esos dos días (ej. 14 y 15)
      const sameDay = ya.filter((x) => {
        const iso = String(x.fecha_pago).slice(0, 10);
        return iso === p.dia || true;
      });
      const closest = ya.find((x) => Math.abs(Number(x.monto_pagado) - p.pago) <= TOL);
      if (closest) {
        yaEnNube += 1;
        calza = Number.isFinite(p.saldo_form) && Math.abs(p.saldo_form - salNube) <= TOL;
        resultado = calza ? 'YA_EN_NUBE_CALZA' : 'YA_EN_NUBE_DESCUADRE';
      } else {
        pendientes += 1;
        calza = Number.isFinite(p.saldo_form) && Math.abs(p.saldo_form - post) <= TOL;
        resultado = calza ? 'PENDIENTE_CALZA' : 'PENDIENTE_DESCUADRE';
      }
      if (calza) calzan += 1;
      else descuadres += 1;
    } else {
      pendientes += 1;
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
      dia: p.dia,
      codigo: match.codigo,
      nombre_form: p.nombre,
      nombre_nube: match.nombre_completo,
      estado_nube: match.estado,
      cobrador: match.cobrador,
      mon: money(match.monto_desembolsado),
      tot: money(match.monto_total_pagar),
      pct_global: pct,
      plazo: Number(match.plazo_semanas),
      prorroga: Number(match.prorroga || 0),
      pago_form: p.pago,
      saldo_form: p.saldo_form,
      saldo_nube_hoy: salNube,
      saldo_post_esperado: esRenov ? 0 : post,
      pagos_nube_14_15: yaMonto,
      es_renov_form: esRenov ? 'SI' : 'NO',
      resultado,
      calza_saldo: calza,
      usuario: p.usuario,
    });
  }

  const renovAudit = [];
  for (const r of RECIBOS) {
    const plan = planDesdePct(r.monto, r.pct_papel, r.plazo_papel);
    const issues = [];
    const formLiq = r.codigo
      ? form.find((f) => Number(f.id) === Number(String(r.codigo).replace(/\D/g, '')))
      : null;

    const yaRecibo = await query(
      `SELECT p.id, p.estado, p.monto_desembolsado, p.monto_total_pagar, p.plazo_semanas,
              p.tasa_interes_aplicada, p.saldo_pendiente, p.fecha_desembolso,
              p.numero_recibo_fisico, c.id AS codigo, c.nombre_completo, u.nombre_completo AS cobrador,
              (SELECT COALESCE(SUM(semanas_extra),0) FROM Historial_Prorrogas h
               WHERE h.prestamo_id=p.id AND h.deleted_at IS NULL) AS prorroga
       FROM Prestamos p
       JOIN Clientes c ON c.id = p.cliente_id
       LEFT JOIN Usuarios u ON u.id = c.cobrador_id
       WHERE p.deleted_at IS NULL
         AND (p.numero_recibo_fisico = ? OR p.numero_recibo_fisico = ?)
       ORDER BY p.fecha_desembolso DESC LIMIT 3`,
      [r.recibo, String(Number(r.recibo))]
    );

    let cActivo = r.codigo ? resolve(r.codigo.replace('CC-', '')) : null;
    if (!cActivo && r.cedula) {
      const byCed = await query(
        `SELECT c.id AS codigo, c.nombre_completo, c.cedula, u.nombre_completo AS cobrador,
                p.id AS prestamo_id, p.estado, p.saldo_pendiente, p.monto_desembolsado,
                p.monto_total_pagar, p.plazo_semanas, p.numero_recibo_fisico
         FROM Clientes c
         LEFT JOIN Usuarios u ON u.id = c.cobrador_id
         LEFT JOIN Prestamos p ON p.cliente_id = c.id AND p.deleted_at IS NULL AND p.estado = 'Activo'
         WHERE c.deleted_at IS NULL AND REPLACE(REPLACE(c.cedula,'-',''),' ','') LIKE ?
         LIMIT 5`,
        [`%${String(r.cedula).replace(/[-\s]/g, '')}%`]
      );
      if (byCed.length) cActivo = byCed[0];
    }
    if (!cActivo && r.tipo === 'nuevo') {
      const byNom = await query(
        `SELECT c.id AS codigo, c.nombre_completo, u.nombre_completo AS cobrador,
                p.id AS prestamo_id, p.estado, p.saldo_pendiente, p.monto_desembolsado,
                p.monto_total_pagar, p.plazo_semanas, p.numero_recibo_fisico, p.fecha_desembolso
         FROM Clientes c
         LEFT JOIN Usuarios u ON u.id = c.cobrador_id
         LEFT JOIN Prestamos p ON p.cliente_id = c.id AND p.deleted_at IS NULL
         WHERE c.deleted_at IS NULL AND c.nombre_completo LIKE ?
         ORDER BY p.fecha_desembolso DESC LIMIT 5`,
        [`%${r.nombre.split(' ')[0]}%${r.nombre.split(' ').slice(-1)[0]}%`]
      );
      if (byNom.length) cActivo = byNom[0];
    }

    const hist = r.codigo
      ? await query(
          `SELECT p.id, p.estado, p.monto_desembolsado, p.monto_total_pagar, p.plazo_semanas,
                  p.saldo_pendiente, p.numero_recibo_fisico, p.fecha_desembolso,
                  (SELECT COALESCE(SUM(semanas_extra),0) FROM Historial_Prorrogas h
                   WHERE h.prestamo_id=p.id AND h.deleted_at IS NULL) AS prorroga
           FROM Prestamos p
           WHERE p.cliente_id = ? AND p.deleted_at IS NULL
           ORDER BY p.fecha_desembolso DESC LIMIT 4`,
          [r.codigo]
        )
      : [];

    if (r.tipo === 'renov') {
      if (!cActivo) issues.push('sin prestamo activo');
      else if (cActivo.estado === 'Activo' && formLiq) {
        const sal = money(cActivo.saldo_pendiente);
        if (Math.abs(formLiq.pago - sal) > TOL) issues.push(`liq form ${formLiq.pago} vs saldo activo ${sal}`);
        if (r.monto + TOL < sal) issues.push(`recibo ${r.monto} < saldo ${sal}`);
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
      issues.push(r.tipo === 'nuevo' ? 'NUEVO AUN NO en nube' : 'recibo AUN NO en nube');
    }

    renovAudit.push({
      recibo: r.recibo,
      tipo: r.tipo,
      fecha: r.fecha,
      codigo: r.codigo || (cActivo && cActivo.codigo) || null,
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
            codigo: cActivo.codigo,
            estado: cActivo.estado,
            saldo: money(cActivo.saldo_pendiente),
            mon: money(cActivo.monto_desembolsado),
            tot: money(cActivo.monto_total_pagar),
            plazo: Number(cActivo.plazo_semanas),
            recibo: cActivo.numero_recibo_fisico,
            cobrador: cActivo.cobrador,
          }
        : null,
      recibo_en_nube: yaRecibo[0]
        ? {
            id: yaRecibo[0].id,
            codigo: yaRecibo[0].codigo,
            estado: yaRecibo[0].estado,
            mon: money(yaRecibo[0].monto_desembolsado),
            tot: money(yaRecibo[0].monto_total_pagar),
            plazo: Number(yaRecibo[0].plazo_semanas),
            saldo: money(yaRecibo[0].saldo_pendiente),
            prorroga: Number(yaRecibo[0].prorroga || 0),
            cobrador: yaRecibo[0].cobrador,
          }
        : null,
      historial: hist.map((h) => ({
        estado: h.estado,
        mon: money(h.monto_desembolsado),
        tot: money(h.monto_total_pagar),
        plazo: Number(h.plazo_semanas),
        saldo: money(h.saldo_pendiente),
        recibo: h.numero_recibo_fisico,
        prorroga: Number(h.prorroga || 0),
      })),
      issues: issues.join(' | ') || 'OK',
    });
  }

  const resumen = {
    form_filas: form.length,
    sum_pagos_form: money(sumPago),
    form_14: `${porDia['2026-08-14'].n} · ${money(porDia['2026-08-14'].sum)}`,
    form_15: `${porDia['2026-08-15'].n} · ${money(porDia['2026-08-15'].sum)}`,
    pagos_nube_14_15: money(pagosYa.reduce((s, p) => s + Number(p.monto_pagado), 0)),
    pagos_nube_count: pagosYa.length,
    ya_en_nube_cobros: yaEnNube,
    pendientes_aplicar: pendientes,
    renov_en_form: renovSkip,
    calzan,
    descuadres,
    no_match: noMatch,
  };

  console.log('\n=== RESUMEN 14-15 AGO ===');
  console.log(JSON.stringify(resumen, null, 2));

  console.log('\n=== RECIBOS RENOV/NUEVOS ===');
  for (const r of renovAudit) {
    console.log(
      [
        r.recibo,
        r.tipo,
        r.codigo || '-',
        r.nombre,
        `${r.monto_recibo}@${r.pct_papel}% ${r.plazo_papel}sem → ${r.plan_sem_interes}+${r.plan_prorroga} tot ${r.plan_total}`,
        `liqForm=${r.form_liq}`,
        r.issues,
      ].join(' | ')
    );
    if (r.activo_hoy) console.log('  activo:', JSON.stringify(r.activo_hoy));
    if (r.recibo_en_nube) console.log('  recibo nube:', JSON.stringify(r.recibo_en_nube));
  }

  const des = detalle.filter(
    (d) => !d.calza_saldo || String(d.resultado).includes('DESCUADRE') || d.resultado === 'NO_MATCH_NUBE'
  );
  console.log('\n=== DESCUADRES / PENDIENTES CON PROBLEMA ===', des.length);
  for (const d of des) {
    console.log(
      [
        d.dia,
        d.codigo,
        d.nombre_form,
        d.resultado,
        `pago=${d.pago_form}`,
        `salForm=${d.saldo_form}`,
        `salNube=${d.saldo_nube_hoy}`,
        `pagosNube=${d.pagos_nube_14_15}`,
      ].join(' | ')
    );
  }

  const pendOk = detalle.filter((d) => d.resultado === 'PENDIENTE_CALZA');
  console.log('\n=== PENDIENTES QUE CALZAN (listos a aplicar) ===', pendOk.length, 'sum', money(pendOk.reduce((s, x) => s + x.pago_form, 0)));
  const yaOk = detalle.filter((d) => d.resultado === 'YA_EN_NUBE_CALZA');
  console.log('=== YA EN NUBE Y CALZAN ===', yaOk.length);
  const renovOk = detalle.filter((d) => String(d.resultado).startsWith('RENOV_') && d.calza_saldo);
  console.log('=== RENOV LIQ OK ===', renovOk.length);

  const outWb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(outWb, XLSX.utils.json_to_sheet([resumen]), 'Resumen');
  XLSX.utils.book_append_sheet(outWb, XLSX.utils.json_to_sheet(detalle), 'Cobros');
  XLSX.utils.book_append_sheet(outWb, XLSX.utils.json_to_sheet(renovAudit), 'Recibos');
  XLSX.writeFile(outWb, OUT);
  console.log('\nExcel:', OUT);

  await pool.end?.();
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

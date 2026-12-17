/**
 * Auditoría 11-8-26.xlsx + renovaciones recibos vs nube (solo lectura).
 * Recibos:
 *   001978 Cruz Elena Rivera — 5000 · 10 sem · 25% (CC-100)
 *   001980 Carlos Manuel Oviedo — 5000 · 12 sem · 30% (CC-215)
 * Tercera renov form/admin: ID 83 Livy (si aplica)
 *
 *   node src/scripts/auditar-form-11-8-26.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const XLSX = require('xlsx');
const { query, pool } = require('../config/db');
const { rangoDiaLocal } = require('../utils/fechasSql');
const { calcularCuotaYDistribucion } = require('../utils/finanzasNube');

const ROOT = path.join(__dirname, '../../..');
const FILE = path.join(ROOT, '11-8-26.xlsx');
const OUT = path.join(ROOT, 'Auditoria_cobros_11-8-26.xlsx');
const TOL = 1.01;
const DIA = '2026-08-11';
const TASA_MENSUAL = 0.1;

/** IDs form = liquidación renovación (no aplicar como cobro normal) */
const IDS_RENOV = new Set([100, 215, 83]);

const RECIBOS = [
  {
    recibo: '001978',
    codigo: 'CC-100',
    nombre: 'Cruz Elena Rivera Hernandez',
    monto: 5000,
    plazo_total: 10,
    pct_papel: 25,
    cedula: '161-270392-0000D',
  },
  {
    recibo: '001980',
    codigo: 'CC-215',
    nombre: 'Carlos Manuel Oviedo',
    monto: 5000,
    plazo_total: 12,
    pct_papel: 30,
    cedula: '001-181271-0062H',
  },
];

const money = (n) => Number(Number(n || 0).toFixed(2));
const norm = (s) =>
  String(s || '')
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim();

function splitPlazo(plazoTotal) {
  const n = Math.max(1, Math.floor(Number(plazoTotal) || 1));
  if (n < 4) return { plazo_total: n, plazo_base: n, semanas_prorroga: 0, meses: n / 4 };
  const meses = Math.floor(n / 4);
  const plazo_base = meses * 4;
  return { plazo_total: n, plazo_base, semanas_prorroga: n - plazo_base, meses };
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
           p.numero_recibo_fisico, p.renovacion_previa_id, p.dias_de_cobro,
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
    if (m) {
      keys.push(String(Number(m[1])), `CC-${Number(m[1])}`);
    }
    for (const k of keys) {
      const prev = byCodigo.get(k);
      if (!prev || (prev.estado !== 'Activo' && c.estado === 'Activo')) byCodigo.set(k, c);
    }
  }
  const resolve = (id) =>
    byCodigo.get(`CC-${Number(id)}`) || byCodigo.get(String(Number(id))) || null;

  const { inicio, fin } = rangoDiaLocal(DIA);
  const pagosYa = await query(
    `SELECT pg.prestamo_id, pg.monto_pagado, c.id AS codigo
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
      // Para renov: form suele traer liquidación = saldo; chequear pago≈saldo y saldo_form≈0
      const liqOk = Math.abs(p.pago - salNube) <= TOL;
      const sal0 = !Number.isFinite(p.saldo_form) || Math.abs(p.saldo_form) <= TOL;
      calza = liqOk && sal0;
      resultado = calza ? 'RENOV_LIQ_CALZA' : 'RENOV_LIQ_DESCUADRE';
      if (!calza) descuadres += 1;
      else calzan += 1;
    } else if (ya.length && Math.abs(yaMonto - p.pago) <= TOL) {
      calza = Number.isFinite(p.saldo_form) && Math.abs(p.saldo_form - salNube) <= TOL;
      resultado = calza ? 'YA_EN_NUBE_CALZA' : 'YA_EN_NUBE_DESCUADRE';
      if (calza) calzan += 1;
      else descuadres += 1;
    } else {
      calza = Number.isFinite(p.saldo_form) && Math.abs(p.saldo_form - post) <= TOL;
      resultado = calza ? 'CALZA_PRE_APLICAR' : 'DESCUADRE_SALDO';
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
        : money((Number.isFinite(p.saldo_form) ? p.saldo_form : 0) - post),
      pagos_nube_ese_dia: yaMonto,
      es_renov_form: esRenov ? 'SI' : 'NO',
      resultado,
      calza_saldo: calza,
      usuario: p.usuario,
      obs: p.obs,
    });
  }

  // Recibos renov
  const renovAudit = [];
  for (const r of RECIBOS) {
    const c = resolve(r.codigo.replace('CC-', '')) || byCodigo.get(r.codigo);
    const split = splitPlazo(r.plazo_total);
    // % papel manda: sem interes = pct/10*4; si papel 25% y 10 sem → base 8 + pro 2 OR use split from weeks
    // User model: % global on paper → total = mon*(1+pct/100); weeks: sem_int = pct/10*4, prorroga = plazo - sem_int
    const semInt = money((r.pct_papel / 10) * 4);
    const prorrogaEsp = money(r.plazo_total - semInt);
    const totalEsp = money(r.monto * (1 + r.pct_papel / 100));
    // Also check splitPlazo months model
    const calcSplit = calcularCuotaYDistribucion(r.monto, split.plazo_base, ['LUNES'], TASA_MENSUAL);

    let saldoAnt = null;
    let formLiq = form.find((f) => Number(f.id) === Number(String(r.codigo).replace(/\D/g, '')));
    if (c) {
      saldoAnt = money(c.saldo_pendiente);
    }
    // Already renovated with this receipt?
    const yaRecibo = await query(
      `SELECT p.id, p.estado, p.monto_desembolsado, p.monto_total_pagar, p.plazo_semanas,
              p.tasa_interes_aplicada, p.saldo_pendiente, c.id codigo
       FROM Prestamos p JOIN Clientes c ON c.id=p.cliente_id
       WHERE p.numero_recibo_fisico = ? AND p.deleted_at IS NULL LIMIT 1`,
      [r.recibo]
    );

    const efectivo = saldoAnt != null ? money(r.monto - saldoAnt) : null;
    const issues = [];
    if (!c) issues.push('activo no encontrado');
    else {
      if (c.estado !== 'Activo') issues.push(`estado ${c.estado}`);
      if (saldoAnt > r.monto + TOL) issues.push(`saldo ${saldoAnt} > monto recibo ${r.monto}`);
      if (formLiq && Math.abs(formLiq.pago - saldoAnt) > TOL)
        issues.push(`form liq ${formLiq.pago} != saldo nube ${saldoAnt}`);
      // pct vs plazo
      if (prorrogaEsp < -TOL) issues.push('plazo < sem interes del % papel');
      if (Math.abs(calcSplit.montoTotalPagar - totalEsp) > TOL && split.plazo_base !== semInt) {
        // note both models
      }
    }
    if (yaRecibo.length) issues.push('recibo YA existe en nube');

    renovAudit.push({
      recibo: r.recibo,
      codigo: r.codigo,
      nombre: r.nombre,
      monto_recibo: r.monto,
      plazo_papel: r.plazo_total,
      pct_papel: r.pct_papel,
      sem_interes_pct: semInt,
      prorroga_esp: prorrogaEsp,
      total_esp_papel: totalEsp,
      split_meses_base: split.plazo_base,
      split_prorroga: split.semanas_prorroga,
      total_si_split_meses: money(calcSplit.montoTotalPagar),
      tasa_si_split: calcSplit.tasaInteresAplicada,
      cliente_nube: c
        ? {
            nombre: c.nombre_completo,
            cedula: c.cedula,
            estado: c.estado,
            mon: money(c.monto_desembolsado),
            tot: money(c.monto_total_pagar),
            sal: saldoAnt,
            plazo: Number(c.plazo_semanas),
            tasa: c.tasa_interes_aplicada != null ? Number(c.tasa_interes_aplicada) : null,
            cobrador: c.cobrador || c.cobrador_email,
          }
        : null,
      form_liq: formLiq
        ? { pago: formLiq.pago, saldo_form: formLiq.saldo_form, usuario: formLiq.usuario }
        : null,
      efectivo_entregar: efectivo,
      ya_recibo_nube: yaRecibo[0] || null,
      listo: issues.length === 0,
      issues,
    });
  }

  // CC-83 Livy — ¿hay recibo o solo form?
  const livy = resolve(83);
  const formLivy = form.find((f) => f.id === 83);
  const livyInfo = {
    codigo: 'CC-83',
    en_form: !!formLivy,
    form: formLivy || null,
    nube: livy
      ? {
          nombre: livy.nombre_completo,
          estado: livy.estado,
          mon: money(livy.monto_desembolsado),
          tot: money(livy.monto_total_pagar),
          sal: money(livy.saldo_pendiente),
          plazo: Number(livy.plazo_semanas),
          tasa: livy.tasa_interes_aplicada != null ? Number(livy.tasa_interes_aplicada) : null,
          recibo: livy.numero_recibo_fisico,
        }
      : null,
    nota: 'Marcada renov en form (Juan); no hay foto de recibo en este lote (solo 001978 y 001980)',
  };

  const desList = detalle.filter((d) => !d.calza_saldo);
  const resumen = {
    dia: DIA,
    filas_pago: form.length,
    suma_pagos_form: money(sumPago),
    calzan,
    descuadres: desList.length,
    no_match: noMatch,
    renov_filas_form: renovSkip,
    pagos_ya_en_nube_ese_dia: pagosYa.length,
    suma_pagos_nube_ese_dia: sumYa,
    recibos_auditados: renovAudit.length,
    recibos_listos: renovAudit.filter((r) => r.listo).length,
    livy_cc83: livyInfo.nube,
  };

  const wbOut = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wbOut, XLSX.utils.json_to_sheet([resumen]), 'Resumen');
  XLSX.utils.book_append_sheet(wbOut, XLSX.utils.json_to_sheet(detalle), 'Detalle_form');
  XLSX.utils.book_append_sheet(
    wbOut,
    XLSX.utils.json_to_sheet(desList.length ? desList : [{ ok: 1, msg: 'Sin descuadres' }]),
    'Descuadres'
  );
  XLSX.utils.book_append_sheet(wbOut, XLSX.utils.json_to_sheet(renovAudit), 'Renov_recibos');
  XLSX.utils.book_append_sheet(wbOut, XLSX.utils.json_to_sheet([livyInfo]), 'CC83_Livy');
  XLSX.writeFile(wbOut, OUT);

  console.log(
    JSON.stringify(
      {
        resumen,
        descuadres: desList.map((d) => ({
          codigo: d.codigo,
          nombre: d.nombre_form,
          pago: d.pago_form,
          saldo_form: d.saldo_form,
          saldo_nube: d.saldo_nube_hoy,
          post: d.saldo_post_esperado,
          diff: d.diff,
          resultado: d.resultado,
          cobrador: d.cobrador,
        })),
        renov: renovAudit,
        livy: livyInfo,
      },
      null,
      2
    )
  );
  console.log('Excel:', OUT);
  await pool.end();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

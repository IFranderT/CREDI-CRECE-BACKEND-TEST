/**
 * Auditoría 17-8-26 SOLO Albaro / Cobrador 2.
 * Ignora Accner (Cobrador 1).
 * Renovación foto: 001999 Mayron José Palacios CC-239 — 10000 · 16 sem · 40% · con saldo.
 *
 *   node src/scripts/auditar-form-17-8-26-cobrador2.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const XLSX = require('xlsx');
const { query, pool } = require('../config/db');
const { rangoDiaLocal } = require('../utils/fechasSql');
const { calcularCuotaYDistribucion } = require('../utils/finanzasNube');

const ROOT = path.join(__dirname, '../../..');
const FILE = path.join(ROOT, '17-8-26.xlsx');
const OUT = path.join(ROOT, 'Auditoria_cobros_17-8-26_cobrador2.xlsx');
const TOL = 1.01;
const DIA = '2026-08-17';
const TASA_MENSUAL = 0.1;

const IDS_RENOV = new Set([239]);
const RECIBO = {
  recibo: '001999',
  codigo: 'CC-239',
  nombre: 'MAYRON JOSE PALACIOS',
  monto: 10000,
  plazo_papel: 16,
  pct_papel: 40,
};

const money = (n) => Number(Number(n || 0).toFixed(2));
const norm = (s) =>
  String(s || '')
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim();

function esAlbaro(usuario) {
  const u = norm(usuario);
  return u.includes('ALVARO') || u.includes('ALBARO') || u.includes('FLORES') || u.includes('COBRADOR 2');
}
function esAccner(usuario) {
  const u = norm(usuario);
  return u.includes('ACCNER') || u.includes('TURCIOS');
}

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

(async () => {
  const wb = XLSX.readFile(FILE, { raw: true, cellDates: true });
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: null, raw: true });
  const formAll = rows
    .map((r, i) => ({
      fila: i + 1,
      id: Number(r['ID del Cliente']),
      nombre: String(r['Nombre del Cliente'] || '').trim(),
      pago: money(r['Pago: '] ?? r['Pago:'] ?? 0),
      saldo_form: money(r['Saldo: '] ?? r['Saldo:'] ?? NaN),
      usuario: String(r.Usuario || '').trim(),
      obs: r.Observaciones || null,
      ts: r.Timestamp,
    }))
    .filter((p) => p.pago > 0);

  const formAccner = formAll.filter((p) => esAccner(p.usuario));
  const form = formAll.filter((p) => esAlbaro(p.usuario) && !esAccner(p.usuario));
  const formOtros = formAll.filter((p) => !esAlbaro(p.usuario) && !esAccner(p.usuario));

  const cloud = await query(`
    SELECT c.id AS codigo, c.nombre_completo, c.cedula, c.cobrador_id,
           u.email AS cobrador_email, u.nombre_completo AS cobrador,
           p.id AS prestamo_id, p.estado, p.saldo_pendiente, p.monto_total_pagar,
           p.monto_desembolsado, p.plazo_semanas, p.tasa_interes_aplicada,
           p.numero_recibo_fisico, p.renovacion_previa_id, p.fecha_desembolso,
           p.dias_de_cobro, p.cuota_semanal_base,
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
  const cob2 = 'COB-mq879qxc';
  const pagosYa = await query(
    `SELECT pg.id, pg.prestamo_id, pg.monto_pagado, pg.fecha_pago, pg.cobrador_id, pg.operador_id,
            pg.registrado_por_admin, c.id AS codigo, c.nombre_completo, p.estado
     FROM Pagos pg
     JOIN Prestamos p ON p.id = pg.prestamo_id
     JOIN Clientes c ON c.id = p.cliente_id
     WHERE pg.deleted_at IS NULL AND pg.fecha_pago >= ? AND pg.fecha_pago < ?
       AND (pg.cobrador_id = ? OR pg.operador_id = ? OR c.cobrador_id = ?)
     ORDER BY c.nombre_completo`,
    [inicio, fin, cob2, cob2, cob2]
  );

  const detalle = [];
  let calzan = 0;
  let descuadres = 0;
  let yaEnNube = 0;
  let pendientes = 0;
  let renovSkip = 0;
  let noMatch = 0;
  let cobrador1EnFormAlbaro = 0;

  for (const p of form) {
    const esRenov = IDS_RENOV.has(p.id);
    const match = resolve(p.id);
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
        calza: false,
        renov: esRenov,
      });
      continue;
    }

    const cobAsig = norm(match.cobrador || match.cobrador_email);
    const esC2 =
      cobAsig.includes('COBRADOR 2') ||
      match.cobrador_id === cob2 ||
      cobAsig.includes('ALVARO') ||
      cobAsig.includes('ALBARO');
    if (!esC2) cobrador1EnFormAlbaro += 1;

    const salNube = money(match.saldo_pendiente);
    const post = money(Math.max(0, salNube - p.pago));
    const ya = pagosYa.filter((x) => x.prestamo_id === match.prestamo_id || String(x.codigo).toUpperCase() === String(match.codigo).toUpperCase());
    const yaMonto = money(ya.reduce((s, x) => s + Number(x.monto_pagado || 0), 0));
    let calza = false;
    let resultado;

    if (esRenov) {
      renovSkip += 1;
      const liqOk = Math.abs(p.pago - salNube) <= TOL || (salNube <= TOL && Math.abs(yaMonto - p.pago) <= TOL);
      const sal0 = !Number.isFinite(p.saldo_form) || Math.abs(p.saldo_form) <= TOL;
      const cerrado = /pagado|renov/i.test(String(match.estado || ''));
      if (cerrado || ya.length) {
        calza = Math.abs(yaMonto - p.pago) <= TOL || (liqOk && sal0);
        resultado = calza ? 'RENOV_LIQ_YA_EN_NUBE' : 'RENOV_LIQ_DESCUADRE';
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
    } else if (ya.length) {
      yaEnNube += 1;
      calza = false;
      resultado = 'YA_EN_NUBE_MONTO_DIFF';
      descuadres += 1;
    } else {
      pendientes += 1;
      calza = Number.isFinite(p.saldo_form) && Math.abs(p.saldo_form - post) <= TOL;
      resultado = calza ? 'PENDIENTE_CALZA' : 'PENDIENTE_DESCUADRE';
      if (calza) calzan += 1;
      else descuadres += 1;
    }

    detalle.push({
      fila: p.fila,
      codigo: match.codigo,
      nombre_form: p.nombre,
      nombre_nube: match.nombre_completo,
      estado_nube: match.estado,
      cobrador: match.cobrador,
      cobrador_es_c2: esC2,
      pago_form: p.pago,
      saldo_form: p.saldo_form,
      saldo_nube: salNube,
      post_teorico: post,
      pago_nube_dia: yaMonto,
      n_pagos_nube: ya.length,
      resultado,
      calza,
      renov: esRenov,
    });
  }

  const idsForm = new Set(form.map((p) => Number(p.id)));
  const extraNube = pagosYa.filter((p) => {
    const m = String(p.codigo).match(/(\d+)/);
    const n = m ? Number(m[1]) : NaN;
    return !idsForm.has(n);
  });

  const mayronAll = await query(
    `SELECT p.id, p.estado, p.saldo_pendiente, p.monto_desembolsado, p.monto_total_pagar,
            p.plazo_semanas, p.tasa_interes_aplicada, p.numero_recibo_fisico,
            p.fecha_desembolso, p.renovacion_previa_id, p.dias_de_cobro, p.cuota_semanal_base
     FROM Prestamos p WHERE p.cliente_id = 'CC-239' AND p.deleted_at IS NULL
     ORDER BY p.fecha_desembolso, p.id`
  );
  const reciboExiste = await query(
    `SELECT id, cliente_id, estado, monto_desembolsado FROM Prestamos
     WHERE numero_recibo_fisico = ? AND deleted_at IS NULL`,
    [RECIBO.recibo]
  );
  const pagosMayron = await query(
    `SELECT pg.monto_pagado, pg.fecha_pago, pg.cobrador_id, u.nombre_completo AS cobrador
     FROM Pagos pg JOIN Prestamos p ON p.id = pg.prestamo_id
     LEFT JOIN Usuarios u ON u.id = pg.cobrador_id
     WHERE p.cliente_id = 'CC-239' AND pg.deleted_at IS NULL
       AND pg.fecha_pago >= ? AND pg.fecha_pago < ?`,
    [inicio, fin]
  );

  const viejo = mayronAll.find((p) => p.estado === 'Activo') || mayronAll[mayronAll.length - 1];
  const saldoViejo = money(viejo?.saldo_pendiente);
  const plan = planDesdePct(RECIBO.monto, RECIBO.pct_papel, RECIBO.plazo_papel);
  const dias = (() => {
    try {
      const d = viejo?.dias_de_cobro;
      if (Array.isArray(d)) return d;
      if (typeof d === 'string') return JSON.parse(d);
    } catch {
      /* */
    }
    return [15, 30];
  })();
  const calc = calcularCuotaYDistribucion(RECIBO.monto, plan.sem_interes, dias, TASA_MENSUAL);
  const formMayron = form.find((p) => p.id === 239);
  const liqForm = formMayron ? formMayron.pago : null;
  const efectivo = money(RECIBO.monto - (saldoViejo > TOL ? saldoViejo : 0));

  const descuadreRows = detalle.filter((d) => !d.calza);
  const yaCalzan = detalle.filter((d) => d.resultado === 'YA_EN_NUBE_CALZA');
  const yaDes = detalle.filter((d) => String(d.resultado).includes('DESCUADRE') || d.resultado === 'YA_EN_NUBE_MONTO_DIFF');

  const resumen = {
    dia: DIA,
    alcance: 'Solo Albaro / Cobrador 2. Accner Cobrador 1 ignorado.',
    form_albaro: {
      n: form.length,
      monto: money(form.reduce((s, p) => s + p.pago, 0)),
    },
    form_accner_ignorado: {
      n: formAccner.length,
      monto: money(formAccner.reduce((s, p) => s + p.pago, 0)),
    },
    form_otros: formOtros.map((p) => ({ usuario: p.usuario, nombre: p.nombre, pago: p.pago })),
    nube_c2_dia: {
      n: pagosYa.length,
      monto: money(pagosYa.reduce((s, p) => s + Number(p.monto_pagado), 0)),
    },
    calzan,
    descuadres,
    ya_en_nube: yaEnNube,
    pendientes_aplicar: pendientes,
    no_match: noMatch,
    filas_albaro_cliente_no_c2: cobrador1EnFormAlbaro,
    extra_nube_no_en_form: extraNube.map((p) => ({
      codigo: p.codigo,
      nombre: p.nombre_completo,
      monto: money(p.monto_pagado),
    })),
    renovacion: {
      recibo: RECIBO.recibo,
      codigo: RECIBO.codigo,
      nombre: RECIBO.nombre,
      monto: RECIBO.monto,
      pct: RECIBO.pct_papel,
      plazo_papel: RECIBO.plazo_papel,
      plan: `${plan.sem_interes}+${plan.prorroga}`,
      total: plan.total,
      cuota_papel: plan.cuota,
      cuota_calc: calc.cuotaSemanalBase,
      total_calc: calc.montoTotalPagar,
      tasa: calc.tasaInteresAplicada,
      dias_cobro: dias,
      prestamos_nube: mayronAll.map((p) => ({
        id: p.id,
        estado: p.estado,
        saldo: money(p.saldo_pendiente),
        desembolso: money(p.monto_desembolsado),
        total: money(p.monto_total_pagar),
        plazo: p.plazo_semanas,
        recibo: p.numero_recibo_fisico,
        fecha: p.fecha_desembolso,
      })),
      recibo_ya_existe: reciboExiste.length > 0,
      liq_form: liqForm,
      saldo_form: formMayron?.saldo_form,
      pagos_liq_dia: pagosMayron.map((p) => ({
        monto: money(p.monto_pagado),
        fecha: p.fecha_pago,
        cobrador: p.cobrador,
      })),
      saldo_viejo_ahora: saldoViejo,
      efectivo_si_saldo_cero: efectivo,
      accion:
        reciboExiste.length
          ? 'NADA — recibo 001999 ya en nube'
          : saldoViejo <= TOL
            ? 'CREAR préstamo nuevo 10000 (viejo ya liquidado en app). No volver a cobrar 2000.'
            : 'RENOVACIÓN COMPLETA: liquidar saldo + crear 10000',
    },
    descuadres_detalle: yaDes.concat(descuadreRows.filter((d) => !yaDes.includes(d))),
  };

  const outWb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(outWb, XLSX.utils.json_to_sheet(detalle), 'Albaro_vs_nube');
  XLSX.utils.book_append_sheet(
    outWb,
    XLSX.utils.json_to_sheet([
      { k: 'albaro_n', v: form.length },
      { k: 'albaro_monto', v: resumen.form_albaro.monto },
      { k: 'accner_ignorado_n', v: formAccner.length },
      { k: 'accner_ignorado_monto', v: resumen.form_accner_ignorado.monto },
      { k: 'nube_c2_n', v: pagosYa.length },
      { k: 'nube_c2_monto', v: resumen.nube_c2_dia.monto },
      { k: 'calzan', v: calzan },
      { k: 'descuadres', v: descuadres },
      { k: 'ya_en_nube', v: yaEnNube },
      { k: 'pendientes', v: pendientes },
    ]),
    'Resumen'
  );
  XLSX.writeFile(outWb, OUT);

  console.log(JSON.stringify(resumen, null, 2));
  console.log('\n=== DETALLE ALBARO ===');
  for (const d of detalle) {
    const mark = d.calza ? 'OK' : '!!';
    console.log(
      `${mark} ${d.codigo} ${d.nombre_form} pago=${d.pago_form} formSaldo=${d.saldo_form} nube=${d.saldo_nube} diaNube=${d.pago_nube_dia} ${d.resultado} cob=${d.cobrador}`
    );
  }
  await pool.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

/**
 * Auditoría 10-8-26.xlsx vs nube (solo lectura).
 * Renovaciones del día (no aplicar fila form como cobro normal): 99, 222.
 *
 *   node src/scripts/auditar-form-10-8-26.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const XLSX = require('xlsx');
const { query, pool } = require('../config/db');
const { rangoDiaLocal } = require('../utils/fechasSql');

const FILE = path.join(__dirname, '../../../10-8-26.xlsx');
const OUT = path.join(__dirname, '../../../Auditoria_cobros_10-8-26.xlsx');
const TOL = 1.01;
const DIA = '2026-08-10';
/** IDs del form = liquidación por renovación (no se resta como cobro al saldo del viejo vía form) */
const IDS_RENOV = new Set([99, 222]);

const money = (n) => Number(Number(n || 0).toFixed(2));
const norm = (s) =>
  String(s || '')
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim();

function pickId(r) {
  return r['ID del Cliente'] ?? r['ID del cliente'] ?? r.ID ?? null;
}

async function main() {
  const wb = XLSX.readFile(FILE, { raw: true, cellDates: true });
  const sheetName =
    wb.SheetNames.find((n) => /respuesta|formulario|hoja/i.test(n)) || wb.SheetNames[0];
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[sheetName], { defval: null, raw: true });

  const pagosForm = rows
    .map((r, i) => ({
      i: i + 1,
      nombre: String(r['Nombre del Cliente'] || '').trim(),
      pago: money(r['Pago: '] ?? r['Pago:'] ?? r.Pago ?? 0),
      saldo_form: money(r['Saldo: '] ?? r['Saldo:'] ?? r.Saldo ?? NaN),
      usuario: String(r.Usuario || '').trim(),
      id_form: pickId(r),
      obs: r.Observaciones || null,
    }))
    .filter((p) => p.pago > 0);

  const cloud = await query(`
    SELECT c.id AS codigo, c.nombre_completo,
           p.id AS prestamo_id, p.saldo_pendiente, p.monto_total_pagar,
           p.monto_desembolsado, p.estado, p.fecha_desembolso, p.renovacion_previa_id
    FROM Prestamos p
    JOIN Clientes c ON c.id = p.cliente_id AND c.deleted_at IS NULL
    WHERE p.deleted_at IS NULL
      AND p.estado IN ('Activo', 'Pagado', 'Cerrado por Renovación')
  `);

  const byCodigo = new Map();
  const push = (key, row) => {
    const prev = byCodigo.get(key);
    if (!prev || (prev.estado !== 'Activo' && row.estado === 'Activo')) byCodigo.set(key, row);
  };
  for (const c of cloud) {
    push(String(c.codigo).toUpperCase(), c);
    const m = String(c.codigo).match(/(\d+)/);
    if (m) {
      push(String(Number(m[1])), c);
      push(`CC-${Number(m[1])}`, c);
    }
  }

  const resolve = (id) => {
    const keys = [
      String(id).toUpperCase(),
      String(Number(id)),
      `CC-${Number(id)}`,
      `CC-${id}`,
    ];
    for (const k of keys) if (byCodigo.has(k)) return byCodigo.get(k);
    return null;
  };

  const { inicio, fin } = rangoDiaLocal(DIA);
  const pagosYa = await query(
    `SELECT pg.id, pg.prestamo_id, pg.monto_pagado, c.id AS codigo, c.nombre_completo
     FROM Pagos pg
     JOIN Prestamos p ON p.id = pg.prestamo_id
     JOIN Clientes c ON c.id = p.cliente_id
     WHERE pg.deleted_at IS NULL AND pg.fecha_pago >= ? AND pg.fecha_pago < ?`,
    [inicio, fin]
  );

  const detalle = [];
  let calzan = 0;
  let descuadres = 0;
  let noMatch = 0;
  let renovSkip = 0;
  let yaAplicados = 0;
  let sumPago = 0;

  for (const p of pagosForm) {
    const idNum = Number(p.id_form);
    const esRenov = IDS_RENOV.has(idNum);
    const match = resolve(p.id_form);
    sumPago += money(p.pago);

    if (!match) {
      noMatch += 1;
      detalle.push({
        fila: p.i,
        codigo: idNum ? `CC-${idNum}` : null,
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
    const postEsperado = money(Math.max(0, salNube - p.pago));
    const salForm = Number.isFinite(p.saldo_form) ? money(p.saldo_form) : null;
    const diff = salForm != null ? money(salForm - postEsperado) : null;

    // Si ya hay pago ese día del mismo monto en este préstamo, comparar form vs nube post-pago
    const ya = pagosYa.filter((x) => x.prestamo_id === match.prestamo_id);
    const yaMonto = money(ya.reduce((s, x) => s + Number(x.monto_pagado || 0), 0));
    if (ya.length) yaAplicados += 1;

    let resultado;
    let calza = false;

    if (esRenov) {
      renovSkip += 1;
      // Fila renov: form trae liquidación del viejo; no exigimos nube−pago=form
      resultado = 'RENOV_NO_APLICAR_FILA';
      calza = true; // no cuenta como descuadre de cobro
      calzan += 1;
    } else if (ya.length && Math.abs(yaMonto - p.pago) <= TOL) {
      // Ya aplicado: form saldo vs nube actual
      calza = salForm != null && Math.abs(salForm - salNube) <= TOL;
      resultado = calza ? 'YA_EN_NUBE_CALZA' : 'YA_EN_NUBE_DESCUADRE_SALDO';
      if (calza) calzan += 1;
      else descuadres += 1;
    } else {
      calza = salForm != null && Math.abs(diff) <= TOL;
      resultado = calza ? 'CALZA_PRE_APLICAR' : 'DESCUADRE_SALDO';
      if (calza) calzan += 1;
      else descuadres += 1;
    }

    detalle.push({
      fila: p.i,
      codigo: match.codigo,
      nombre_form: p.nombre,
      nombre_nube: match.nombre_completo,
      estado_nube: match.estado,
      mon_nube: money(match.monto_desembolsado),
      tot_nube: money(match.monto_total_pagar),
      pago_form: p.pago,
      saldo_form: salForm,
      saldo_nube_hoy: salNube,
      saldo_post_esperado: esRenov ? null : postEsperado,
      diff_form_vs_post: esRenov ? null : diff,
      pagos_nube_ese_dia: yaMonto,
      es_renov_form: esRenov ? 'SI' : 'NO',
      resultado,
      calza_saldo: calza,
      usuario: p.usuario,
      obs: p.obs,
    });
  }

  const desList = detalle.filter((d) => !d.calza_saldo && d.resultado !== 'RENOV_NO_APLICAR_FILA');
  const resumen = {
    dia: DIA,
    filas_pago: pagosForm.length,
    suma_pagos_form: money(sumPago),
    calzan,
    descuadres,
    no_match: noMatch,
    renov_skip: renovSkip,
    ya_pagos_en_nube_ese_dia: pagosYa.length,
    ya_filas_con_pago_nube: yaAplicados,
    ids_renov: [...IDS_RENOV],
    joharsys:
      detalle.find((d) => d.codigo === 'CC-235' || String(d.codigo) === 'CC-235') || null,
  };

  const wbOut = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wbOut, XLSX.utils.json_to_sheet([resumen]), 'Resumen');
  XLSX.utils.book_append_sheet(wbOut, XLSX.utils.json_to_sheet(detalle), 'Detalle');
  XLSX.utils.book_append_sheet(
    wbOut,
    XLSX.utils.json_to_sheet(desList.length ? desList : [{ ok: 1, msg: 'Sin descuadres' }]),
    'Descuadres'
  );
  XLSX.writeFile(wbOut, OUT);

  console.log(JSON.stringify({ resumen, descuadres: desList }, null, 2));
  console.log('Excel:', OUT);
  await pool.end();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

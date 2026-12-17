/**
 * Compara saldos del form 26-8-26 vs nube (después de los cobros del día).
 *   node src/scripts/comparar-saldos-form-26-8-26.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const XLSX = require('xlsx');
const { query, pool } = require('../config/db');
const { rangoDiaLocal } = require('../utils/fechasSql');

const FILE = path.join(__dirname, '../../../26-8-26.xlsx');
const OUT = path.join(__dirname, '../../../Comparacion_saldos_26-8-26.xlsx');
const DIA = '2026-08-26';
const TOL = 1.01;

const money = (n) => Number(Number(n || 0).toFixed(2));
const norm = (s) =>
  String(s || '')
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim();

function esAlvaro(u) {
  const s = norm(u);
  return s.includes('ALVARO') || s.includes('ALBARO') || s.includes('COBRADOR 2');
}
function esAccner(u) {
  const s = norm(u);
  return s.includes('ACCNER') || s.includes('TURCIOS') || s.includes('VIELKA') || s.includes('COBRADOR 1');
}
function parseRenov(txt) {
  const s = String(txt || '').trim();
  if (!s || !/monto|renov|interes|plazo/i.test(s)) return null;
  return s;
}

(async () => {
  const wb = XLSX.readFile(FILE, { raw: true, cellDates: true });
  const sheet = wb.Sheets[wb.SheetNames[0]];
  const form = XLSX.utils
    .sheet_to_json(sheet, { defval: null, raw: true })
    .map((r, i) => ({
      fila: i + 2,
      id: Number(r['ID del Cliente']),
      nombre: String(r['Nombre del Cliente'] || '').trim(),
      pago: money(r['Pago: '] ?? r['Pago:'] ?? 0),
      saldo_form: money(r['Saldo: '] ?? r['Saldo:'] ?? NaN),
      cobrador: esAccner(r.Usuario) ? 'Vielka' : esAlvaro(r.Usuario) ? 'Alvaro' : String(r.Usuario || '?'),
      renov: parseRenov(r['Datos Renovacion'] || r.Observaciones),
    }))
    .filter((p) => Number.isFinite(p.id) && p.id > 0 && p.pago > 0);

  const cloud = await query(
    `SELECT c.id AS codigo, c.nombre_completo, u.nombre_completo AS cobrador,
            p.id AS prestamo_id, p.estado, p.saldo_pendiente, p.monto_desembolsado,
            p.monto_total_pagar, p.renovacion_previa_id, p.fecha_desembolso
     FROM Prestamos p
     JOIN Clientes c ON c.id = p.cliente_id AND c.deleted_at IS NULL
     LEFT JOIN Usuarios u ON u.id = c.cobrador_id
     WHERE p.deleted_at IS NULL AND p.estado = 'Activo'`
  );
  const byCodigo = new Map();
  for (const c of cloud) {
    const m = String(c.codigo).match(/(\d+)/);
    if (m) {
      byCodigo.set(String(Number(m[1])), c);
      byCodigo.set(`CC-${Number(m[1])}`, c);
    }
  }

  const { inicio, fin } = rangoDiaLocal(DIA);
  const pagosDia = await query(
    `SELECT c.id AS codigo, pg.monto_pagado, pg.tipo_cobro
     FROM Pagos pg
     JOIN Prestamos p ON p.id = pg.prestamo_id
     JOIN Clientes c ON c.id = p.cliente_id
     WHERE pg.deleted_at IS NULL AND pg.fecha_pago >= ? AND pg.fecha_pago < ?`,
    [inicio, fin]
  );
  const pagosMap = new Map();
  for (const p of pagosDia) {
    if (!pagosMap.has(p.codigo)) pagosMap.set(p.codigo, []);
    pagosMap.get(p.codigo).push(p);
  }

  const detalle = [];
  for (const p of form) {
    const codigo = `CC-${p.id}`;
    const match = byCodigo.get(codigo) || byCodigo.get(String(p.id));
    const ya = match ? pagosMap.get(String(match.codigo)) || [] : [];
    const pagoNube = money(ya.reduce((s, x) => s + Number(x.monto_pagado), 0));
    const saldoNube = match ? money(match.saldo_pendiente) : null;
    const esRenov = !!p.renov || (match && match.renovacion_previa_id && Number.isFinite(p.saldo_form) && p.saldo_form === 0);

    let estado;
    let diff = null;
    if (!match) {
      estado = 'NO_MATCH';
    } else if (!Number.isFinite(p.saldo_form)) {
      estado = 'SIN_SALDO_FORM';
    } else if (esRenov && p.saldo_form === 0) {
      // Renovación: form saldo 0 = liquidó el viejo; nube muestra saldo del crédito NUEVO
      const okNuevo = match.renovacion_previa_id && saldoNube > TOL;
      estado = okNuevo ? 'RENOV_OK (saldo form=0, nube=nuevo crédito)' : 'RENOV_REVISAR';
      diff = money(saldoNube - p.saldo_form);
    } else {
      diff = money(saldoNube - p.saldo_form);
      if (Math.abs(diff) <= TOL) estado = 'CALZA';
      else if (diff > TOL) estado = 'NUBE_MAYOR';
      else estado = 'FORM_MAYOR';
    }

    detalle.push({
      codigo,
      nombre_form: p.nombre,
      nombre_nube: match?.nombre_completo || null,
      cobrador: p.cobrador,
      pago_form: p.pago,
      pago_nube: pagoNube,
      saldo_form: p.saldo_form,
      saldo_nube: saldoNube,
      diff_nube_menos_form: diff,
      renov: !!p.renov,
      renov_raw: p.renov || null,
      estado,
    });
  }

  const calzan = detalle.filter((d) => d.estado === 'CALZA' || d.estado.startsWith('RENOV_OK'));
  const descuadres = detalle.filter(
    (d) => d.estado === 'NUBE_MAYOR' || d.estado === 'FORM_MAYOR' || d.estado === 'RENOV_REVISAR' || d.estado === 'NO_MATCH'
  );

  const resumen = {
    dia: DIA,
    filas: form.length,
    calzan: calzan.length,
    descuadres: descuadres.length,
    suma_abs_diff_descuadres: money(
      descuadres.reduce((s, d) => s + Math.abs(Number(d.diff_nube_menos_form) || 0), 0)
    ),
    veredicto: descuadres.length === 0 ? 'TODOS LOS SALDOS CALZAN' : `${descuadres.length} DESCUADRES`,
  };

  const outWb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(outWb, XLSX.utils.json_to_sheet([resumen]), 'Resumen');
  XLSX.utils.book_append_sheet(outWb, XLSX.utils.json_to_sheet(detalle), 'Saldos');
  XLSX.utils.book_append_sheet(
    outWb,
    XLSX.utils.json_to_sheet(descuadres.length ? descuadres : [{ info: 'ninguno' }]),
    'Descuadres'
  );
  XLSX.writeFile(outWb, OUT);

  console.log(
    JSON.stringify(
      {
        resumen,
        descuadres,
        muestra_calzan: calzan.slice(0, 5),
        excel: OUT,
      },
      null,
      2
    )
  );
  await pool.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

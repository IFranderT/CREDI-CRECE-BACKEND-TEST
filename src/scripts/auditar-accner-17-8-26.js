/**
 * Auditoría 17-8-26 filas Accner vs nube (solo lectura).
 * Separa clientes de Cobrador 2 vs Vielka.
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const XLSX = require('xlsx');
const { query, pool } = require('../config/db');
const { rangoDiaLocal } = require('../utils/fechasSql');

const FILE = path.join(__dirname, '../../../17-8-26.xlsx');
const TOL = 1.01;
const DIA = '2026-08-17';
const COB2 = 'COB-mq879qxc';
const money = (n) => Number(Number(n || 0).toFixed(2));
const norm = (s) =>
  String(s || '')
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim();

function esAccner(usuario) {
  const u = norm(usuario);
  return u.includes('ACCNER') || u.includes('TURCIOS');
}

(async () => {
  const wb = XLSX.readFile(FILE, { raw: true, cellDates: true });
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: null, raw: true });
  const form = rows
    .map((r, i) => ({
      fila: i + 1,
      id: Number(r['ID del Cliente']),
      nombre: String(r['Nombre del Cliente'] || '').trim(),
      pago: money(r['Pago: '] ?? r['Pago:'] ?? 0),
      saldo_form: money(r['Saldo: '] ?? r['Saldo:'] ?? NaN),
      usuario: String(r.Usuario || '').trim(),
      ts: r.Timestamp,
    }))
    .filter((p) => p.pago > 0 && esAccner(p.usuario));

  const cloud = await query(`
    SELECT c.id AS codigo, c.nombre_completo, c.cobrador_id,
           u.nombre_completo AS cobrador, p.id AS prestamo_id, p.estado,
           p.saldo_pendiente, p.monto_desembolsado, p.monto_total_pagar
    FROM Prestamos p
    JOIN Clientes c ON c.id = p.cliente_id AND c.deleted_at IS NULL
    LEFT JOIN Usuarios u ON u.id = c.cobrador_id
    WHERE p.deleted_at IS NULL AND p.estado IN ('Activo','Pagado','Cerrado por Renovación')
  `);
  const byCodigo = new Map();
  for (const c of cloud) {
    const m = String(c.codigo).match(/(\d+)/);
    const keys = [String(c.codigo).toUpperCase()];
    if (m) keys.push(String(Number(m[1])), `CC-${Number(m[1])}`);
    for (const k of keys) {
      const prev = byCodigo.get(k);
      if (!prev || (prev.estado !== 'Activo' && c.estado === 'Activo')) byCodigo.set(k, c);
    }
  }
  const resolve = (id) =>
    byCodigo.get(`CC-${Number(id)}`) || byCodigo.get(String(Number(id))) || null;

  const { inicio, fin } = rangoDiaLocal(DIA);
  const pagosDia = await query(
    `SELECT pg.prestamo_id, pg.monto_pagado, pg.cobrador_id, pg.operador_id,
            c.id AS codigo, u.nombre_completo AS cobrador_pago
     FROM Pagos pg
     JOIN Prestamos p ON p.id = pg.prestamo_id
     JOIN Clientes c ON c.id = p.cliente_id
     LEFT JOIN Usuarios u ON u.id = pg.cobrador_id
     WHERE pg.deleted_at IS NULL AND pg.fecha_pago >= ? AND pg.fecha_pago < ?`,
    [inicio, fin]
  );

  const detalle = [];
  for (const p of form) {
    const match = resolve(p.id);
    if (!match) {
      detalle.push({
        fila: p.fila,
        codigo: `CC-${p.id}`,
        nombre_form: p.nombre,
        pago: p.pago,
        saldo_form: p.saldo_form,
        resultado: 'NO_MATCH',
        calza: false,
        es_c2: false,
      });
      continue;
    }
    const esC2 = match.cobrador_id === COB2 || /COBRADOR 2/i.test(match.cobrador || '');
    const ya = pagosDia.filter(
      (x) => x.prestamo_id === match.prestamo_id || String(x.codigo) === String(match.codigo)
    );
    const yaMonto = money(ya.reduce((s, x) => s + Number(x.monto_pagado || 0), 0));
    const salNube = money(match.saldo_pendiente);
    const post = money(Math.max(0, salNube - p.pago));
    let resultado;
    let calza = false;
    if (ya.length && Math.abs(yaMonto - p.pago) <= TOL) {
      calza = Number.isFinite(p.saldo_form) && Math.abs(p.saldo_form - salNube) <= TOL;
      resultado = calza ? 'YA_EN_NUBE_CALZA' : 'YA_EN_NUBE_DESCUADRE';
    } else if (ya.length) {
      resultado = 'YA_EN_NUBE_MONTO_DIFF';
    } else {
      calza = Number.isFinite(p.saldo_form) && Math.abs(p.saldo_form - post) <= TOL;
      resultado = calza ? 'PENDIENTE_CALZA' : 'PENDIENTE_DESCUADRE';
    }
    detalle.push({
      fila: p.fila,
      codigo: match.codigo,
      nombre_form: p.nombre,
      nombre_nube: match.nombre_completo,
      cobrador: match.cobrador,
      cobrador_id: match.cobrador_id,
      es_c2: esC2,
      estado: match.estado,
      pago: p.pago,
      saldo_form: p.saldo_form,
      saldo_nube: salNube,
      post_teorico: post,
      pago_nube_dia: yaMonto,
      n_pagos_dia: ya.length,
      resultado,
      calza,
    });
  }

  const c2 = detalle.filter((d) => d.es_c2);
  const c1 = detalle.filter((d) => !d.es_c2 && d.resultado !== 'NO_MATCH');
  const noMatch = detalle.filter((d) => d.resultado === 'NO_MATCH');
  const sum = (arr, k) => money(arr.reduce((s, x) => s + (Number(x[k]) || 0), 0));

  const resumen = {
    accner_filas: form.length,
    accner_monto: sum(form, 'pago'),
    c2: { n: c2.length, monto: sum(c2, 'pago'), calzan: c2.filter((d) => d.calza).length, no: c2.filter((d) => !d.calza) },
    c1_vielka: { n: c1.length, monto: sum(c1, 'pago'), calzan: c1.filter((d) => d.calza).length, no: c1.filter((d) => !d.calza) },
    no_match: noMatch,
  };
  console.log(JSON.stringify(resumen, null, 2));
  console.log('\n=== ACCNER × COBRADOR 2 ===');
  for (const d of c2) {
    console.log(`${d.calza ? 'OK' : '!!'} ${d.codigo} ${d.nombre_form} pago=${d.pago} form=${d.saldo_form} nube=${d.saldo_nube} post=${d.post_teorico} dia=${d.pago_nube_dia} ${d.resultado}`);
  }
  console.log('\n=== ACCNER × VIELKA (C1) ===');
  for (const d of c1) {
    console.log(`${d.calza ? 'OK' : '!!'} ${d.codigo} ${d.nombre_form} pago=${d.pago} form=${d.saldo_form} nube=${d.saldo_nube} post=${d.post_teorico} dia=${d.pago_nube_dia} ${d.resultado}`);
  }
  await pool.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

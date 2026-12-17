/**
 * Solo auditoría: formulario 19-8-26.xlsx vs saldos/pagos en TiDB.
 *   node src/scripts/auditar-form-19-8-26.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const XLSX = require('xlsx');
const { query, pool } = require('../config/db');
const { rangoDiaLocal } = require('../utils/fechasSql');

const FILE = path.join(__dirname, '../../../19-8-26.xlsx');
const OUT = path.join(__dirname, '../../../Auditoria_cobros_19-8-26.xlsx');
const DIA = '2026-08-19';
const TOL = 1.01;

const money = (n) => Number(Number(n || 0).toFixed(2));
const norm = (s) =>
  String(s || '')
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim();

function esAlbaro(u) {
  const s = norm(u);
  return s.includes('ALVARO') || s.includes('ALBARO') || s.includes('FLORES') || s.includes('COBRADOR 2');
}
function esAccner(u) {
  const s = norm(u);
  return s.includes('ACCNER') || s.includes('TURCIOS') || s.includes('VIELKA') || s.includes('COBRADOR 1');
}

(async () => {
  const wb = XLSX.readFile(FILE, { raw: true, cellDates: true });
  const sheet = wb.Sheets[wb.SheetNames[0]];
  const raw = XLSX.utils.sheet_to_json(sheet, { defval: null, raw: true });
  const form = raw.map((r, i) => ({
    fila: i + 1,
    id: Number(r['ID del Cliente']),
    nombre: String(r['Nombre del Cliente'] || '').trim(),
    pago: money(r['Pago: '] ?? r['Pago:'] ?? 0),
    saldo_form: money(r['Saldo: '] ?? r['Saldo:'] ?? NaN),
    usuario: String(r.Usuario || '').trim(),
    obs: r.Observaciones || null,
    ts: r.Timestamp,
  }));
  const pagosForm = form.filter((p) => p.pago > 0);

  const cloud = await query(`
    SELECT c.id AS codigo, c.nombre_completo, c.cedula, c.cobrador_id,
           u.nombre_completo AS cobrador, p.id AS prestamo_id, p.estado,
           p.saldo_pendiente, p.monto_desembolsado, p.monto_total_pagar,
           p.plazo_semanas, p.tasa_interes_aplicada, p.cuota_semanal_base,
           p.numero_recibo_fisico, p.fecha_desembolso
    FROM Prestamos p
    JOIN Clientes c ON c.id = p.cliente_id AND c.deleted_at IS NULL
    LEFT JOIN Usuarios u ON u.id = c.cobrador_id
    WHERE p.deleted_at IS NULL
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
  const pagosDia = await query(
    `SELECT pg.monto_pagado, c.id AS codigo, c.nombre_completo, pg.cobrador_id,
            u.nombre_completo AS cobrador, p.estado, p.saldo_pendiente
     FROM Pagos pg
     JOIN Prestamos p ON p.id = pg.prestamo_id
     JOIN Clientes c ON c.id = p.cliente_id
     LEFT JOIN Usuarios u ON u.id = pg.cobrador_id
     WHERE pg.deleted_at IS NULL AND pg.fecha_pago >= ? AND pg.fecha_pago < ?
     ORDER BY c.nombre_completo`,
    [inicio, fin]
  );

  const detalle = [];
  for (const p of pagosForm) {
    const match = Number.isFinite(p.id) ? resolve(p.id) : null;
    const cobradorForm = esAccner(p.usuario)
      ? 'Accner/C1'
      : esAlbaro(p.usuario)
        ? 'Albaro/C2'
        : p.usuario || '?';
    if (!match) {
      detalle.push({
        fila: p.fila,
        codigo: Number.isFinite(p.id) ? `CC-${p.id}` : null,
        nombre_form: p.nombre,
        cobrador_form: cobradorForm,
        pago: p.pago,
        saldo_form: p.saldo_form,
        resultado: 'NO_MATCH',
        calza: false,
      });
      continue;
    }
    const salNube = money(match.saldo_pendiente);
    const post = money(Math.max(0, salNube - p.pago));
    const ya = pagosDia.filter((x) => String(x.codigo) === String(match.codigo));
    const yaMonto = money(ya.reduce((s, x) => s + Number(x.monto_pagado || 0), 0));
    let calza = false;
    let resultado;
    // Si el pago ya está en nube, el saldo_form debe == saldo_nube actual
    // Si aún no está, saldo_form debe == saldo_nube - pago
    if (ya.length && Math.abs(yaMonto - p.pago) <= TOL) {
      calza = Number.isFinite(p.saldo_form) && Math.abs(p.saldo_form - salNube) <= TOL;
      resultado = calza ? 'YA_EN_NUBE_CALZA' : 'YA_EN_NUBE_DESCUADRE';
    } else if (ya.length) {
      calza = Number.isFinite(p.saldo_form) && Math.abs(p.saldo_form - salNube) <= TOL;
      resultado = calza ? 'YA_EN_NUBE_MONTO_DIFF_SALDO_OK' : 'YA_EN_NUBE_MONTO_DIFF';
    } else {
      calza = Number.isFinite(p.saldo_form) && Math.abs(p.saldo_form - post) <= TOL;
      resultado = calza ? 'PENDIENTE_CALZA' : 'PENDIENTE_DESCUADRE';
    }
    detalle.push({
      fila: p.fila,
      codigo: match.codigo,
      nombre_form: p.nombre,
      nombre_nube: match.nombre_completo,
      cobrador_form: cobradorForm,
      cobrador_nube: match.cobrador,
      estado: match.estado,
      pago: p.pago,
      saldo_form: p.saldo_form,
      saldo_nube: salNube,
      post_teorico: post,
      pago_nube_dia: yaMonto,
      diff_vs_nube: money((p.saldo_form || 0) - salNube),
      diff_vs_post: money((p.saldo_form || 0) - post),
      resultado,
      calza,
    });
  }

  const pack = (arr) => ({
    n: arr.length,
    monto: money(arr.reduce((s, x) => s + x.pago, 0)),
    calzan: arr.filter((x) => x.calza).length,
    descuadres: arr.filter((x) => !x.calza),
  });

  const c1 = detalle.filter((d) => d.cobrador_form === 'Accner/C1');
  const c2 = detalle.filter((d) => d.cobrador_form === 'Albaro/C2');
  const otros = detalle.filter((d) => d.cobrador_form !== 'Accner/C1' && d.cobrador_form !== 'Albaro/C2');

  const resumen = {
    dia: DIA,
    archivo: FILE,
    filas_form: form.length,
    pagos_con_monto: pagosForm.length,
    usuarios: [...new Set(pagosForm.map((p) => p.usuario))],
    pagos_ya_en_nube_dia: {
      n: pagosDia.length,
      monto: money(pagosDia.reduce((s, x) => s + Number(x.monto_pagado || 0), 0)),
    },
    por_cobrador: {
      cobrador1: pack(c1),
      cobrador2: pack(c2),
      otros: pack(otros),
    },
    total: pack(detalle),
  };

  const outWb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(outWb, XLSX.utils.json_to_sheet(detalle), 'Detalle');
  XLSX.utils.book_append_sheet(
    outWb,
    XLSX.utils.json_to_sheet([
      { concepto: 'dia', valor: DIA },
      { concepto: 'pagos_form', valor: pagosForm.length },
      { concepto: 'calzan', valor: detalle.filter((d) => d.calza).length },
      { concepto: 'descuadres', valor: detalle.filter((d) => !d.calza).length },
      { concepto: 'monto_form', valor: resumen.total.monto },
      { concepto: 'monto_nube_dia', valor: resumen.pagos_ya_en_nube_dia.monto },
    ]),
    'Resumen'
  );
  XLSX.writeFile(outWb, OUT);

  console.log(JSON.stringify({ resumen, descuadres: detalle.filter((d) => !d.calza), out: OUT }, null, 2));
  await pool.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

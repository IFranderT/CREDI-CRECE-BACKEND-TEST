/**
 * Aplica cobros Accner 17-ago-2026 (Cobrador 1 / Vielka).
 * Omite descuadres: CC-115 María Corea, CC-109 Magdiel Calero.
 *
 *   node src/scripts/aplicar-form-17-8-26-accner.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const XLSX = require('xlsx');
const { v4: uuidv4 } = require('uuid');
const { getConnection, pool, query } = require('../config/db');
const { actualizarPrestamoTrasCobro } = require('../utils/registrarPagoNube');
const { bumpCarteraVersion } = require('../utils/carteraVersion');
const { rangoDiaLocal } = require('../utils/fechasSql');

const FILE = path.join(__dirname, '../../../17-8-26.xlsx');
const DIA = '2026-08-17';
const FECHA_PAGO = '2026-08-17 12:00:00';
const TOL = 1.01;
const SKIP = new Set([115, 109]);
const COB1 = 'COB-mq879bqw';

const money = (n) => Number(Number(n || 0).toFixed(2));
const norm = (s) =>
  String(s || '')
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim();
const esAccner = (u) => {
  const s = norm(u);
  return s.includes('ACCNER') || s.includes('TURCIOS');
};

(async () => {
  const wb = XLSX.readFile(FILE, { raw: true, cellDates: true });
  const form = XLSX.utils
    .sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: null, raw: true })
    .map((r, i) => ({
      i: i + 1,
      id: Number(r['ID del Cliente']),
      nombre: String(r['Nombre del Cliente'] || '').trim(),
      pago: money(r['Pago: '] ?? r['Pago:'] ?? 0),
      saldo_form: money(r['Saldo: '] ?? r['Saldo:'] ?? NaN),
      usuario: String(r.Usuario || '').trim(),
    }))
    .filter((p) => p.pago > 0 && esAccner(p.usuario));

  const cloud = await query(`
    SELECT c.id AS codigo, c.nombre_completo, c.cobrador_id,
           p.id AS prestamo_id, p.saldo_pendiente, p.estado
    FROM Prestamos p
    JOIN Clientes c ON c.id = p.cliente_id AND c.deleted_at IS NULL
    WHERE p.deleted_at IS NULL AND p.estado = 'Activo'
  `);
  const byCodigo = new Map();
  for (const c of cloud) {
    const m = String(c.codigo).match(/(\d+)/);
    if (m) {
      byCodigo.set(String(Number(m[1])), c);
      byCodigo.set(`CC-${Number(m[1])}`, c);
    }
    byCodigo.set(String(c.codigo).toUpperCase(), c);
  }

  const { inicio, fin } = rangoDiaLocal(DIA);
  const yaPagos = await query(
    `SELECT prestamo_id FROM Pagos
     WHERE deleted_at IS NULL AND fecha_pago >= ? AND fecha_pago < ?`,
    [inicio, fin]
  );
  const yaSet = new Set(yaPagos.map((r) => r.prestamo_id));

  const plan = [];
  const omitidos = [];
  for (const p of form) {
    if (SKIP.has(p.id)) {
      omitidos.push({ codigo: `CC-${p.id}`, nombre: p.nombre, pago: p.pago, motivo: 'descuadre_saldo' });
      continue;
    }
    const c = byCodigo.get(`CC-${p.id}`) || byCodigo.get(String(p.id));
    if (!c) {
      omitidos.push({ codigo: `CC-${p.id}`, nombre: p.nombre, pago: p.pago, motivo: 'sin_activo' });
      continue;
    }
    const saldoAntes = money(c.saldo_pendiente);
    const post = money(saldoAntes - p.pago);
    if (p.pago > saldoAntes + 0.01) {
      omitidos.push({ codigo: c.codigo, nombre: p.nombre, pago: p.pago, motivo: `pago>saldo ${saldoAntes}` });
      continue;
    }
    if (Number.isFinite(p.saldo_form) && Math.abs(p.saldo_form - post) > TOL) {
      omitidos.push({
        codigo: c.codigo,
        nombre: p.nombre,
        pago: p.pago,
        motivo: `descuadre form ${p.saldo_form} vs ${post}`,
      });
      continue;
    }
    const ya = yaSet.has(c.prestamo_id);
    plan.push({
      codigo: c.codigo,
      prestamo_id: c.prestamo_id,
      nombre: c.nombre_completo,
      pago: p.pago,
      saldo_antes: saldoAntes,
      saldo_despues: post,
      cobrador_id: c.cobrador_id || COB1,
      omitir_ya: ya,
    });
    if (!ya) c.saldo_pendiente = post;
  }

  console.log(
    JSON.stringify(
      {
        plan: plan.length,
        a_aplicar: plan.filter((x) => !x.omitir_ya).length,
        ya_dia: plan.filter((x) => x.omitir_ya).length,
        monto: money(plan.filter((x) => !x.omitir_ya).reduce((s, x) => s + x.pago, 0)),
        omitidos,
      },
      null,
      2
    )
  );

  const conn = await getConnection();
  const aplicados = [];
  const errores = [];
  try {
    for (const row of plan) {
      if (row.omitir_ya) {
        aplicados.push({ ...row, status: 'omitido_ya' });
        continue;
      }
      try {
        await conn.beginTransaction();
        const [pr] = await conn.execute(
          `SELECT * FROM Prestamos WHERE id = ? AND deleted_at IS NULL AND estado = 'Activo' LIMIT 1`,
          [row.prestamo_id]
        );
        if (!pr.length) {
          await conn.rollback();
          errores.push({ codigo: row.codigo, error: 'no activo' });
          continue;
        }
        const saldoAntes = money(pr[0].saldo_pendiente);
        if (row.pago > saldoAntes + 0.01) {
          await conn.rollback();
          errores.push({ codigo: row.codigo, error: `pago>saldo ${saldoAntes}` });
          continue;
        }
        const [dup] = await conn.execute(
          `SELECT id FROM Pagos WHERE prestamo_id = ? AND deleted_at IS NULL
           AND fecha_pago >= ? AND fecha_pago < ? LIMIT 1`,
          [row.prestamo_id, inicio, fin]
        );
        if (dup.length) {
          await conn.rollback();
          aplicados.push({ ...row, status: 'omitido_dup' });
          continue;
        }
        const pagoId = uuidv4();
        await conn.execute(
          `INSERT INTO Pagos (
             id, prestamo_id, cobrador_id, monto_pagado, fecha_pago,
             latitud, longitud, registrado_por_admin, operador_id, is_synced
           ) VALUES (?, ?, ?, ?, ?, 0, 0, 0, NULL, 1)`,
          [pagoId, row.prestamo_id, row.cobrador_id, row.pago, FECHA_PAGO]
        );
        const liquidacion = row.pago >= saldoAntes - 0.01;
        const saldoRestante = await actualizarPrestamoTrasCobro(conn, row.prestamo_id, {
          esLiquidacion: liquidacion,
          prestamo: pr[0],
          montoEfectivo: row.pago,
        });
        await conn.commit();
        aplicados.push({
          codigo: row.codigo,
          nombre: row.nombre,
          pago: row.pago,
          saldo_despues: money(saldoRestante),
          status: 'ok',
        });
      } catch (e) {
        try {
          await conn.rollback();
        } catch {
          /* */
        }
        errores.push({ codigo: row.codigo, error: e.message });
      }
    }
  } finally {
    conn.release();
  }

  await bumpCarteraVersion(null, COB1);

  const ok = aplicados.filter((x) => x.status === 'ok');
  console.log('\nAPLICADOS', ok.length, 'monto', money(ok.reduce((s, x) => s + x.pago, 0)));
  for (const r of ok) console.log(' OK', r.codigo, r.nombre, r.pago, '→', r.saldo_despues);
  if (errores.length) console.log('ERRORES', errores);
  await pool.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

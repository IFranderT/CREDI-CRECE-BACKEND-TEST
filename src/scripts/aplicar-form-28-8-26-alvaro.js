/**
 * Aplica cobros de Álvaro del form 28-8-26 (Vielka ya estaba en nube).
 * Si el form no calza saldo, prevalece la nube.
 *
 *   CONFIRM_ALVARO_28AGO=yes node src/scripts/aplicar-form-28-8-26-alvaro.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const XLSX = require('xlsx');
const { v4: uuidv4 } = require('uuid');
const { getConnection, pool, query } = require('../config/db');
const { actualizarPrestamoTrasCobro } = require('../utils/registrarPagoNube');
const { bumpCarteraVersion } = require('../utils/carteraVersion');
const { rangoDiaLocal } = require('../utils/fechasSql');

const FILE = path.join(__dirname, '../../../28-8-26.xlsx');
const DIA = '2026-08-28';
const FECHA_PAGO = '2026-08-28 17:00:00';
const FECHA_CIERRE = '2026-08-28';
const TOL = 1.01;
const COB2 = 'COB-mq879qxc';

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

async function insertPago(conn, { pagoId, prestamoId, cobradorId, monto, esAdmin }) {
  try {
    await conn.execute(
      `INSERT INTO Pagos (
         id, prestamo_id, cobrador_id, monto_pagado, fecha_pago,
         latitud, longitud, registrado_por_admin, operador_id, tipo_cobro, is_synced
       ) VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?, 'abono', 1)`,
      [pagoId, prestamoId, cobradorId, monto, FECHA_PAGO, esAdmin, cobradorId]
    );
  } catch (e) {
    if (!/tipo_cobro/i.test(String(e.message || ''))) throw e;
    await conn.execute(
      `INSERT INTO Pagos (
         id, prestamo_id, cobrador_id, monto_pagado, fecha_pago,
         latitud, longitud, registrado_por_admin, operador_id, is_synced
       ) VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?, 1)`,
      [pagoId, prestamoId, cobradorId, monto, FECHA_PAGO, esAdmin, cobradorId]
    );
  }
}

(async () => {
  const wb = XLSX.readFile(FILE, { raw: true, cellDates: true });
  const sheet = wb.Sheets['Respuestas de formulario 1'] || wb.Sheets[wb.SheetNames[0]];
  const form = XLSX.utils
    .sheet_to_json(sheet, { defval: null, raw: true })
    .map((r, i) => ({
      fila: i + 2,
      id: Number(r['ID del Cliente']),
      nombre: String(r['Nombre del Cliente'] || '').trim(),
      pago: money(r['Pago: '] ?? r['Pago:'] ?? 0),
      saldo_form: money(r['Saldo: '] ?? r['Saldo:'] ?? NaN),
      usuario: String(r.Usuario || '').trim(),
    }))
    .filter((p) => Number.isFinite(p.id) && p.id > 0 && p.pago > 0 && esAlvaro(p.usuario));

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
  }

  const { inicio, fin } = rangoDiaLocal(DIA);
  const yaPagos = await query(
    `SELECT p.cliente_id AS codigo, SUM(pg.monto_pagado) AS monto
     FROM Pagos pg JOIN Prestamos p ON p.id = pg.prestamo_id
     WHERE pg.deleted_at IS NULL AND pg.cobrador_id = ?
       AND pg.fecha_pago >= ? AND pg.fecha_pago < ?
     GROUP BY p.cliente_id`,
    [COB2, inicio, fin]
  );
  const yaMap = new Map(yaPagos.map((r) => [String(r.codigo), money(r.monto)]));

  const plan = [];
  const omitidos = [];

  for (const p of form) {
    const c = byCodigo.get(`CC-${p.id}`) || byCodigo.get(String(p.id));
    if (!c) {
      omitidos.push({ codigo: `CC-${p.id}`, motivo: 'sin_activo' });
      continue;
    }
    const yaMonto = yaMap.get(String(c.codigo)) || 0;
    if (yaMonto > 0 && Math.abs(yaMonto - p.pago) <= TOL) {
      plan.push({ codigo: c.codigo, status: 'ya_en_nube', pago: p.pago, nombre: c.nombre_completo });
      continue;
    }
    const saldoAntes = money(c.saldo_pendiente);
    if (p.pago > saldoAntes + 0.01) {
      omitidos.push({ codigo: c.codigo, motivo: `pago ${p.pago} > saldo_nube ${saldoAntes}` });
      continue;
    }
    const postNube = money(saldoAntes - p.pago);
    const descuadreForm =
      Number.isFinite(p.saldo_form) && Math.abs(p.saldo_form - postNube) > TOL
        ? { saldo_form: p.saldo_form, saldo_nube_post: postNube }
        : null;

    plan.push({
      codigo: c.codigo,
      prestamo_id: c.prestamo_id,
      nombre: c.nombre_completo,
      pago: p.pago,
      saldo_antes: saldoAntes,
      saldo_despues: postNube,
      cobrador_id: COB2,
      cliente_cobrador_id: c.cobrador_id,
      descuadre_form: descuadreForm,
    });
    c.saldo_pendiente = postNube;
  }

  if (omitidos.length) {
    console.error(JSON.stringify({ abortado: true, omitidos }, null, 2));
    await pool.end();
    process.exit(1);
  }

  if (process.env.CONFIRM_ALVARO_28AGO !== 'yes') {
    console.log(
      JSON.stringify(
        {
          dry_run: true,
          filas_alvaro: form.length,
          a_aplicar: plan.filter((p) => p.status !== 'ya_en_nube').length,
          ya_en_nube: plan.filter((p) => p.status === 'ya_en_nube').length,
          monto: money(plan.filter((p) => p.status !== 'ya_en_nube').reduce((s, x) => s + x.pago, 0)),
          con_descuadre_form: plan.filter((p) => p.descuadre_form),
          plan,
        },
        null,
        2
      )
    );
    await pool.end();
    return;
  }

  const conn = await getConnection();
  const aplicados = [];
  const errores = [];

  try {
    for (const row of plan) {
      if (row.status === 'ya_en_nube') {
        aplicados.push(row);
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
        const esAdmin =
          row.cliente_cobrador_id && row.cobrador_id !== row.cliente_cobrador_id ? 1 : 0;
        await insertPago(conn, {
          pagoId,
          prestamoId: row.prestamo_id,
          cobradorId: row.cobrador_id,
          monto: row.pago,
          esAdmin,
        });
        await actualizarPrestamoTrasCobro(conn, row.prestamo_id, {
          esLiquidacion: row.pago >= saldoAntes - 0.01,
          prestamo: pr[0],
          montoEfectivo: row.pago,
        });
        await conn.commit();
        aplicados.push({
          ...row,
          status: 'ok',
          saldo_antes: saldoAntes,
          saldo_despues: money(saldoAntes - row.pago),
          pago_id: pagoId,
        });
      } catch (e) {
        try {
          await conn.rollback();
        } catch (_) {}
        errores.push({ codigo: row.codigo, error: e.message });
      }
    }
  } finally {
    conn.release();
  }

  const [tot] = await query(
    `SELECT COUNT(*) AS transacciones, COALESCE(SUM(monto_pagado), 0) AS monto
     FROM Pagos
     WHERE deleted_at IS NULL AND cobrador_id = ?
       AND fecha_pago >= ? AND fecha_pago < ?`,
    [COB2, inicio, fin]
  );
  const n = Number(tot.transacciones || 0);
  const monto = money(tot.monto);
  const usr = (await query(`SELECT nombre_completo FROM Usuarios WHERE id = ?`, [COB2]))[0];
  const existente = await query(
    `SELECT id FROM Cierre_Caja
     WHERE cobrador_id = ? AND deleted_at IS NULL AND DATE(fecha_cierre) = ? LIMIT 1`,
    [COB2, DIA]
  );

  let cierre;
  if (existente.length) {
    await query(
      `UPDATE Cierre_Caja
       SET monto_efectivo = ?, transacciones = ?, observaciones = ?, is_synced = 1, updated_at = NOW()
       WHERE id = ?`,
      [monto, n, `Cierre ${DIA} form 28-8-26 Álvaro: ${n} tx`, existente[0].id]
    );
    cierre = { status: 'actualizado', cobrador: usr?.nombre_completo, monto, transacciones: n };
  } else {
    const id = uuidv4();
    await query(
      `INSERT INTO Cierre_Caja (
         id, cobrador_id, fecha_cierre, monto_efectivo, transacciones, observaciones, is_synced
       ) VALUES (?, ?, ?, ?, ?, ?, 1)`,
      [id, COB2, FECHA_CIERRE, monto, n, `Cierre ${DIA} form 28-8-26 Álvaro: ${n} tx`]
    );
    cierre = { status: 'creado', cobrador: usr?.nombre_completo, monto, transacciones: n };
  }

  await bumpCarteraVersion(null, [COB2]);

  const ok = aplicados.filter((a) => a.status === 'ok');
  console.log(
    JSON.stringify(
      {
        dia: DIA,
        cobros_ok: ok.length,
        cobros_monto: money(ok.reduce((s, x) => s + x.pago, 0)),
        ya_en_nube: aplicados.filter((a) => a.status === 'ya_en_nube').length,
        cierre,
        errores,
        descuadres_form_ignorados: ok.filter((a) => a.descuadre_form).map((a) => ({
          codigo: a.codigo,
          ...a.descuadre_form,
          saldo_final_nube: a.saldo_despues,
        })),
      },
      null,
      2
    )
  );
  await pool.end();
  if (errores.length) process.exit(1);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

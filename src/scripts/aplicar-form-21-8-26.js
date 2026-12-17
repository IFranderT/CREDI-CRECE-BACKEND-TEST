/**
 * Aplica form 21-8-26 (Accner + Álvaro) + cierres de caja.
 * CC-33: aplica el pago del form (200); el saldo_form 3800 no cuadra (−300 vs nube).
 *
 *   node src/scripts/aplicar-form-21-8-26.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const XLSX = require('xlsx');
const { v4: uuidv4 } = require('uuid');
const { getConnection, pool, query } = require('../config/db');
const { actualizarPrestamoTrasCobro } = require('../utils/registrarPagoNube');
const { bumpCarteraVersion } = require('../utils/carteraVersion');
const { rangoDiaLocal } = require('../utils/fechasSql');

const FILE = path.join(__dirname, '../../../21-8-26.xlsx');
const DIA = '2026-08-21';
const FECHA_PAGO = '2026-08-21 17:00:00';
const FECHA_CIERRE = '2026-08-21';
const TOL = 1.01;
const COB1 = 'COB-mq879bqw'; // Vielka / Accner
const COB2 = 'COB-mq879qxc'; // Álvaro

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
      ts: r.Timestamp,
    }))
    .filter((p) => Number.isFinite(p.id) && p.id > 0 && p.pago > 0);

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
     FROM Pagos pg
     JOIN Prestamos p ON p.id = pg.prestamo_id
     WHERE pg.deleted_at IS NULL AND pg.fecha_pago >= ? AND pg.fecha_pago < ?
     GROUP BY p.cliente_id`,
    [inicio, fin]
  );
  const yaMap = new Map(yaPagos.map((r) => [String(r.codigo), money(r.monto)]));

  const plan = [];
  const omitidos = [];
  const forzados = [];

  for (const p of form) {
    const c = byCodigo.get(`CC-${p.id}`) || byCodigo.get(String(p.id));
    if (!c) {
      omitidos.push({ codigo: `CC-${p.id}`, nombre: p.nombre, pago: p.pago, motivo: 'sin_activo' });
      continue;
    }
    const yaMonto = yaMap.get(String(c.codigo)) || 0;
    if (yaMonto > 0 && Math.abs(yaMonto - p.pago) <= TOL) {
      plan.push({ ...p, codigo: c.codigo, status: 'ya_en_nube', pago: p.pago });
      continue;
    }

    const saldoAntes = money(c.saldo_pendiente);
    const post = money(saldoAntes - p.pago);
    if (p.pago > saldoAntes + 0.01) {
      omitidos.push({
        codigo: c.codigo,
        nombre: p.nombre,
        pago: p.pago,
        motivo: `pago>saldo ${saldoAntes}`,
      });
      continue;
    }

    let forzarSaldo = false;
    if (Number.isFinite(p.saldo_form) && Math.abs(p.saldo_form - post) > TOL) {
      // CC-33: pago form OK, saldo_form descuadrado (−300). Aplicar pago de todas formas.
      if (c.codigo === 'CC-33' && Math.abs(p.pago - 200) < 0.01) {
        forzarSaldo = true;
        forzados.push({
          codigo: c.codigo,
          pago: p.pago,
          saldo_form: p.saldo_form,
          post_nube: post,
          nota: 'saldo_form ignorado; se aplica solo el pago',
        });
      } else {
        omitidos.push({
          codigo: c.codigo,
          nombre: p.nombre,
          pago: p.pago,
          motivo: `descuadre form ${p.saldo_form} vs post ${post} (saldo ${saldoAntes})`,
        });
        continue;
      }
    }

    const cobradorPago = esAlvaro(p.usuario) ? COB2 : esAccner(p.usuario) ? COB1 : c.cobrador_id || COB1;
    plan.push({
      codigo: c.codigo,
      prestamo_id: c.prestamo_id,
      nombre: c.nombre_completo,
      pago: p.pago,
      saldo_antes: saldoAntes,
      saldo_despues: post,
      cobrador_id: cobradorPago,
      cliente_cobrador_id: c.cobrador_id,
      forzarSaldo,
    });
    c.saldo_pendiente = post;
  }

  if (omitidos.length) {
    console.error('ABORTADO omitidos', omitidos);
    await pool.end();
    process.exit(1);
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

        try {
          await conn.execute(
            `INSERT INTO Pagos (
               id, prestamo_id, cobrador_id, monto_pagado, fecha_pago,
               latitud, longitud, registrado_por_admin, operador_id, tipo_cobro, is_synced
             ) VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?, 'abono', 1)`,
            [pagoId, row.prestamo_id, row.cobrador_id, row.pago, FECHA_PAGO, esAdmin, row.cobrador_id]
          );
        } catch (e) {
          if (!/tipo_cobro/i.test(String(e.message || ''))) throw e;
          await conn.execute(
            `INSERT INTO Pagos (
               id, prestamo_id, cobrador_id, monto_pagado, fecha_pago,
               latitud, longitud, registrado_por_admin, operador_id, is_synced
             ) VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?, 1)`,
            [pagoId, row.prestamo_id, row.cobrador_id, row.pago, FECHA_PAGO, esAdmin, row.cobrador_id]
          );
        }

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
        } catch {
          /* */
        }
        errores.push({ codigo: row.codigo, error: e.message });
      }
    }
  } finally {
    conn.release();
  }

  if (errores.length) {
    console.error('Errores:', errores);
  }

  // Cierres C1 y C2
  const cierres = [];
  for (const cobId of [COB1, COB2]) {
    const [tot] = await query(
      `SELECT COUNT(*) AS transacciones, COALESCE(SUM(monto_pagado), 0) AS monto
       FROM Pagos
       WHERE deleted_at IS NULL AND cobrador_id = ?
         AND fecha_pago >= ? AND fecha_pago < ?`,
      [cobId, inicio, fin]
    );
    const n = Number(tot.transacciones || 0);
    const monto = money(tot.monto);
    if (n === 0) {
      cierres.push({ cobrador_id: cobId, status: 'sin_pagos' });
      continue;
    }
    const usr = (await query(`SELECT nombre_completo FROM Usuarios WHERE id = ?`, [cobId]))[0];
    const existente = await query(
      `SELECT id FROM Cierre_Caja
       WHERE cobrador_id = ? AND deleted_at IS NULL AND DATE(fecha_cierre) = ?
       LIMIT 1`,
      [cobId, DIA]
    );
    if (existente.length) {
      await query(
        `UPDATE Cierre_Caja
         SET monto_efectivo = ?, transacciones = ?, observaciones = ?, is_synced = 1, updated_at = NOW()
         WHERE id = ?`,
        [
          monto,
          n,
          `Cierre ${DIA} form 21-8-26: ${n} tx · ${usr?.nombre_completo || cobId}`,
          existente[0].id,
        ]
      );
      cierres.push({
        status: 'actualizado',
        cobrador: usr?.nombre_completo,
        cobrador_id: cobId,
        monto,
        transacciones: n,
        id: existente[0].id,
      });
    } else {
      const id = uuidv4();
      await query(
        `INSERT INTO Cierre_Caja (
           id, cobrador_id, fecha_cierre, monto_efectivo, transacciones, observaciones, is_synced
         ) VALUES (?, ?, ?, ?, ?, ?, 1)`,
        [
          id,
          cobId,
          FECHA_CIERRE,
          monto,
          n,
          `Cierre ${DIA} form 21-8-26: ${n} tx · ${usr?.nombre_completo || cobId}`,
        ]
      );
      cierres.push({
        status: 'creado',
        cobrador: usr?.nombre_completo,
        cobrador_id: cobId,
        monto,
        transacciones: n,
        id,
      });
    }
  }

  try {
    await bumpCarteraVersion(null, [COB1, COB2]);
  } catch (e) {
    console.warn('bump omitido', e.message);
  }

  const ok = aplicados.filter((a) => a.status === 'ok');
  const resumen = {
    dia: DIA,
    cobros_ok: ok.length,
    cobros_monto: money(ok.reduce((s, x) => s + x.pago, 0)),
    ya_en_nube: aplicados.filter((a) => a.status === 'ya_en_nube').length,
    forzados,
    cierres,
    errores,
    form_esperado: { filas: form.length, monto: money(form.reduce((s, p) => s + p.pago, 0)) },
  };
  console.log(JSON.stringify(resumen, null, 2));
  await pool.end();
  if (errores.length) process.exit(1);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

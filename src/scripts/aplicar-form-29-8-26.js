/**
 * Aplica form 29-8-26: 47 cobros + 3 renovaciones + cierres (Vielka + Álvaro).
 * Si el saldo del form no calza, prevalece la nube.
 *
 *   node src/scripts/aplicar-form-29-8-26.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const XLSX = require('xlsx');
const { v4: uuidv4 } = require('uuid');
const { getConnection, pool, query } = require('../config/db');
const { actualizarPrestamoTrasCobro } = require('../utils/registrarPagoNube');
const { calcularCuotaYDistribucion } = require('../utils/finanzasNube');
const { aplicarProrrogaEnNube } = require('../utils/prorrogasNube');
const { bumpCarteraVersion } = require('../utils/carteraVersion');
const { rangoDiaLocal } = require('../utils/fechasSql');

const FILE = path.join(__dirname, '../../../29-8-26.xlsx');
const DIA = '2026-08-29';
const FECHA_PAGO = '2026-08-29 17:00:00';
const FECHA_CIERRE = '2026-08-29';
const TOL = 1.01;
const TASA_MENSUAL = 0.1;
const COB1 = 'COB-mq879bqw';
const COB2 = 'COB-mq879qxc';
const ADMIN = 'USER-ADMIN-1';

/** Días y recibo explícitos en renovaciones del form */
const RENOV_OVERRIDES = {
  74: { dias: ['MARTES', 'VIERNES'] },
  128: { dias: ['VIERNES'], recibo: '002030' },
  167: { dias: ['MARTES', 'SABADO'], recibo: '002031' },
};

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
  const monto = Number((s.match(/monto\s*([\d.,]+)/i) || [])[1]?.replace(/,/g, ''));
  const tasaPct = Number((s.match(/([\d.]+)\s*%/) || [])[1]);
  const plazo = Number((s.match(/plazo\s*(\d+)\s*sem/i) || s.match(/(\d+)\s*semanas/i) || [])[1]);
  const base = Number((s.match(/(\d+)\s*base/i) || [])[1]);
  const prorroga = Number((s.match(/(\d+)\s*prorroga/i) || [])[1]);
  const reciboM = s.match(/recibo\s*(\d+)/i);
  const recibo = reciboM ? String(reciboM[1]).padStart(6, '0') : null;
  return {
    raw: s,
    monto: Number.isFinite(monto) ? monto : null,
    tasa_pct: Number.isFinite(tasaPct) ? tasaPct : null,
    plazo_total: Number.isFinite(plazo) ? plazo : null,
    plazo_base: Number.isFinite(base) ? base : Number.isFinite(plazo) ? plazo : null,
    prorroga: Number.isFinite(prorroga) ? prorroga : 0,
    recibo,
  };
}

function parseDias(raw) {
  if (Array.isArray(raw)) return raw.filter(Boolean);
  if (typeof raw === 'string') {
    try {
      const p = JSON.parse(raw);
      return Array.isArray(p) ? p.filter(Boolean) : ['LUNES'];
    } catch {
      return ['LUNES'];
    }
  }
  return ['LUNES'];
}

async function insertPago(conn, { pagoId, prestamoId, cobradorId, monto, esAdmin, tipo = 'abono' }) {
  try {
    await conn.execute(
      `INSERT INTO Pagos (
         id, prestamo_id, cobrador_id, monto_pagado, fecha_pago,
         latitud, longitud, registrado_por_admin, operador_id, tipo_cobro, is_synced
       ) VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?, ?, 1)`,
      [pagoId, prestamoId, cobradorId, monto, FECHA_PAGO, esAdmin, cobradorId, tipo]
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

async function aplicarRenovacion(conn, formRow, cobradorId) {
  const codigo = `CC-${formRow.id}`;
  const yaLog = await query(
    `SELECT r.id, r.prestamo_nuevo_id FROM Renovaciones_Log r
     JOIN Prestamos p ON p.id = r.prestamo_nuevo_id
     WHERE p.cliente_id = ? AND DATE(r.fecha_renovacion) = ?`,
    [codigo, DIA]
  );
  if (yaLog.length) {
    return { status: 'ya_existe', codigo, ...yaLog[0] };
  }

  const rv = formRow.renov;
  if (!rv?.monto || !rv.plazo_base) {
    throw new Error(`${codigo}: datos renovación incompletos`);
  }

  const override = RENOV_OVERRIDES[formRow.id] || {};
  const recibo = override.recibo || rv.recibo || null;

  await conn.beginTransaction();
  try {
    const [act] = await conn.execute(
      `SELECT p.*, c.cobrador_id FROM Prestamos p
       JOIN Clientes c ON c.id = p.cliente_id
       WHERE p.cliente_id = ? AND p.deleted_at IS NULL AND p.estado = 'Activo'
       ORDER BY p.fecha_desembolso DESC LIMIT 1`,
      [codigo]
    );
    if (!act.length) throw new Error(`${codigo} sin activo para renovar`);
    const viejo = act[0];
    const saldoAnt = money(viejo.saldo_pendiente);
    if (Math.abs(formRow.pago - saldoAnt) > TOL) {
      throw new Error(`${codigo} form pago ${formRow.pago} != saldo nube ${saldoAnt}`);
    }

    const diasFinal = override.dias || parseDias(viejo.dias_de_cobro);
    const MONTO = rv.monto;
    const PLAZO_BASE = rv.plazo_base;
    const PRORROGA = rv.prorroga || 0;
    const calc = calcularCuotaYDistribucion(MONTO, PLAZO_BASE, diasFinal, TASA_MENSUAL);
    const tasaEsp = rv.tasa_pct != null ? rv.tasa_pct / 100 : null;
    if (tasaEsp != null && Math.abs(calc.tasaInteresAplicada - tasaEsp) > 0.005) {
      throw new Error(`${codigo} tasa calc ${calc.tasaInteresAplicada} != form ${tasaEsp}`);
    }
    const totalEsp = money(MONTO * (1 + (tasaEsp || calc.tasaInteresAplicada)));
    if (Math.abs(calc.montoTotalPagar - totalEsp) > 0.5) {
      throw new Error(`${codigo} total calc ${calc.montoTotalPagar} != ${totalEsp}`);
    }

    const [cliRows] = await conn.execute(`SELECT cobrador_id FROM Clientes WHERE id = ? LIMIT 1`, [
      codigo,
    ]);
    const clienteCob = cliRows[0]?.cobrador_id;
    const esAdmin = clienteCob && clienteCob !== cobradorId ? 1 : 0;

    const { inicio, fin } = rangoDiaLocal(DIA);
    const [dup] = await conn.execute(
      `SELECT id, monto_pagado FROM Pagos WHERE prestamo_id = ? AND deleted_at IS NULL
       AND fecha_pago >= ? AND fecha_pago < ? LIMIT 1`,
      [viejo.id, inicio, fin]
    );
    let pagoId;
    if (dup.length && Math.abs(money(dup[0].monto_pagado) - saldoAnt) <= TOL) {
      pagoId = dup[0].id;
      await conn.execute(
        `UPDATE Pagos SET tipo_cobro = 'renovacion', monto_pagado = ?, updated_at = NOW() WHERE id = ?`,
        [saldoAnt, pagoId]
      );
    } else if (dup.length) {
      throw new Error(`${codigo} ya tiene pago el ${DIA} distinto a liquidación`);
    } else {
      pagoId = uuidv4();
      await insertPago(conn, {
        pagoId,
        prestamoId: viejo.id,
        cobradorId,
        monto: saldoAnt,
        esAdmin,
        tipo: 'renovacion',
      });
    }

    await actualizarPrestamoTrasCobro(conn, viejo.id, {
      esLiquidacion: true,
      prestamo: viejo,
      montoEfectivo: saldoAnt,
    });
    await conn.execute(
      `UPDATE Prestamos SET estado = 'Pagado', saldo_pendiente = 0, is_synced = 1, updated_at = NOW()
       WHERE id = ?`,
      [viejo.id]
    );

    const nuevoId = uuidv4();
    await conn.execute(
      `INSERT INTO Prestamos (
        id, cliente_id, monto_desembolsado, plazo_semanas, tasa_interes_aplicada,
        cuota_semanal_base, monto_total_pagar, saldo_pendiente, frecuencia_semana,
        dias_de_cobro, periodicidad, renovacion_previa_id, estado, fecha_desembolso,
        numero_recibo_fisico, cobrador_registro_id, cobrador_entrega_id, is_synced
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'SEMANAL', ?, 'Activo', ?, ?, ?, ?, 1)`,
      [
        nuevoId,
        codigo,
        MONTO,
        PLAZO_BASE,
        calc.tasaInteresAplicada,
        calc.cuotaSemanalBase,
        calc.montoTotalPagar,
        calc.montoTotalPagar,
        calc.frecuenciaSemanal || diasFinal.length || 1,
        JSON.stringify(diasFinal),
        viejo.id,
        DIA,
        recibo,
        ADMIN,
        cobradorId,
      ]
    );
    if (PRORROGA >= 1) {
      await aplicarProrrogaEnNube(conn, {
        prestamo_id: nuevoId,
        semanas_extra: PRORROGA,
        comentario: `Renovación form 29-8-26 ${codigo}: ${PLAZO_BASE}+${PRORROGA} sem · ${diasFinal.join('/')}`,
        operador_id: ADMIN,
      });
    }
    const efectivo = money(MONTO - saldoAnt);
    await conn.execute(
      `INSERT INTO Renovaciones_Log (
        id, prestamo_anterior_id, prestamo_nuevo_id, saldo_pendiente_anterior, nuevo_desembolso,
        base_nominal, tasa_aplicada, monto_total_a_pagar, cuota_semanal, fecha_renovacion,
        cobrador_opero_id, cobrador_entrega_id, plazo_semanas, efectivo_entregar, is_synced
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
      [
        uuidv4(),
        viejo.id,
        nuevoId,
        saldoAnt,
        MONTO,
        MONTO,
        calc.tasaInteresAplicada,
        calc.montoTotalPagar,
        calc.cuotaSemanalBase,
        FECHA_PAGO,
        cobradorId,
        cobradorId,
        PLAZO_BASE + PRORROGA,
        efectivo,
      ]
    );
    await conn.commit();
    return {
      status: 'ok',
      codigo,
      saldo_anterior: saldoAnt,
      monto: MONTO,
      efectivo,
      plazo: PLAZO_BASE + PRORROGA,
      tasa_pct: money((tasaEsp || calc.tasaInteresAplicada) * 100),
      total: calc.montoTotalPagar,
      cuota: calc.cuotaSemanalBase,
      dias: diasFinal,
      recibo,
      nuevoId,
      pagoId,
    };
  } catch (e) {
    try {
      await conn.rollback();
    } catch {
      /* */
    }
    throw e;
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
      renov: parseRenov(
        r['Datos Renovacion'] ||
          r['Datos de renovacion'] ||
          r['Datos renovacion'] ||
          r['Datos renovación'] ||
          r.Observaciones
      ),
    }))
    .filter((p) => Number.isFinite(p.id) && p.id > 0 && p.pago > 0);

  const cloud = await query(`
    SELECT c.id AS codigo, c.nombre_completo, c.cobrador_id,
           p.id AS prestamo_id, p.saldo_pendiente, p.estado, p.dias_de_cobro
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
     WHERE pg.deleted_at IS NULL AND pg.fecha_pago >= ? AND pg.fecha_pago < ?
     GROUP BY p.cliente_id`,
    [inicio, fin]
  );
  const yaMap = new Map(yaPagos.map((r) => [String(r.codigo), money(r.monto)]));

  const plan = [];
  const renovPlan = [];
  const omitidos = [];

  for (const p of form) {
    const cobradorPago = esAlvaro(p.usuario) ? COB2 : esAccner(p.usuario) ? COB1 : null;
    if (p.renov) {
      renovPlan.push({ ...p, cobrador_id: cobradorPago || COB1 });
      continue;
    }

    const c = byCodigo.get(`CC-${p.id}`) || byCodigo.get(String(p.id));
    if (!c) {
      omitidos.push({ codigo: `CC-${p.id}`, nombre: p.nombre, pago: p.pago, motivo: 'sin_activo' });
      continue;
    }
    const yaMonto = yaMap.get(String(c.codigo)) || 0;
    if (yaMonto > 0 && Math.abs(yaMonto - p.pago) <= TOL) {
      plan.push({ codigo: c.codigo, status: 'ya_en_nube', pago: p.pago, nombre: c.nombre_completo });
      continue;
    }

    const saldoAntes = money(c.saldo_pendiente);
    const postNube = money(saldoAntes - p.pago);
    if (p.pago > saldoAntes + 0.01) {
      omitidos.push({
        codigo: c.codigo,
        nombre: p.nombre,
        pago: p.pago,
        motivo: `pago>saldo ${saldoAntes}`,
      });
      continue;
    }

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
      cobrador_id: cobradorPago || c.cobrador_id || COB1,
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

  const conn = await getConnection();
  const aplicados = [];
  const errores = [];
  const renovaciones = [];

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
          tipo: 'abono',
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
        } catch {
          /* */
        }
        errores.push({ codigo: row.codigo, error: e.message });
      }
    }

    for (const rv of renovPlan) {
      try {
        const res = await aplicarRenovacion(conn, rv, rv.cobrador_id);
        renovaciones.push(res);
      } catch (e) {
        errores.push({ codigo: `CC-${rv.id}`, error: e.message, tipo: 'renovacion' });
      }
    }
  } finally {
    conn.release();
  }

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
       WHERE cobrador_id = ? AND deleted_at IS NULL AND DATE(fecha_cierre) = ? LIMIT 1`,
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
          `Cierre ${DIA} form 29-8-26: ${n} tx · ${usr?.nombre_completo || cobId}`,
          existente[0].id,
        ]
      );
      cierres.push({
        status: 'actualizado',
        cobrador: usr?.nombre_completo,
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
          `Cierre ${DIA} form 29-8-26: ${n} tx · ${usr?.nombre_completo || cobId}`,
        ]
      );
      cierres.push({
        status: 'creado',
        cobrador: usr?.nombre_completo,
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
  console.log(
    JSON.stringify(
      {
        dia: DIA,
        cobros_ok: ok.length,
        cobros_monto: money(ok.reduce((s, x) => s + x.pago, 0)),
        ya_en_nube: aplicados.filter((a) => a.status === 'ya_en_nube').length,
        omitido_dup: aplicados.filter((a) => a.status === 'omitido_dup').length,
        renovaciones,
        cierres,
        errores,
        descuadres_form_ignorados: ok
          .filter((a) => a.descuadre_form)
          .map((a) => ({ codigo: a.codigo, ...a.descuadre_form, saldo_final_nube: a.saldo_despues })),
        form_esperado: {
          filas: form.length,
          monto: money(form.reduce((s, p) => s + p.pago, 0)),
          renovaciones: renovPlan.length,
        },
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

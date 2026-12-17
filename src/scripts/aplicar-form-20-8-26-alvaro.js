/**
 * Aplica pendientes Álvaro (cobrador 2) del form 20-8-26 + renovación Josué CC-112 + cierre.
 * Accner/Vielka ya estaba completo.
 *
 *   node src/scripts/aplicar-form-20-8-26-alvaro.js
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

const FILE = path.join(__dirname, '../../../20-8-26.xlsx');
const DIA = '2026-08-20';
const FECHA_PAGO = '2026-08-20 17:00:00';
const FECHA_CIERRE = '2026-08-20';
const TOL = 1.01;
const TASA_MENSUAL = 0.1;
const COB2 = 'COB-mq879qxc';
const ADMIN = 'USER-ADMIN-1';
const JOSUE = 112;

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

function parseRenov(txt) {
  const s = String(txt || '').trim();
  if (!s || !/renov/i.test(s)) return null;
  const monto = Number((s.match(/renov[oa]\s*([\d.,]+)/i) || [])[1]?.replace(/,/g, ''));
  const plazoTotal = Number((s.match(/a\s+(\d+)\s*sem/i) || [])[1]);
  const base = Number((s.match(/\((\d+)\s*base/i) || [])[1]);
  const prorroga = Number((s.match(/(\d+)\s*prorroga/i) || [])[1]);
  const tasaPct = Number((s.match(/([\d.]+)\s*%/) || [])[1]);
  const diasMatch = s.match(/pagos?\s+(.+)$/i);
  let dias = ['SABADO'];
  if (diasMatch) {
    const raw = norm(diasMatch[1]);
    const found = [];
    for (const d of ['LUNES', 'MARTES', 'MIERCOLES', 'JUEVES', 'VIERNES', 'SABADO', 'DOMINGO']) {
      if (raw.includes(d.slice(0, 3)) || raw.includes(d)) found.push(d === 'SABADOS' ? 'SABADO' : d);
    }
    // fix SABADOS
    const uniq = [...new Set(found.map((d) => (d.startsWith('SAB') ? 'SABADO' : d)))];
    if (uniq.length) dias = uniq;
  }
  return {
    raw: s,
    monto: Number.isFinite(monto) ? monto : null,
    plazo_base: Number.isFinite(base) ? base : Number.isFinite(plazoTotal) ? plazoTotal : null,
    prorroga: Number.isFinite(prorroga) ? prorroga : 0,
    tasa_pct: Number.isFinite(tasaPct) ? tasaPct : null,
    dias,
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

(async () => {
  const wb = XLSX.readFile(FILE, { raw: true, cellDates: true });
  const form = XLSX.utils
    .sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: null, raw: true })
    .map((r, i) => ({
      fila: i + 2,
      id: Number(r['ID del Cliente']),
      nombre: String(r['Nombre del Cliente'] || '').trim(),
      pago: money(r['Pago:'] ?? 0),
      saldo_form: money(r['Saldo:'] ?? NaN),
      usuario: String(r.Usuario || '').trim(),
      renov: parseRenov(r['Datos de renovacion']),
      ts: r.Timestamp,
    }))
    .filter(
      (p) =>
        String(p.ts) !== 'Total' &&
        Number.isFinite(p.id) &&
        p.id > 0 &&
        esAlvaro(p.usuario) &&
        p.pago > 0
    );

  const cloud = await query(`
    SELECT c.id AS codigo, c.nombre_completo, c.cobrador_id,
           p.id AS prestamo_id, p.saldo_pendiente, p.estado, p.dias_de_cobro,
           p.monto_desembolsado, p.plazo_semanas, p.tasa_interes_aplicada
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
    `SELECT p.cliente_id AS codigo, pg.prestamo_id, pg.monto_pagado
     FROM Pagos pg
     JOIN Prestamos p ON p.id = pg.prestamo_id
     WHERE pg.deleted_at IS NULL AND pg.fecha_pago >= ? AND pg.fecha_pago < ?`,
    [inicio, fin]
  );
  const yaPorCodigo = new Map();
  for (const r of yaPagos) {
    const k = String(r.codigo);
    yaPorCodigo.set(k, money((yaPorCodigo.get(k) || 0) + Number(r.monto_pagado)));
  }

  const planPagos = [];
  let josueForm = null;
  const omitidos = [];

  for (const p of form) {
    if (p.id === JOSUE) {
      josueForm = p;
      continue;
    }
    const c = byCodigo.get(`CC-${p.id}`) || byCodigo.get(String(p.id));
    if (!c) {
      omitidos.push({ codigo: `CC-${p.id}`, nombre: p.nombre, pago: p.pago, motivo: 'sin_activo' });
      continue;
    }
    const yaMonto = yaPorCodigo.get(String(c.codigo)) || 0;
    if (yaMonto > 0 && Math.abs(yaMonto - p.pago) <= TOL) {
      planPagos.push({
        codigo: c.codigo,
        nombre: c.nombre_completo,
        pago: p.pago,
        status: 'ya_en_nube',
      });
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
    if (Number.isFinite(p.saldo_form) && Math.abs(p.saldo_form - post) > TOL) {
      omitidos.push({
        codigo: c.codigo,
        nombre: p.nombre,
        pago: p.pago,
        motivo: `descuadre form ${p.saldo_form} vs post ${post} (saldo ${saldoAntes})`,
      });
      continue;
    }
    planPagos.push({
      codigo: c.codigo,
      prestamo_id: c.prestamo_id,
      nombre: c.nombre_completo,
      pago: p.pago,
      saldo_antes: saldoAntes,
      saldo_despues: post,
      cobrador_id: COB2,
    });
    c.saldo_pendiente = post;
  }

  if (!josueForm || !josueForm.renov) {
    omitidos.push({ codigo: 'CC-112', motivo: 'falta renovacion en form' });
  }

  if (omitidos.length) {
    console.error('ABORTADO', omitidos);
    await pool.end();
    process.exit(1);
  }

  const conn = await getConnection();
  const aplicados = [];
  const errores = [];
  let renovJosue = null;

  try {
    for (const row of planPagos) {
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
        const [cliRows] = await conn.execute(
          `SELECT c.cobrador_id FROM Prestamos p
           JOIN Clientes c ON c.id = p.cliente_id WHERE p.id = ? LIMIT 1`,
          [row.prestamo_id]
        );
        const clienteCob = cliRows[0]?.cobrador_id;
        const esAdmin = clienteCob && clienteCob !== COB2 ? 1 : 0;

        try {
          await conn.execute(
            `INSERT INTO Pagos (
               id, prestamo_id, cobrador_id, monto_pagado, fecha_pago,
               latitud, longitud, registrado_por_admin, operador_id, tipo_cobro, is_synced
             ) VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?, 'abono', 1)`,
            [pagoId, row.prestamo_id, COB2, row.pago, FECHA_PAGO, esAdmin, COB2]
          );
        } catch (e) {
          if (!/tipo_cobro/i.test(String(e.message || ''))) throw e;
          await conn.execute(
            `INSERT INTO Pagos (
               id, prestamo_id, cobrador_id, monto_pagado, fecha_pago,
               latitud, longitud, registrado_por_admin, operador_id, is_synced
             ) VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?, 1)`,
            [pagoId, row.prestamo_id, COB2, row.pago, FECHA_PAGO, esAdmin, COB2]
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

    // —— Renovación Josué CC-112 ——
    const yaLog = await query(
      `SELECT r.id, r.prestamo_nuevo_id FROM Renovaciones_Log r
       JOIN Prestamos p ON p.id = r.prestamo_nuevo_id
       WHERE p.cliente_id = 'CC-112' AND DATE(r.fecha_renovacion) = ?`,
      [DIA]
    );
    if (yaLog.length) {
      renovJosue = { status: 'ya_existe', ...yaLog[0] };
    } else {
      await conn.beginTransaction();
      const [act] = await conn.execute(
        `SELECT p.*, c.cobrador_id FROM Prestamos p
         JOIN Clientes c ON c.id = p.cliente_id
         WHERE p.cliente_id = 'CC-112' AND p.deleted_at IS NULL AND p.estado = 'Activo'
         ORDER BY p.fecha_desembolso DESC LIMIT 1`
      );
      if (!act.length) throw new Error('Josué sin activo para renovar');
      const viejo = act[0];
      const saldoAnt = money(viejo.saldo_pendiente);
      if (Math.abs(josueForm.pago - saldoAnt) > TOL) {
        throw new Error(`Josué form pago ${josueForm.pago} != saldo ${saldoAnt}`);
      }
      const rv = josueForm.renov;
      const MONTO = rv.monto;
      const PLAZO_BASE = rv.plazo_base;
      const PRORROGA = rv.prorroga || 0;
      const dias = rv.dias?.length ? rv.dias : parseDias(viejo.dias_de_cobro);
      const calc = calcularCuotaYDistribucion(MONTO, PLAZO_BASE, dias, TASA_MENSUAL);
      const tasaEsp = rv.tasa_pct != null ? rv.tasa_pct / 100 : null;
      if (tasaEsp != null && Math.abs(calc.tasaInteresAplicada - tasaEsp) > 0.005) {
        throw new Error(
          `Josué tasa calc ${calc.tasaInteresAplicada} != form ${tasaEsp} (revisar base/mensual)`
        );
      }

      const pagoId = uuidv4();
      try {
        await conn.execute(
          `INSERT INTO Pagos (
             id, prestamo_id, cobrador_id, monto_pagado, fecha_pago,
             latitud, longitud, registrado_por_admin, operador_id, tipo_cobro, is_synced
           ) VALUES (?, ?, ?, ?, ?, 0, 0, 1, ?, 'renovacion', 1)`,
          [pagoId, viejo.id, COB2, saldoAnt, FECHA_PAGO, COB2]
        );
      } catch (e) {
        if (!/tipo_cobro/i.test(String(e.message || ''))) throw e;
        await conn.execute(
          `INSERT INTO Pagos (
             id, prestamo_id, cobrador_id, monto_pagado, fecha_pago,
             latitud, longitud, registrado_por_admin, operador_id, is_synced
           ) VALUES (?, ?, ?, ?, ?, 0, 0, 1, ?, 1)`,
          [pagoId, viejo.id, COB2, saldoAnt, FECHA_PAGO, COB2]
        );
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
          cobrador_registro_id, cobrador_entrega_id, is_synced
        ) VALUES (?, 'CC-112', ?, ?, ?, ?, ?, ?, ?, ?, 'SEMANAL', ?, 'Activo', ?, ?, ?, 1)`,
        [
          nuevoId,
          MONTO,
          PLAZO_BASE,
          calc.tasaInteresAplicada,
          calc.cuotaSemanalBase,
          calc.montoTotalPagar,
          calc.montoTotalPagar,
          calc.frecuenciaSemanal || dias.length || 1,
          JSON.stringify(dias),
          viejo.id,
          DIA,
          COB2,
          COB2,
        ]
      );
      if (PRORROGA >= 1) {
        await aplicarProrrogaEnNube(conn, {
          prestamo_id: nuevoId,
          semanas_extra: PRORROGA,
          comentario: `Renovación form 20-8-26: ${PLAZO_BASE}+${PRORROGA} sem (prórroga sin interés extra)`,
          operador_id: COB2,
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
          COB2,
          COB2,
          PLAZO_BASE + PRORROGA,
          efectivo,
        ]
      );
      await conn.commit();
      renovJosue = {
        status: 'ok',
        codigo: 'CC-112',
        saldo_anterior: saldoAnt,
        monto: MONTO,
        efectivo,
        plazo: PLAZO_BASE + PRORROGA,
        total: calc.montoTotalPagar,
        cuota: calc.cuotaSemanalBase,
        nuevoId,
        pagoId,
      };
    }
  } finally {
    conn.release();
  }

  if (errores.length) {
    console.error('Errores en cobros:', errores);
  }

  // —— Cierre cobrador 2 ——
  let cierre = null;
  const [tot] = await query(
    `SELECT COUNT(*) AS transacciones, COALESCE(SUM(monto_pagado), 0) AS monto
     FROM Pagos
     WHERE deleted_at IS NULL AND cobrador_id = ?
       AND fecha_pago >= ? AND fecha_pago < ?`,
    [COB2, inicio, fin]
  );
  const existente = await query(
    `SELECT id, monto_efectivo, transacciones FROM Cierre_Caja
     WHERE cobrador_id = ? AND deleted_at IS NULL AND DATE(fecha_cierre) = ?
     LIMIT 1`,
    [COB2, DIA]
  );
  if (existente.length) {
    await query(
      `UPDATE Cierre_Caja
       SET monto_efectivo = ?, transacciones = ?, observaciones = ?, is_synced = 1, updated_at = NOW()
       WHERE id = ?`,
      [
        money(tot.monto),
        Number(tot.transacciones),
        `Cierre C2 20-ago (form 20-8-26 Alvaro): ${tot.transacciones} tx`,
        existente[0].id,
      ]
    );
    cierre = {
      status: 'actualizado',
      id: existente[0].id,
      monto: money(tot.monto),
      transacciones: Number(tot.transacciones),
    };
  } else {
    const id = uuidv4();
    await query(
      `INSERT INTO Cierre_Caja (
         id, cobrador_id, fecha_cierre, monto_efectivo, transacciones, observaciones, is_synced
       ) VALUES (?, ?, ?, ?, ?, ?, 1)`,
      [
        id,
        COB2,
        FECHA_CIERRE,
        money(tot.monto),
        Number(tot.transacciones),
        `Cierre C2 20-ago (form 20-8-26 Alvaro): ${tot.transacciones} tx`,
      ]
    );
    cierre = {
      status: 'creado',
      id,
      monto: money(tot.monto),
      transacciones: Number(tot.transacciones),
    };
  }

  try {
    await bumpCarteraVersion(null, [COB2, 'COB-mq879bqw']);
  } catch (e) {
    console.warn('bump omitido', e.message);
  }

  const ok = aplicados.filter((a) => a.status === 'ok');
  const resumen = {
    dia: DIA,
    cobros_ok: ok.length,
    cobros_monto: money(ok.reduce((s, x) => s + x.pago, 0)),
    ya_en_nube: aplicados.filter((a) => a.status === 'ya_en_nube').length,
    renov_josue: renovJosue,
    cierre,
    errores,
    form_alvaro_esperado: { filas: 18, monto: 31869 },
  };
  console.log(JSON.stringify(resumen, null, 2));
  await pool.end();
  if (errores.length) process.exit(1);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

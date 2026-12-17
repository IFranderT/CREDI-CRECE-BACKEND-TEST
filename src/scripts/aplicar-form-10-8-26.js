/**
 * Aplica 10 ago 2026:
 * 1) Cobros form 10-8-26.xlsx (excluye IDs renovación 99, 222)
 * 2) Renovaciones: 001976 CC-99 Mayra · 001977 CC-222 Arelis
 * 3) Cierres de caja por cobrador
 *
 *   CONFIRM_APLICAR_10_8=yes node src/scripts/aplicar-form-10-8-26.js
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

const ROOT = path.join(__dirname, '../../..');
const FILE = path.join(ROOT, '10-8-26.xlsx');
const OUT = path.join(ROOT, 'Aplicacion_cobros_10-8-26.xlsx');
const APPLY = process.env.CONFIRM_APLICAR_10_8 === 'yes';
const TASA_MENSUAL = 0.1;

const DIA = '2026-08-10';
const FECHA_PAGO = '2026-08-10 12:00:00';
const FECHA_RENOV = '2026-08-10 15:00:00';
const FECHA_CIERRE = '2026-08-10 18:00:00';

/** Liquidación del form NO se aplica: se cierra con pago real de renovación. */
const IDS_RENOVACION = new Set([99, 222]);

/**
 * Recibos físicos renovación 10-ago.
 * Mayra: 4000 · 9 sem = 8@20% + 1 prórroga · total 4800
 * Arelis: 6000 · 12 sem @30% · total 7800
 */
const RECIBOS_RENOV = [
  {
    codigo: 'CC-99',
    recibo: '001976',
    nombre: 'Mayra de Socorro Vargas Flores',
    monto: 4000,
    plazo_total: 9,
  },
  {
    codigo: 'CC-222',
    recibo: '001977',
    nombre: 'Arelis del Carmen Centeno',
    monto: 6000,
    plazo_total: 12,
  },
];

const money = (n) => Number(Number(n || 0).toFixed(2));
const norm = (s) =>
  String(s || '')
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim();

const isJuanCarlosAdmin = (usuario) => {
  const u = norm(usuario);
  return u.includes('JUAN CARLOS') && u.includes('RODRIGUEZ');
};

function splitPlazo(plazoTotal) {
  const n = Math.max(1, Math.floor(Number(plazoTotal) || 1));
  if (n < 4) return { plazo_total: n, plazo_base: n, semanas_prorroga: 0, meses: n / 4 };
  const meses = Math.floor(n / 4);
  const plazo_base = meses * 4;
  return { plazo_total: n, plazo_base, semanas_prorroga: n - plazo_base, meses };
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

function diasJson(raw) {
  return JSON.stringify(parseDias(raw));
}

function loadForm(file) {
  const wb = XLSX.readFile(file, { raw: true, cellDates: true });
  return XLSX.utils
    .sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: null, raw: true })
    .map((r, i) => ({
      i: i + 1,
      nombre_form: String(r['Nombre del Cliente'] || '').trim(),
      pago: money(r['Pago: '] ?? r['Pago:'] ?? 0),
      saldo_form: money(r['Saldo: '] ?? r['Saldo:'] ?? NaN),
      usuario: String(r.Usuario || '').trim(),
      id_form: r['ID del Cliente'],
      obs: r.Observaciones || null,
      ts: r.Timestamp != null ? Number(r.Timestamp) : i,
    }))
    .filter((p) => p.pago > 0)
    .sort((a, b) => a.ts - b.ts);
}

async function main() {
  const users = await query(`
    SELECT u.id, u.email, u.nombre_completo, u.rol_id, r.nombre AS rol
    FROM Usuarios u
    LEFT JOIN Roles r ON r.id = u.rol_id
    WHERE u.deleted_at IS NULL AND u.activo = 1
  `);
  const adminUser =
    users.find((a) => String(a.rol || '').toUpperCase() === 'ADMIN') ||
    users.find((a) => /admin/i.test(String(a.email || ''))) ||
    null;

  const cloud = await query(`
    SELECT c.id AS codigo, c.nombre_completo, c.cobrador_id,
           u.email AS cobrador_email,
           p.id AS prestamo_id, p.saldo_pendiente, p.monto_total_pagar, p.estado,
           p.dias_de_cobro
    FROM Prestamos p
    JOIN Clientes c ON c.id = p.cliente_id AND c.deleted_at IS NULL
    LEFT JOIN Usuarios u ON u.id = c.cobrador_id
    WHERE p.deleted_at IS NULL AND p.estado = 'Activo'
  `);
  const byCodigo = new Map();
  for (const c of cloud) {
    byCodigo.set(String(c.codigo).toUpperCase(), c);
    const m = String(c.codigo).match(/(\d+)/);
    if (m) {
      byCodigo.set(String(Number(m[1])), c);
      byCodigo.set(`CC-${Number(m[1])}`, c);
    }
  }

  const { inicio, fin } = rangoDiaLocal(DIA);
  const yaPagos = await query(
    `SELECT prestamo_id, COUNT(*) AS n FROM Pagos
     WHERE deleted_at IS NULL AND fecha_pago >= ? AND fecha_pago < ?
     GROUP BY prestamo_id`,
    [inicio, fin]
  );
  const yaMap = new Map(yaPagos.map((r) => [r.prestamo_id, r]));

  const form = loadForm(FILE);
  const planCobros = [];
  const excluidosForm = [];
  const erroresPrep = [];

  for (const p of form) {
    const idNum = Number(p.id_form);
    if (IDS_RENOVACION.has(idNum)) {
      excluidosForm.push({
        ...p,
        motivo: 'renovacion_recibo',
        nota: 'Cierre con pago real de renovación (recibo físico)',
      });
      continue;
    }
    const id = p.id_form != null ? String(p.id_form).trim() : '';
    const c =
      byCodigo.get(id) ||
      byCodigo.get(String(Number(id))) ||
      byCodigo.get(`CC-${Number(id)}`) ||
      byCodigo.get(`CC-${id}`);
    if (!c) {
      erroresPrep.push({ ...p, error: 'sin_match_activo' });
      continue;
    }
    const saldoAntes = money(c.saldo_pendiente);
    const pago = money(p.pago);
    if (pago > saldoAntes + 0.01) {
      erroresPrep.push({
        ...p,
        codigo: c.codigo,
        error: `pago ${pago} > saldo ${saldoAntes}`,
      });
      continue;
    }
    const saldoDespues = money(saldoAntes - pago);
    if (
      Number.isFinite(p.saldo_form) &&
      Math.abs(p.saldo_form - saldoDespues) > 1.01
    ) {
      erroresPrep.push({
        ...p,
        codigo: c.codigo,
        error: `descuadre form ${p.saldo_form} vs post ${saldoDespues}`,
      });
      continue;
    }
    c.saldo_pendiente = saldoDespues;
    planCobros.push({
      i: p.i,
      fecha_pago: FECHA_PAGO,
      codigo: c.codigo,
      prestamo_id: c.prestamo_id,
      nombre_form: p.nombre_form,
      nombre_nube: c.nombre_completo,
      pago,
      saldo_antes: saldoAntes,
      saldo_despues: saldoDespues,
      liquidacion: saldoDespues <= 0.01,
      es_admin: isJuanCarlosAdmin(p.usuario),
      cobrador_asignado_id: c.cobrador_id,
      usuario_form: p.usuario,
      omitir_ya: !!yaMap.get(c.prestamo_id),
      obs: p.obs,
    });
  }

  const planRenov = [];
  for (const r of RECIBOS_RENOV) {
    const c = byCodigo.get(r.codigo);
    if (!c) {
      erroresPrep.push({ ...r, error: 'activo no encontrado para renovar' });
      continue;
    }
    // Recargar saldo real (no tocar memoria de cobros del mismo día sobre mismos no-renov)
    const fresh = await query(
      `SELECT p.id, p.saldo_pendiente, p.dias_de_cobro, c.cobrador_id, c.id AS codigo
       FROM Prestamos p JOIN Clientes c ON c.id = p.cliente_id
       WHERE c.id = ? AND p.deleted_at IS NULL AND p.estado = 'Activo' LIMIT 1`,
      [r.codigo]
    );
    if (!fresh.length) {
      erroresPrep.push({ ...r, error: 'activo no encontrado' });
      continue;
    }
    const saldo = money(fresh[0].saldo_pendiente);
    if (saldo <= 0.01) {
      erroresPrep.push({ ...r, error: 'sin saldo — no renovación' });
      continue;
    }
    if (r.monto + 0.01 < saldo) {
      erroresPrep.push({ ...r, error: `monto ${r.monto} < saldo ${saldo}` });
      continue;
    }
    // Check ya renovado hoy con ese recibo
    const yaRecibo = await query(
      `SELECT id FROM Prestamos WHERE numero_recibo_fisico = ? AND deleted_at IS NULL LIMIT 1`,
      [r.recibo]
    );
    if (yaRecibo.length) {
      erroresPrep.push({ ...r, error: `recibo ${r.recibo} ya existe en nube` });
      continue;
    }
    const split = splitPlazo(r.plazo_total);
    const dias = parseDias(fresh[0].dias_de_cobro);
    const calc = calcularCuotaYDistribucion(r.monto, split.plazo_base, dias, TASA_MENSUAL);
    planRenov.push({
      ...r,
      ...split,
      saldo_anterior: saldo,
      efectivo: money(r.monto - saldo),
      prestamo_anterior_id: fresh[0].id,
      cliente_id: fresh[0].codigo,
      cobrador_id: fresh[0].cobrador_id,
      dias_json: diasJson(fresh[0].dias_de_cobro),
      tasa: calc.tasaInteresAplicada,
      total: calc.montoTotalPagar,
      cuota: calc.cuotaSemanalBase,
      fecha_renov: FECHA_RENOV,
      fecha_desembolso: DIA,
    });
  }

  if (!APPLY) {
    console.log(
      JSON.stringify(
        {
          dry_run: true,
          cobros_plan: planCobros.length,
          sum_cobros: money(planCobros.reduce((s, x) => s + x.pago, 0)),
          excluidos_renov: excluidosForm,
          renov: planRenov.map((r) => ({
            codigo: r.codigo,
            recibo: r.recibo,
            saldo: r.saldo_anterior,
            monto: r.monto,
            efectivo: r.efectivo,
            total: r.total,
            tasa: r.tasa,
            base_prorroga: `${r.plazo_base}+${r.semanas_prorroga}`,
          })),
          erroresPrep,
          msg: 'CONFIRM_APLICAR_10_8=yes para aplicar',
        },
        null,
        2
      )
    );
    await pool.end();
    return;
  }

  if (!adminUser) throw new Error('Admin no encontrado');
  if (erroresPrep.length) {
    console.error('Abortado por errores prep', JSON.stringify(erroresPrep, null, 2));
    await pool.end();
    process.exit(1);
  }

  const conn = await getConnection();
  const cobrosAplicados = [];
  const renovAplicadas = [];
  const errores = [];

  try {
    for (const row of planCobros) {
      if (row.omitir_ya) {
        cobrosAplicados.push({ ...row, status: 'omitido_ya_pago_dia' });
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
          errores.push({ tipo: 'cobro', codigo: row.codigo, error: 'no activo' });
          continue;
        }
        const prestamo = pr[0];
        const saldoAntes = money(prestamo.saldo_pendiente);
        if (row.pago > saldoAntes + 0.01) {
          await conn.rollback();
          errores.push({
            tipo: 'cobro',
            codigo: row.codigo,
            error: `pago>saldo ${saldoAntes}`,
          });
          continue;
        }
        const [dup] = await conn.execute(
          `SELECT id FROM Pagos WHERE prestamo_id = ? AND deleted_at IS NULL
             AND fecha_pago >= ? AND fecha_pago < ? LIMIT 1`,
          [row.prestamo_id, inicio, fin]
        );
        if (dup.length) {
          await conn.rollback();
          cobrosAplicados.push({ ...row, status: 'omitido_dup' });
          continue;
        }
        const esAdmin = row.es_admin;
        const cobradorRegistro = esAdmin
          ? adminUser.id
          : row.cobrador_asignado_id || adminUser.id;
        const pagoId = uuidv4();
        await conn.execute(
          `INSERT INTO Pagos (
             id, prestamo_id, cobrador_id, monto_pagado, fecha_pago,
             latitud, longitud, registrado_por_admin, operador_id, is_synced
           ) VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?, 1)`,
          [
            pagoId,
            row.prestamo_id,
            cobradorRegistro,
            row.pago,
            FECHA_PAGO,
            esAdmin ? 1 : 0,
            esAdmin ? adminUser.id : null,
          ]
        );
        const liquidacion = row.pago >= saldoAntes - 0.01;
        const saldoRestante = await actualizarPrestamoTrasCobro(conn, row.prestamo_id, {
          esLiquidacion: liquidacion,
          prestamo,
          montoEfectivo: row.pago,
        });
        await conn.commit();
        cobrosAplicados.push({
          ...row,
          status: 'ok',
          saldo_despues: money(saldoRestante),
          liquidacion: !!liquidacion,
          pago_id: pagoId,
        });
      } catch (e) {
        try {
          await conn.rollback();
        } catch {
          /* */
        }
        errores.push({ tipo: 'cobro', codigo: row.codigo, error: e.message });
      }
    }

    for (const r of planRenov) {
      try {
        await conn.beginTransaction();
        const [pr] = await conn.execute(
          `SELECT p.*, c.cobrador_id, c.id AS cliente_id FROM Prestamos p
           JOIN Clientes c ON c.id = p.cliente_id
           WHERE p.id = ? AND p.deleted_at IS NULL AND p.estado = 'Activo' LIMIT 1`,
          [r.prestamo_anterior_id]
        );
        if (!pr.length) {
          await conn.rollback();
          errores.push({ tipo: 'renov', codigo: r.codigo, error: 'no activo' });
          continue;
        }
        const ant = pr[0];
        const saldoAnt = money(ant.saldo_pendiente);
        if (saldoAnt <= 0.01) {
          await conn.rollback();
          errores.push({ tipo: 'renov', codigo: r.codigo, error: 'ya sin saldo' });
          continue;
        }
        if (Math.abs(saldoAnt - r.saldo_anterior) > 1.01) {
          await conn.rollback();
          errores.push({
            tipo: 'renov',
            codigo: r.codigo,
            error: `saldo cambió ${saldoAnt} vs plan ${r.saldo_anterior}`,
          });
          continue;
        }

        const pagoId = uuidv4();
        const nuevoId = uuidv4();
        const logId = uuidv4();
        const cobradorCumpl = ant.cobrador_id || r.cobrador_id || adminUser.id;

        // Pago real del día = saldo pendiente viejo (cuenta en cobros)
        await conn.execute(
          `INSERT INTO Pagos (
             id, prestamo_id, cobrador_id, monto_pagado, fecha_pago,
             latitud, longitud, registrado_por_admin, operador_id, is_synced
           ) VALUES (?, ?, ?, ?, ?, 0, 0, 0, ?, 1)`,
          [pagoId, ant.id, cobradorCumpl, saldoAnt, FECHA_RENOV, adminUser.id]
        );
        await conn.execute(
          `UPDATE Prestamos SET estado = 'Pagado', saldo_pendiente = 0, updated_at = NOW(), is_synced = 1 WHERE id = ?`,
          [ant.id]
        );

        const dias = parseDias(ant.dias_de_cobro);
        const calc = calcularCuotaYDistribucion(r.monto, r.plazo_base, dias, TASA_MENSUAL);

        await conn.execute(
          `INSERT INTO Prestamos (
            id, cliente_id, monto_desembolsado, plazo_semanas, tasa_interes_aplicada,
            cuota_semanal_base, monto_total_pagar, saldo_pendiente, dias_de_cobro, periodicidad,
            renovacion_previa_id, estado, fecha_desembolso, numero_recibo_fisico,
            cobrador_registro_id, cobrador_entrega_id, is_synced
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'SEMANAL', ?, 'Activo', ?, ?, ?, ?, 1)`,
          [
            nuevoId,
            ant.cliente_id,
            r.monto,
            r.plazo_base,
            calc.tasaInteresAplicada,
            calc.cuotaSemanalBase,
            calc.montoTotalPagar,
            calc.montoTotalPagar,
            diasJson(ant.dias_de_cobro),
            ant.id,
            DIA,
            r.recibo,
            adminUser.id,
            cobradorCumpl,
          ]
        );

        await conn.execute(
          `INSERT INTO Renovaciones_Log (
            id, prestamo_anterior_id, prestamo_nuevo_id, saldo_pendiente_anterior, nuevo_desembolso,
            base_nominal, tasa_aplicada, monto_total_a_pagar, cuota_semanal, fecha_renovacion,
            cobrador_opero_id, cobrador_entrega_id, plazo_semanas, efectivo_entregar, is_synced
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
          [
            logId,
            ant.id,
            nuevoId,
            saldoAnt,
            r.monto,
            r.monto,
            calc.tasaInteresAplicada,
            calc.montoTotalPagar,
            calc.cuotaSemanalBase,
            FECHA_RENOV,
            adminUser.id,
            cobradorCumpl,
            r.plazo_base,
            money(r.monto - saldoAnt),
          ]
        );

        if (r.semanas_prorroga > 0) {
          await aplicarProrrogaEnNube(conn, {
            prestamo_id: nuevoId,
            semanas_extra: r.semanas_prorroga,
            comentario: `Recibo ${r.recibo} (10-ago): plazo ${r.plazo_total} = base ${r.plazo_base} @10%/mes + ${r.semanas_prorroga} prórroga`,
            operador_id: adminUser.id,
          });
        }

        await conn.commit();
        renovAplicadas.push({
          codigo: r.codigo,
          recibo: r.recibo,
          saldo_liquidado: saldoAnt,
          monto_recibo: r.monto,
          efectivo: money(r.monto - saldoAnt),
          plazo_base: r.plazo_base,
          prorroga: r.semanas_prorroga,
          total: calc.montoTotalPagar,
          cuota: calc.cuotaSemanalBase,
          tasa: calc.tasaInteresAplicada,
          pct_global: money(calc.tasaInteresAplicada * 100),
          prestamo_nuevo_id: nuevoId,
          prestamo_anterior_id: ant.id,
          pago_id: pagoId,
        });
      } catch (e) {
        try {
          await conn.rollback();
        } catch {
          /* */
        }
        errores.push({ tipo: 'renov', codigo: r.codigo, error: e.message });
      }
    }
  } finally {
    conn.release();
  }

  // Cierres
  const cierresHechos = [];
  const cierresYa = [];
  const cierresErr = [];
  const grupos = await query(
    `SELECT cobrador_id AS uid,
            COUNT(*) AS transacciones,
            COALESCE(SUM(monto_pagado), 0) AS monto
     FROM Pagos
     WHERE deleted_at IS NULL AND cobrador_id IS NOT NULL
       AND fecha_pago >= ? AND fecha_pago < ?
     GROUP BY cobrador_id`,
    [inicio, fin]
  );
  for (const g of grupos) {
    if (!g.uid) continue;
    try {
      const existente = await query(
        `SELECT id, monto_efectivo, transacciones FROM Cierre_Caja
         WHERE cobrador_id = ? AND deleted_at IS NULL AND DATE(fecha_cierre) = ?
         LIMIT 1`,
        [g.uid, DIA]
      );
      if (existente.length) {
        cierresYa.push({
          cobrador_id: g.uid,
          monto: Number(existente[0].monto_efectivo),
          transacciones: Number(existente[0].transacciones),
        });
        continue;
      }
      const id = uuidv4();
      const usr =
        (await query(`SELECT nombre_completo, email FROM Usuarios WHERE id = ? LIMIT 1`, [
          g.uid,
        ]))[0] || {};
      await query(
        `INSERT INTO Cierre_Caja (id, cobrador_id, fecha_cierre, monto_efectivo, transacciones, observaciones, is_synced)
         VALUES (?, ?, ?, ?, ?, ?, 1)`,
        [
          id,
          g.uid,
          FECHA_CIERRE,
          Number(g.monto),
          Number(g.transacciones),
          `Cierre post 10-ago: form cobros + pago renov. ${usr.nombre_completo || g.uid}`,
        ]
      );
      cierresHechos.push({
        cobrador_id: g.uid,
        nombre: usr.nombre_completo,
        email: usr.email,
        monto: Number(g.monto),
        transacciones: Number(g.transacciones),
        id,
      });
    } catch (e) {
      cierresErr.push({ cobrador_id: g.uid, error: e.message });
    }
  }

  try {
    await bumpCarteraVersion();
  } catch {
    /* */
  }

  const okCobros = cobrosAplicados.filter((c) => c.status === 'ok');
  const resumen = {
    apply: true,
    dia: DIA,
    cobros_ok: okCobros.length,
    cobros_monto: money(okCobros.reduce((s, x) => s + x.pago, 0)),
    cobros_omitidos: cobrosAplicados.filter((c) => c.status !== 'ok').length,
    renov_ok: renovAplicadas.length,
    renov: renovAplicadas,
    cierres: cierresHechos,
    cierres_ya: cierresYa,
    errores,
  };

  const wbOut = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wbOut, XLSX.utils.json_to_sheet([resumen]), 'Resumen');
  XLSX.utils.book_append_sheet(wbOut, XLSX.utils.json_to_sheet(cobrosAplicados), 'Cobros');
  XLSX.utils.book_append_sheet(
    wbOut,
    XLSX.utils.json_to_sheet(renovAplicadas.length ? renovAplicadas : [{ ok: 0 }]),
    'Renovaciones'
  );
  XLSX.utils.book_append_sheet(
    wbOut,
    XLSX.utils.json_to_sheet(cierresHechos.length ? cierresHechos : [{ ok: 0 }]),
    'Cierres'
  );
  if (errores.length) {
    XLSX.utils.book_append_sheet(wbOut, XLSX.utils.json_to_sheet(errores), 'Errores');
  }
  XLSX.writeFile(wbOut, OUT);

  console.log(JSON.stringify(resumen, null, 2));
  console.log('Excel:', OUT);
  await pool.end();
  if (errores.length) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

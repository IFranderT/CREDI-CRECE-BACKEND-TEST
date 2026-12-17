/**
 * Aplica pagos 3-8-26.xlsx + cierra cajas 1-ago y 3-ago en nube.
 *
 * Reglas pagos 3-ago:
 * - Juan Carlos Rodriguez → admin: cobrador_id=admin, operador_id=admin, registrado_por_admin=1
 * - Resto → cobrador_id = cobrador asignado del cliente en sistema
 * - Karina CC-114: se ignora descuadre del form (pago vs saldo nube)
 * - Liquidación: pago >= saldo − 0.01
 *
 * Cierres (solo cobrador_id, sin doble conteo):
 * - 2026-08-01 y 2026-08-03 para cada usuario con cobros ese día
 *
 *   CONFIRM_APLICAR_3_8=yes node src/scripts/aplicar-form-3-8-26-y-cierres.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const XLSX = require('xlsx');
const { v4: uuidv4 } = require('uuid');
const { getConnection, pool, query } = require('../config/db');
const { actualizarPrestamoTrasCobro } = require('../utils/registrarPagoNube');
const { bumpCarteraVersion } = require('../utils/carteraVersion');
const { rangoDiaLocal } = require('../utils/fechasSql');

const FILE = path.join(__dirname, '../../../3-8-26.xlsx');
const OUT = path.join(__dirname, '../../../Aplicacion_cobros_3-8-26.xlsx');
const FECHA = '2026-08-03';
const FECHA_SQL = '2026-08-03 12:00:00';
const APPLY = process.env.CONFIRM_APLICAR_3_8 === 'yes';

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

async function main() {
  const formRows = XLSX.utils.sheet_to_json(
    XLSX.readFile(FILE, { raw: true, cellDates: true }).Sheets['Respuestas de formulario 1'],
    { defval: null, raw: true }
  );

  const pagosForm = formRows
    .map((r, i) => ({
      i: i + 1,
      nombre_form: String(r['Nombre del Cliente'] || '').trim(),
      pago: Number(r['Pago: '] ?? r['Pago:'] ?? 0),
      saldo_form: Number(r['Saldo: '] ?? r['Saldo:'] ?? NaN),
      usuario: String(r.Usuario || '').trim(),
      id_form: r['ID del Cliente'],
    }))
    .filter((p) => p.pago > 0);

  // dedupe 235 if any remaining
  const seenIds = new Set();
  const pagosDedup = [];
  for (const p of pagosForm) {
    const key = String(Number(p.id_form));
    if (key === '235' && seenIds.has('235')) continue;
    seenIds.add(key);
    // only skip second 235; other ids can appear once
    if (key === '235') {
      /* keep first */
    }
    pagosDedup.push(p);
  }
  // Fix: only dedupe consecutive/multiple 235, not block other ids
  // recompute properly
  const deduped = [];
  const count235 = { n: 0 };
  for (const p of pagosForm) {
    if (Number(p.id_form) === 235) {
      count235.n += 1;
      if (count235.n > 1) continue;
    }
    deduped.push(p);
  }

  const cloud = await query(`
    SELECT c.id AS codigo, c.nombre_completo, c.cobrador_id,
           u.email AS cobrador_email, u.nombre_completo AS cobrador_nombre,
           p.id AS prestamo_id, p.saldo_pendiente, p.monto_total_pagar, p.estado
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

  const users = await query(`
    SELECT u.id, u.email, u.nombre_completo, u.rol_id, r.nombre AS rol
    FROM Usuarios u
    LEFT JOIN Roles r ON r.id = u.rol_id
    WHERE u.deleted_at IS NULL AND u.activo = 1
  `);
  const adminUser =
    users.find((a) => String(a.rol || '').toUpperCase() === 'ADMIN') ||
    users.find((a) => String(a.rol_id || '').toUpperCase().includes('ADMIN')) ||
    users.find((a) => /admin/i.test(String(a.email || ''))) ||
    null;

  const yaPagos = await query(`
    SELECT prestamo_id, COUNT(*) AS n
    FROM Pagos
    WHERE deleted_at IS NULL
      AND fecha_pago >= '2026-08-03 00:00:00' AND fecha_pago < '2026-08-04 00:00:00'
    GROUP BY prestamo_id
  `);
  const yaMap = new Map(yaPagos.map((r) => [r.prestamo_id, r]));

  const plan = [];
  const erroresPrep = [];
  for (const p of deduped) {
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
    const esAdminForm = isJuanCarlosAdmin(p.usuario);
    const saldoAntes = Number(c.saldo_pendiente);
    const pago = Number(p.pago);
    if (pago > saldoAntes + 0.01) {
      erroresPrep.push({ ...p, codigo: c.codigo, error: `pago ${pago} > saldo ${saldoAntes}` });
      continue;
    }
    const saldoDespues = Number(Math.max(0, saldoAntes - pago).toFixed(2));
    const liquidacion = saldoDespues <= 0.01;
    plan.push({
      i: p.i,
      nombre_form: p.nombre_form,
      nombre_nube: c.nombre_completo,
      codigo: c.codigo,
      prestamo_id: c.prestamo_id,
      cobrador_asignado_id: c.cobrador_id || null,
      cobrador_email: c.cobrador_email || null,
      pago,
      saldo_antes: saldoAntes,
      saldo_despues: liquidacion ? 0 : saldoDespues,
      liquidacion,
      usuario_form: p.usuario,
      es_admin: esAdminForm,
      omitir_ya_existe: !!yaMap.get(c.prestamo_id),
      karina: Number(p.id_form) === 114,
    });
  }

  if (!APPLY) {
    console.log(
      JSON.stringify(
        {
          dry_run: true,
          filas_form: pagosForm.length,
          filas_plan: plan.length,
          admin: adminUser && { id: adminUser.id, email: adminUser.email },
          admin_n: plan.filter((x) => x.es_admin).length,
          sum: Number(plan.reduce((s, x) => s + x.pago, 0).toFixed(2)),
          preparr: erroresPrep,
          mensaje: 'CONFIRM_APLICAR_3_8=yes para aplicar pagos y cierres 1-ago y 3-ago',
        },
        null,
        2
      )
    );
    await pool.end();
    return;
  }

  if (!adminUser) throw new Error('Usuario admin no encontrado');

  const conn = await getConnection();
  const aplicados = [];
  const omitidos = [];
  const errores = [];

  try {
    for (const row of plan) {
      if (row.omitir_ya_existe) {
        omitidos.push({ ...row, motivo: 'ya_tiene_pago_3_ago' });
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
        const prestamo = pr[0];
        const saldoAntes = Number(prestamo.saldo_pendiente);
        if (row.pago > saldoAntes + 0.01) {
          await conn.rollback();
          errores.push({ codigo: row.codigo, error: `pago>saldo ${saldoAntes}` });
          continue;
        }
        const [dup] = await conn.execute(
          `SELECT id FROM Pagos WHERE prestamo_id = ? AND deleted_at IS NULL
             AND fecha_pago >= '2026-08-03 00:00:00' AND fecha_pago < '2026-08-04 00:00:00' LIMIT 1`,
          [row.prestamo_id]
        );
        if (dup.length) {
          await conn.rollback();
          omitidos.push({ ...row, motivo: 'dup' });
          continue;
        }

        const esAdmin = row.es_admin;
        const cobradorRegistro = esAdmin ? adminUser.id : row.cobrador_asignado_id || adminUser.id;
        const operadorId = esAdmin ? adminUser.id : null;
        const pagoId = uuidv4();

        await conn.execute(
          `INSERT INTO Pagos (
             id, prestamo_id, cobrador_id, monto_pagado, fecha_pago,
             latitud, longitud, registrado_por_admin, operador_id, is_synced
           ) VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?, 1)`,
          [pagoId, row.prestamo_id, cobradorRegistro, row.pago, FECHA_SQL, esAdmin ? 1 : 0, operadorId]
        );

        const liquidacion = row.pago >= saldoAntes - 0.01;
        const saldoRestante = await actualizarPrestamoTrasCobro(conn, row.prestamo_id, {
          esLiquidacion: liquidacion,
          prestamo,
          montoEfectivo: row.pago,
        });

        await conn.commit();
        aplicados.push({
          i: row.i,
          codigo: row.codigo,
          nombre: row.nombre_nube,
          pago: row.pago,
          saldo_antes: saldoAntes,
          saldo_despues: Number(saldoRestante),
          liquidacion: !!liquidacion,
          es_admin: esAdmin,
          cobrador_id: cobradorRegistro,
          usuario_form: row.usuario_form,
          pago_id: pagoId,
          nota: esAdmin
            ? 'Cobro admin (caja admin)'
            : row.karina
              ? 'Karina: verdad nube'
              : 'Cobrador asignado',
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

  // —— Cierres 1-ago y 3-ago por cobrador_id ——
  const diasCierre = ['2026-08-01', '2026-08-03'];
  const cierresHechos = [];
  const cierresYa = [];
  const cierresErr = [];

  for (const dia of diasCierre) {
    const { inicio, fin } = rangoDiaLocal(dia);
    const grupos = await query(
      `SELECT cobrador_id AS uid,
              COUNT(*) AS transacciones,
              COALESCE(SUM(monto_pagado), 0) AS monto
       FROM Pagos
       WHERE deleted_at IS NULL
         AND cobrador_id IS NOT NULL
         AND fecha_pago >= ? AND fecha_pago < ?
       GROUP BY cobrador_id`,
      [inicio, fin]
    );

    for (const g of grupos) {
      const uid = g.uid;
      if (!uid) continue;
      try {
        const existente = await query(
          `SELECT id, monto_efectivo, transacciones FROM Cierre_Caja
           WHERE cobrador_id = ? AND deleted_at IS NULL
             AND DATE(fecha_cierre) = ?
           LIMIT 1`,
          [uid, dia]
        );
        if (existente.length) {
          cierresYa.push({
            dia,
            cobrador_id: uid,
            monto: Number(existente[0].monto_efectivo),
            transacciones: Number(existente[0].transacciones),
          });
          continue;
        }
        const monto = Number(g.monto);
        const trans = Number(g.transacciones);
        const id = uuidv4();
        const usrRows = await query(
          `SELECT nombre_completo, email FROM Usuarios WHERE id = ? LIMIT 1`,
          [uid]
        );
        const usr = usrRows[0] || {};
        const obs = `Cierre automatico post-carga form (${dia}). ${usr.nombre_completo || uid}`;
        await query(
          `INSERT INTO Cierre_Caja (id, cobrador_id, fecha_cierre, monto_efectivo, transacciones, observaciones, latitud, longitud, is_synced)
           VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, 1)`,
          [id, uid, `${dia} 18:00:00`, monto, trans, obs]
        );
        cierresHechos.push({
          dia,
          cobrador_id: uid,
          nombre: usr.nombre_completo || null,
          email: usr.email || null,
          monto,
          transacciones: trans,
          id,
        });
      } catch (e) {
        cierresErr.push({ dia, cobrador_id: uid, error: e.message });
      }
    }
  }

  await bumpCarteraVersion();

  const verif = await query(`
    SELECT COUNT(*) AS n, COALESCE(SUM(monto_pagado),0) AS total,
           SUM(CASE WHEN registrado_por_admin=1 THEN 1 ELSE 0 END) AS n_admin
    FROM Pagos
    WHERE deleted_at IS NULL
      AND fecha_pago >= '2026-08-03 00:00:00' AND fecha_pago < '2026-08-04 00:00:00'
  `);

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(aplicados), 'Aplicados');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(omitidos.length ? omitidos : [{ ok: 1 }]), 'Omitidos');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(errores.length ? errores : [{ ok: 1 }]), 'Errores');
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(cierresHechos.length ? cierresHechos : [{ ok: 1 }]),
    'Cierres_nuevos'
  );
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(cierresYa.length ? cierresYa : [{ ok: 1 }]),
    'Cierres_ya'
  );
  XLSX.writeFile(wb, OUT);

  console.log(
    JSON.stringify(
      {
        success: true,
        aplicados: aplicados.length,
        sum_aplicado: Number(aplicados.reduce((s, x) => s + x.pago, 0).toFixed(2)),
        liquidaciones: aplicados.filter((x) => x.liquidacion).length,
        admin_aplicados: aplicados.filter((x) => x.es_admin).length,
        omitidos: omitidos.length,
        errores: errores.length,
        verif_3ago: verif[0],
        cierres_nuevos: cierresHechos,
        cierres_ya_existian: cierresYa,
        cierres_err: cierresErr,
        excel: OUT,
      },
      null,
      2
    )
  );
  await pool.end();
}

main().catch(async (e) => {
  console.error(e);
  try {
    await pool.end();
  } catch {
    /* */
  }
  process.exit(1);
});

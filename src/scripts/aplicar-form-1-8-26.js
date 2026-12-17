/**
 * Aplica pagos 1-8-26.xlsx a la nube.
 *
 * Reglas:
 * - Juan Carlos Rodriguez (form) → registrado_por_admin=1, operador_id=admin, cobrador_id=asignado del cliente
 * - Resto → cobrador_id = cobrador asignado en sistema (no el usuario del form)
 * - Reynaldo CC-15: saldo verdad = nube; se aplica el pago 150 e ignora descuadre del form
 * - Liquidación: si pago >= saldo_nube − 0.01 → estado Pagado
 * - fecha_pago: 2026-08-01 (mediodía NI)
 *
 * Uso (aplicar):
 *   CONFIRM_APLICAR_1_8=yes node src/scripts/aplicar-form-1-8-26.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const XLSX = require('xlsx');
const { v4: uuidv4 } = require('uuid');
const { getConnection, pool, query } = require('../config/db');
const { actualizarPrestamoTrasCobro } = require('../utils/registrarPagoNube');
const { bumpCarteraVersion } = require('../utils/carteraVersion');

const FILE = path.join(__dirname, '../../../1-8-26.xlsx');
const OUT = path.join(__dirname, '../../../Aplicacion_cobros_1-8-26.xlsx');
const FECHA = '2026-08-01';
const FECHA_SQL = '2026-08-01 12:00:00';
const APPLY = process.env.CONFIRM_APLICAR_1_8 === 'yes';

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

  const admins = await query(`
    SELECT id, email, nombre_completo, rol_id
    FROM Usuarios
    WHERE deleted_at IS NULL AND activo = 1
  `);
  let adminUser =
    admins.find((a) => String(a.rol_id || '').toUpperCase().includes('ADMIN')) ||
    admins.find((a) => /admin/i.test(String(a.email || ''))) ||
    admins.find((a) => norm(a.nombre_completo).includes('ADMIN')) ||
    null;

  const yaPagos = await query(`
    SELECT prestamo_id, COUNT(*) AS n, SUM(monto_pagado) AS total
    FROM Pagos
    WHERE deleted_at IS NULL
      AND fecha_pago >= '2026-08-01 00:00:00' AND fecha_pago < '2026-08-02 00:00:00'
    GROUP BY prestamo_id
  `);
  const yaMap = new Map(yaPagos.map((r) => [r.prestamo_id, r]));

  // Preparar filas a aplicar
  const plan = [];
  const erroresPrep = [];
  for (const p of pagosForm) {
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
    const esReynaldo = String(c.codigo).toUpperCase() === 'CC-15';
    const saldoAntes = Number(c.saldo_pendiente);
    const pago = Number(p.pago);
    if (pago > saldoAntes + 0.01) {
      erroresPrep.push({
        ...p,
        codigo: c.codigo,
        error: `pago ${pago} > saldo ${saldoAntes}`,
      });
      continue;
    }
    const saldoDespues = Number(Math.max(0, saldoAntes - pago).toFixed(2));
    const liquidacion = saldoDespues <= 0.01;
    const ya = yaMap.get(c.prestamo_id);
    plan.push({
      i: p.i,
      nombre_form: p.nombre_form,
      nombre_nube: c.nombre_completo,
      codigo: c.codigo,
      prestamo_id: c.prestamo_id,
      cobrador_id: c.cobrador_id || null,
      cobrador_email: c.cobrador_email || null,
      cobrador_nombre: c.cobrador_nombre || null,
      pago,
      saldo_form: p.saldo_form,
      saldo_antes: saldoAntes,
      saldo_despues: liquidacion ? 0 : saldoDespues,
      liquidacion,
      usuario_form: p.usuario,
      es_admin: esAdminForm,
      reynaldo_override: esReynaldo,
      omitir_ya_existe: !!ya,
    });
  }

  const resumen = {
    dry_run: !APPLY,
    filas_form: pagosForm.length,
    plan: plan.length,
    admin_user: adminUser
      ? { id: adminUser.id, email: adminUser.email, nombre: adminUser.nombre_completo }
      : null,
    admin_registros: plan.filter((x) => x.es_admin).length,
    cobrador_registros: plan.filter((x) => !x.es_admin).length,
    liquidaciones: plan.filter((x) => x.liquidacion).length,
    reynaldo: plan.find((x) => x.reynaldo_override) || null,
    sum_pagos: Number(plan.reduce((s, x) => s + x.pago, 0).toFixed(2)),
    ya_existen: plan.filter((x) => x.omitir_ya_existe).length,
    prep_errores: erroresPrep.length,
  };

  if (!APPLY) {
    console.log(
      JSON.stringify(
        {
          resumen,
          mensaje: 'Dry-run. Para aplicar: CONFIRM_APLICAR_1_8=yes node src/scripts/aplicar-form-1-8-26.js',
          plan_sample: plan.slice(0, 5),
          admin_rows: plan.filter((x) => x.es_admin),
          reynaldo: plan.find((x) => x.reynaldo_override),
          erroresPrep,
        },
        null,
        2
      )
    );
    await pool.end();
    return;
  }

  if (!adminUser) {
    throw new Error('No se encontró usuario admin para operador_id de Juan Carlos');
  }

  const conn = await getConnection();
  const aplicados = [];
  const omitidos = [];
  const errores = [];

  try {
    for (const row of plan) {
      if (row.omitir_ya_existe) {
        omitidos.push({ ...row, motivo: 'ya_tiene_pago_1_ago' });
        continue;
      }
      try {
        await conn.beginTransaction();
        // re-read saldo
        const [pr] = await conn.execute(
          `SELECT * FROM Prestamos WHERE id = ? AND deleted_at IS NULL AND estado = 'Activo' LIMIT 1`,
          [row.prestamo_id]
        );
        if (!pr.length) {
          await conn.rollback();
          errores.push({ codigo: row.codigo, error: 'prestamo no activo al aplicar' });
          continue;
        }
        const prestamo = pr[0];
        const saldoAntes = Number(prestamo.saldo_pendiente);
        if (row.pago > saldoAntes + 0.01) {
          await conn.rollback();
          errores.push({
            codigo: row.codigo,
            error: `pago ${row.pago} > saldo ${saldoAntes} al aplicar`,
          });
          continue;
        }

        const [dup] = await conn.execute(
          `SELECT id FROM Pagos
           WHERE prestamo_id = ? AND deleted_at IS NULL
             AND fecha_pago >= '2026-08-01 00:00:00' AND fecha_pago < '2026-08-02 00:00:00'
           LIMIT 1`,
          [row.prestamo_id]
        );
        if (dup.length) {
          await conn.rollback();
          omitidos.push({ ...row, motivo: 'dup_al_aplicar' });
          continue;
        }

        const pagoId = uuidv4();
        const esAdmin = row.es_admin;
        const operadorId = esAdmin ? adminUser.id : null;
        const cobradorId = row.cobrador_id || null;
        // cobrador debe ser el asignado; si null, usar operador como último recurso
        const cobradorRegistro = cobradorId || operadorId;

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
            FECHA_SQL,
            esAdmin ? 1 : 0,
            operadorId,
          ]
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
          cobrador_email: row.cobrador_email,
          usuario_form: row.usuario_form,
          reynaldo_override: row.reynaldo_override,
          pago_id: pagoId,
          nota: row.reynaldo_override
            ? 'Saldo form ignorado; verdad nube'
            : esAdmin
              ? 'Cobro admin (Juan Carlos Rodriguez)'
              : 'Cobro cobrador asignado',
        });
      } catch (e) {
        try {
          await conn.rollback();
        } catch {
          /* */
        }
        errores.push({ codigo: row.codigo, nombre: row.nombre_nube, error: e.message });
      }
    }
  } finally {
    conn.release();
  }

  const version = await bumpCarteraVersion();

  // verify
  const verif = await query(`
    SELECT COUNT(*) AS n, COALESCE(SUM(monto_pagado),0) AS total,
           SUM(CASE WHEN registrado_por_admin=1 THEN 1 ELSE 0 END) AS n_admin
    FROM Pagos
    WHERE deleted_at IS NULL
      AND fecha_pago >= '2026-08-01 00:00:00' AND fecha_pago < '2026-08-02 00:00:00'
  `);

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(aplicados), 'Aplicados');
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(omitidos.length ? omitidos : [{ ok: 1 }]),
    'Omitidos'
  );
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(errores.length ? errores : [{ ok: 1 }]),
    'Errores'
  );
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(erroresPrep.length ? erroresPrep : [{ ok: 1 }]),
    'Prep_errores'
  );
  XLSX.writeFile(wb, OUT);

  console.log(
    JSON.stringify(
      {
        success: true,
        cartera_version: version,
        aplicados: aplicados.length,
        sum_aplicado: Number(aplicados.reduce((s, x) => s + x.pago, 0).toFixed(2)),
        liquidaciones: aplicados.filter((x) => x.liquidacion).length,
        admin_aplicados: aplicados.filter((x) => x.es_admin).length,
        omitidos: omitidos.length,
        errores: errores.length,
        verif_nube_1ago: verif[0],
        reynaldo: aplicados.find((x) => x.reynaldo_override) || null,
        admin_rows: aplicados.filter((x) => x.es_admin),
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

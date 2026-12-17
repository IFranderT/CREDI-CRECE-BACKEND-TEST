/**
 * Aplica 6/8/2026:
 * 1) Cobros form 6-8-26.xlsx (excluye IDs de renovación: 37,104,16,17,166)
 * 2) Renovaciones recibos WhatsApp (pago simulado del saldo + crédito nuevo)
 * 3) Crédito nuevo Jose Modesto Cardenas CC-272
 *
 * Interés: 10%/mes · 4 sem = 1 mes; semanas de más → Historial_Prorrogas.
 * Renovación: base/recibo = monto del recibo; efectivo = recibo − saldo;
 *             pago del saldo cierra el crédito anterior (cumplimiento cobrador).
 *
 *   CONFIRM_APLICAR_6_8=yes node src/scripts/aplicar-6-8-26-pagos-renov-nuevo.js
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
const { splitNombreCompleto } = require('../utils/cliente');

const FILE = path.join(__dirname, '../../../6-8-26.xlsx');
const OUT = path.join(__dirname, '../../../Aplicacion_6-8-26_pagos_renov_nuevo.xlsx');
const FECHA = '2026-08-06';
const FECHA_PAGO = '2026-08-06 12:00:00';
const FECHA_RENOV = '2026-08-06 15:00:00';
const FECHA_NUEVO = '2026-08-06 16:00:00';
const APPLY = process.env.CONFIRM_APLICAR_6_8 === 'yes';
const TASA_MENSUAL = 0.1;

/** En renovación el saldo se cierra con la simulación del recibo, no con la fila del form. */
const IDS_RENOVACION = new Set([37, 104, 16, 17, 166]);

const RECIBOS_RENOV = [
  { codigo: 'CC-37', recibo: '001957', nombre: 'Luis Enrique Rizo Espinoza', monto: 3500, plazo_total: 7 },
  { codigo: 'CC-104', recibo: '001958', nombre: 'Sayda Deyanira Talavera', monto: 7000, plazo_total: 11 },
  { codigo: 'CC-16', recibo: '001959', nombre: 'Reyna Yazmina Ramirez Castellon', monto: 20000, plazo_total: 13 },
  { codigo: 'CC-17', recibo: '001961', nombre: 'Reyna Isabel Gonzalez Blandon', monto: 30000, plazo_total: 10 },
  { codigo: 'CC-166', recibo: '001962', nombre: 'Doris Patricia Talavera Alaniz', monto: 12000, plazo_total: 13 },
];

const NUEVO = {
  codigo: 'CC-272',
  recibo: '001960',
  nombre: 'Jose Modesto Cardenas',
  cedula: '3221506700000R',
  monto: 4000,
  plazo_total: 8,
  nota: 'abono en el mercado',
};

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
  if (n < 4) {
    return { plazo_total: n, plazo_base: n, semanas_prorroga: 0, meses: n / 4 };
  }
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
  const cobrador1 =
    users.find((u) => /cobrador1/i.test(String(u.email || ''))) ||
    users.find((u) => /cobrador.?1/i.test(String(u.nombre_completo || ''))) ||
    null;

  const cloud = await query(`
    SELECT c.id AS codigo, c.nombre_completo, c.cobrador_id, c.cedula,
           u.email AS cobrador_email, u.nombre_completo AS cobrador_nombre,
           p.id AS prestamo_id, p.saldo_pendiente, p.monto_total_pagar, p.estado,
           p.dias_de_cobro, p.monto_desembolsado, p.plazo_semanas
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

  // ── Form 6-8 ──
  const wbFile = XLSX.readFile(FILE, { raw: true, cellDates: true });
  const sheetName = wbFile.SheetNames[0];
  const formRows = XLSX.utils.sheet_to_json(wbFile.Sheets[sheetName], { defval: null, raw: true });
  const pagosForm = formRows
    .map((r, i) => ({
      i: i + 1,
      nombre_form: String(r['Nombre del Cliente'] || '').trim(),
      pago: Number(r['Pago: '] ?? r['Pago:'] ?? 0),
      saldo_form: Number(r['Saldo: '] ?? r['Saldo:'] ?? NaN),
      usuario: String(r.Usuario || '').trim(),
      id_form: r['ID del Cliente'],
      obs: r.Observaciones || null,
    }))
    .filter((p) => p.pago > 0);

  const { inicio, fin } = rangoDiaLocal(FECHA);
  const yaPagos = await query(
    `SELECT prestamo_id, COUNT(*) AS n FROM Pagos
     WHERE deleted_at IS NULL AND fecha_pago >= ? AND fecha_pago < ?
     GROUP BY prestamo_id`,
    [inicio, fin]
  );
  const yaMap = new Map(yaPagos.map((r) => [r.prestamo_id, r]));

  const planCobros = [];
  const excluidosForm = [];
  const erroresPrep = [];

  for (const p of pagosForm) {
    const idNum = Number(p.id_form);
    if (IDS_RENOVACION.has(idNum)) {
      excluidosForm.push({
        ...p,
        motivo: 'renovacion_recibo',
        nota: 'Saldo se cierra con simulación de renovación (recibo físico)',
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
    let pago = money(p.pago);
    // Victor CC-5: form saldo mal escrito; contabilidad 6,875 post-pago
    if (idNum === 5 && money(p.saldo_form) === 100 && Math.abs(saldoAntes - 6975) < 1) {
      // pago 100 ok, no forzar saldo form
    }
    if (pago > saldoAntes + 0.01) {
      erroresPrep.push({ ...p, codigo: c.codigo, error: `pago ${pago} > saldo ${saldoAntes}` });
      continue;
    }
    const saldoDespues = money(Math.max(0, saldoAntes - pago));
    planCobros.push({
      i: p.i,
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
      cobrador_email: c.cobrador_email,
      usuario_form: p.usuario,
      omitir_ya: !!yaMap.get(c.prestamo_id),
      obs: p.obs,
    });
  }

  // ── Renovaciones ──
  const planRenov = [];
  for (const r of RECIBOS_RENOV) {
    const c = byCodigo.get(r.codigo);
    if (!c) {
      erroresPrep.push({ ...r, error: 'activo no encontrado para renovar' });
      continue;
    }
    const saldo = money(c.saldo_pendiente);
    if (saldo <= 0.01) {
      erroresPrep.push({ ...r, error: 'sin saldo — no renovación' });
      continue;
    }
    if (r.monto + 0.01 < saldo) {
      erroresPrep.push({ ...r, error: `monto ${r.monto} < saldo ${saldo}` });
      continue;
    }
    const split = splitPlazo(r.plazo_total);
    const dias = parseDias(c.dias_de_cobro);
    const calc = calcularCuotaYDistribucion(r.monto, split.plazo_base, dias, TASA_MENSUAL);
    planRenov.push({
      ...r,
      ...split,
      saldo_anterior: saldo,
      efectivo: money(r.monto - saldo),
      prestamo_anterior_id: c.prestamo_id,
      cliente_id: c.codigo,
      cobrador_id: c.cobrador_id,
      dias_json: diasJson(c.dias_de_cobro),
      dias_arr: dias,
      tasa: calc.tasaInteresAplicada,
      total: calc.montoTotalPagar,
      cuota: calc.cuotaSemanalBase,
      interes: calc.interesTotal,
    });
  }

  // ── Nuevo ──
  const splitNuevo = splitPlazo(NUEVO.plazo_total);
  const calcNuevo = calcularCuotaYDistribucion(
    NUEVO.monto,
    splitNuevo.plazo_base,
    ['LUNES'],
    TASA_MENSUAL
  );
  const yaCliente272 = await query(
    `SELECT id, nombre_completo FROM Clientes WHERE id = ? AND deleted_at IS NULL LIMIT 1`,
    [NUEVO.codigo]
  );
  const planNuevo = {
    ...NUEVO,
    ...splitNuevo,
    tasa: calcNuevo.tasaInteresAplicada,
    total: calcNuevo.montoTotalPagar,
    cuota: calcNuevo.cuotaSemanalBase,
    cobrador_id: cobrador1?.id || null,
    cliente_existe: yaCliente272.length > 0,
  };

  if (!APPLY) {
    console.log(
      JSON.stringify(
        {
          dry_run: true,
          dia: FECHA,
          cobros_form_plan: planCobros.length,
          sum_cobros_form: money(planCobros.reduce((s, x) => s + x.pago, 0)),
          excluidos_por_renov: excluidosForm.length,
          excluidos_detalle: excluidosForm.map((e) => ({
            id: e.id_form,
            nombre: e.nombre_form,
            pago: e.pago,
            motivo: e.motivo,
          })),
          renovaciones: planRenov.map((r) => ({
            codigo: r.codigo,
            recibo: r.recibo,
            saldo_ant: r.saldo_anterior,
            monto_recibo: r.monto,
            efectivo: r.efectivo,
            plazo_base: r.plazo_base,
            prorroga: r.semanas_prorroga,
            tasa: r.tasa,
            total: r.total,
            cuota: r.cuota,
          })),
          nuevo: planNuevo,
          erroresPrep,
          admin: adminUser && { id: adminUser.id, email: adminUser.email },
          mensaje: 'CONFIRM_APLICAR_6_8=yes para aplicar',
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
    console.error('Abortado por errores prep', erroresPrep);
    await pool.end();
    process.exit(1);
  }

  const conn = await getConnection();
  const cobrosAplicados = [];
  const renovAplicadas = [];
  const errores = [];
  let nuevoAplicado = null;

  try {
    // 1) Cobros form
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
          errores.push({ tipo: 'cobro', codigo: row.codigo, error: `pago>saldo ${saldoAntes}` });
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
        const cobradorRegistro = esAdmin ? adminUser.id : row.cobrador_asignado_id || adminUser.id;
        const pagoId = uuidv4();
        await conn.execute(
          `INSERT INTO Pagos (
             id, prestamo_id, cobrador_id, monto_pagado, fecha_pago,
             latitud, longitud, registrado_por_admin, operador_id, is_synced
           ) VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?, 1)`,
          [pagoId, row.prestamo_id, cobradorRegistro, row.pago, FECHA_PAGO, esAdmin ? 1 : 0, esAdmin ? adminUser.id : null]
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
          cobrador_registro: cobradorRegistro,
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

    // 2) Renovaciones
    for (const r of planRenov) {
      try {
        await conn.beginTransaction();
        const [pr] = await conn.execute(
          `SELECT p.*, c.cobrador_id FROM Prestamos p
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
        if (Math.abs(saldoAnt - r.saldo_anterior) > 1) {
          // recaptar
        }
        if (saldoAnt <= 0.01) {
          await conn.rollback();
          errores.push({ tipo: 'renov', codigo: r.codigo, error: 'ya sin saldo' });
          continue;
        }

        const pagoId = uuidv4();
        const nuevoId = uuidv4();
        const logId = uuidv4();
        const cobradorCumpl = ant.cobrador_id || r.cobrador_id || adminUser.id;

        // Pago simulado del saldo → cumplimiento cobrador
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
            FECHA,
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
            comentario: `Recibo ${r.recibo} (6/8): plazo ${r.plazo_total} sem = producto ${r.plazo_base} @10%/mes + ${r.semanas_prorroga} prórroga`,
            operador_id: adminUser.id,
          });
        }

        await conn.commit();
        renovAplicadas.push({
          codigo: r.codigo,
          recibo: r.recibo,
          saldo_simulado: saldoAnt,
          monto_recibo: r.monto,
          efectivo: money(r.monto - saldoAnt),
          plazo_base: r.plazo_base,
          prorroga: r.semanas_prorroga,
          total: calc.montoTotalPagar,
          cuota: calc.cuotaSemanalBase,
          tasa: calc.tasaInteresAplicada,
          prestamo_nuevo_id: nuevoId,
          prestamo_anterior_id: ant.id,
          pago_simulado_id: pagoId,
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

    // 3) Cliente nuevo CC-272
    try {
      await conn.beginTransaction();
      const partes = splitNombreCompleto(NUEVO.nombre);
      if (!planNuevo.cliente_existe) {
        await conn.execute(
          `INSERT INTO Clientes (
            id, primer_nombre, segundo_nombre, primer_apellido, segundo_apellido,
            nombre_completo, cedula, documento_tipo, telefono, direccion,
            cobrador_id, is_synced
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 'nacional', NULL, ?, ?, 1)`,
          [
            NUEVO.codigo,
            partes.primer_nombre || 'Jose',
            partes.segundo_nombre || 'Modesto',
            partes.primer_apellido || 'Cardenas',
            partes.segundo_apellido || '',
            NUEVO.nombre.toUpperCase(),
            NUEVO.cedula,
            planNuevo.nota || null,
            planNuevo.cobrador_id,
          ]
        );
      }
      const [act] = await conn.execute(
        `SELECT id FROM Prestamos WHERE cliente_id = ? AND estado = 'Activo' AND deleted_at IS NULL LIMIT 1`,
        [NUEVO.codigo]
      );
      if (act.length) {
        await conn.rollback();
        errores.push({ tipo: 'nuevo', codigo: NUEVO.codigo, error: 'ya tiene activo' });
      } else {
        const nuevoId = uuidv4();
        const calc = calcularCuotaYDistribucion(
          NUEVO.monto,
          planNuevo.plazo_base,
          ['LUNES'],
          TASA_MENSUAL
        );
        await conn.execute(
          `INSERT INTO Prestamos (
            id, cliente_id, monto_desembolsado, plazo_semanas, tasa_interes_aplicada,
            cuota_semanal_base, monto_total_pagar, saldo_pendiente, dias_de_cobro, periodicidad,
            estado, fecha_desembolso, numero_recibo_fisico,
            cobrador_registro_id, cobrador_entrega_id, is_synced
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'SEMANAL', 'Activo', ?, ?, ?, ?, 1)`,
          [
            nuevoId,
            NUEVO.codigo,
            NUEVO.monto,
            planNuevo.plazo_base,
            calc.tasaInteresAplicada,
            calc.cuotaSemanalBase,
            calc.montoTotalPagar,
            calc.montoTotalPagar,
            JSON.stringify(['LUNES']),
            FECHA,
            NUEVO.recibo,
            adminUser.id,
            planNuevo.cobrador_id || adminUser.id,
          ]
        );
        if (planNuevo.semanas_prorroga > 0) {
          await aplicarProrrogaEnNube(conn, {
            prestamo_id: nuevoId,
            semanas_extra: planNuevo.semanas_prorroga,
            comentario: `Recibo ${NUEVO.recibo}: plazo ${NUEVO.plazo_total} = base ${planNuevo.plazo_base} + prórroga ${planNuevo.semanas_prorroga}`,
            operador_id: adminUser.id,
          });
        }
        await conn.commit();
        nuevoAplicado = {
          codigo: NUEVO.codigo,
          recibo: NUEVO.recibo,
          monto: NUEVO.monto,
          plazo_base: planNuevo.plazo_base,
          prorroga: planNuevo.semanas_prorroga,
          total: calc.montoTotalPagar,
          cuota: calc.cuotaSemanalBase,
          tasa: calc.tasaInteresAplicada,
          prestamo_id: nuevoId,
          cliente_creado: !planNuevo.cliente_existe,
        };
      }
    } catch (e) {
      try {
        await conn.rollback();
      } catch {
        /* */
      }
      errores.push({ tipo: 'nuevo', codigo: NUEVO.codigo, error: e.message });
    }
  } finally {
    conn.release();
  }

  // 4) Cierres por cobrador del día
  const cierresHechos = [];
  const cierresYa = [];
  const cierresErr = [];
  {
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
      const uid = g.uid;
      if (!uid) continue;
      try {
        const existente = await query(
          `SELECT id, monto_efectivo, transacciones FROM Cierre_Caja
           WHERE cobrador_id = ? AND deleted_at IS NULL AND DATE(fecha_cierre) = ?
           LIMIT 1`,
          [uid, FECHA]
        );
        if (existente.length) {
          cierresYa.push({
            cobrador_id: uid,
            monto: Number(existente[0].monto_efectivo),
            transacciones: Number(existente[0].transacciones),
          });
          continue;
        }
        const id = uuidv4();
        const usr = (await query(`SELECT nombre_completo, email FROM Usuarios WHERE id = ? LIMIT 1`, [uid]))[0] || {};
        await query(
          `INSERT INTO Cierre_Caja (id, cobrador_id, fecha_cierre, monto_efectivo, transacciones, observaciones, is_synced)
           VALUES (?, ?, ?, ?, ?, ?, 1)`,
          [
            id,
            uid,
            `${FECHA} 18:00:00`,
            Number(g.monto),
            Number(g.transacciones),
            `Cierre post 6/8 (form + sim. renov). ${usr.nombre_completo || uid}`,
          ]
        );
        cierresHechos.push({
          cobrador_id: uid,
          nombre: usr.nombre_completo,
          email: usr.email,
          monto: Number(g.monto),
          transacciones: Number(g.transacciones),
          id,
        });
      } catch (e) {
        cierresErr.push({ cobrador_id: uid, error: e.message });
      }
    }
  }

  try {
    await bumpCarteraVersion();
  } catch {
    /* */
  }

  const verif = await query(
    `SELECT COUNT(*) AS n, COALESCE(SUM(monto_pagado),0) AS total
     FROM Pagos WHERE deleted_at IS NULL AND fecha_pago >= ? AND fecha_pago < ?`,
    [inicio, fin]
  );

  const outWb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    outWb,
    XLSX.utils.json_to_sheet(cobrosAplicados.length ? cobrosAplicados : [{ ok: 1 }]),
    'Cobros_form'
  );
  XLSX.utils.book_append_sheet(
    outWb,
    XLSX.utils.json_to_sheet(excluidosForm.length ? excluidosForm : [{ ok: 1 }]),
    'Form_excluidos_renov'
  );
  XLSX.utils.book_append_sheet(
    outWb,
    XLSX.utils.json_to_sheet(renovAplicadas.length ? renovAplicadas : [{ ok: 1 }]),
    'Renovaciones'
  );
  XLSX.utils.book_append_sheet(
    outWb,
    XLSX.utils.json_to_sheet(nuevoAplicado ? [nuevoAplicado] : [{ ok: 0 }]),
    'Nuevo_CC272'
  );
  XLSX.utils.book_append_sheet(
    outWb,
    XLSX.utils.json_to_sheet(cierresHechos.length ? cierresHechos : [{ ok: 1 }]),
    'Cierres'
  );
  XLSX.utils.book_append_sheet(
    outWb,
    XLSX.utils.json_to_sheet(errores.length ? errores : [{ ok: 1 }]),
    'Errores'
  );
  XLSX.writeFile(outWb, OUT);

  console.log(
    JSON.stringify(
      {
        success: errores.length === 0,
        cobros_ok: cobrosAplicados.filter((x) => x.status === 'ok').length,
        sum_cobros: money(
          cobrosAplicados.filter((x) => x.status === 'ok').reduce((s, x) => s + Number(x.pago || 0), 0)
        ),
        renovaciones: renovAplicadas,
        nuevo: nuevoAplicado,
        cierres: cierresHechos,
        cierres_ya: cierresYa,
        verif_pagos_dia: verif[0],
        errores,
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

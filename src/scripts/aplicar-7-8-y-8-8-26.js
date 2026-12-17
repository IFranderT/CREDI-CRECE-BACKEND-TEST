/**
 * Aplica 7 y 8 ago 2026:
 * 1) Cobros form 7-8-26.xlsx y 8-8-26.xlsx (excluye IDs renovación)
 * 2) Renovaciones recibos carpeta creditos 7-8 (pago real del saldo + nuevo crédito)
 * 3) Créditos nuevos CC-273…277 (códigos foto)
 * 4) Cierres de caja por cobrador por día
 *
 *   CONFIRM_APLICAR_7_8=yes node src/scripts/aplicar-7-8-y-8-8-26.js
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

const ROOT = path.join(__dirname, '../../..');
const OUT = path.join(ROOT, 'Aplicacion_7-8_y_8-8-26.xlsx');
const APPLY = process.env.CONFIRM_APLICAR_7_8 === 'yes';
const TASA_MENSUAL = 0.1;

const DIAS = [
  {
    dia: '2026-08-07',
    label: '7-ago',
    file: path.join(ROOT, '7-8-26.xlsx'),
    fecha_pago: '2026-08-07 12:00:00',
    fecha_renov: '2026-08-07 15:00:00',
    fecha_nuevo: '2026-08-07 16:00:00',
    fecha_cierre: '2026-08-07 18:00:00',
  },
  {
    dia: '2026-08-08',
    label: '8-ago',
    file: path.join(ROOT, '8-8-26.xlsx'),
    fecha_pago: '2026-08-08 12:00:00',
    fecha_renov: '2026-08-08 15:00:00',
    fecha_nuevo: '2026-08-08 16:00:00',
    fecha_cierre: '2026-08-08 18:00:00',
  },
];

/** Liquidación del form NO se aplica aparte: se cierra vía renovación (pago real del saldo). */
const IDS_RENOVACION = new Set([8, 11, 19, 33, 44, 133, 138, 232]);

const RECIBOS_RENOV = [
  { dia: '2026-08-07', codigo: 'CC-133', recibo: '001963', nombre: 'Johana Romero Olivas', monto: 8000, plazo_total: 11 },
  { dia: '2026-08-07', codigo: 'CC-11', recibo: '001964', nombre: 'Rosaura Cruz Peralta', monto: 5000, plazo_total: 7 },
  { dia: '2026-08-07', codigo: 'CC-232', recibo: '001967', nombre: 'Marling Castro Villagra /2', monto: 6500, plazo_total: 13 },
  { dia: '2026-08-07', codigo: 'CC-8', recibo: '001970', nombre: 'Sonia Martinez Meneses', monto: 6000, plazo_total: 12 },
  { dia: '2026-08-07', codigo: 'CC-19', recibo: '001971', nombre: 'Raul Rivera Gutierrez', monto: 6000, plazo_total: 7 },
  { dia: '2026-08-07', codigo: 'CC-33', recibo: '001972', nombre: 'Maria Lidia Ortiz Olivas', monto: 4000, plazo_total: 7 },
  { dia: '2026-08-08', codigo: 'CC-44', recibo: '001973', nombre: 'Katherine Acuna Lopez', monto: 10000, plazo_total: 9 },
  { dia: '2026-08-08', codigo: 'CC-138', recibo: '001974', nombre: 'Olivia Escalante Ortiz', monto: 23000, plazo_total: 9 },
];

const NUEVOS = [
  { dia: '2026-08-07', codigo: 'CC-273', recibo: '001965', nombre: 'Betzabeth Alioska Blandon Hernandez', cedula: '1611807971001V', monto: 5000, plazo_total: 7 },
  { dia: '2026-08-07', codigo: 'CC-274', recibo: '001966', nombre: 'Eva del Carmen Espinoza Gutierrez', cedula: '1611502600005A', monto: 10000, plazo_total: 4 },
  { dia: '2026-08-07', codigo: 'CC-275', recibo: '001968', nombre: 'Rosario Zavala Romero', cedula: '1610704630006F', monto: 3000, plazo_total: 8 },
  { dia: '2026-08-07', codigo: 'CC-276', recibo: '001969', nombre: 'Jacqueline del Carmen Sanchez', cedula: '0012003800055F', monto: 3000, plazo_total: 6 },
  { dia: '2026-08-08', codigo: 'CC-277', recibo: '001975', nombre: 'Jader Jose Quintero Amador', cedula: '1611408061001N', monto: 5000, plazo_total: 12 },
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
  const cobrador1 =
    users.find((u) => /cobrador1/i.test(String(u.email || ''))) ||
    users.find((u) => /vielka/i.test(String(u.nombre_completo || ''))) ||
    null;

  async function loadActivos() {
    const cloud = await query(`
      SELECT c.id AS codigo, c.nombre_completo, c.cobrador_id, c.cedula,
             u.email AS cobrador_email,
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
    return byCodigo;
  }

  let byCodigo = await loadActivos();
  const planCobros = [];
  const excluidosForm = [];
  const erroresPrep = [];

  for (const d of DIAS) {
    const { inicio, fin } = rangoDiaLocal(d.dia);
    const yaPagos = await query(
      `SELECT prestamo_id, COUNT(*) AS n FROM Pagos
       WHERE deleted_at IS NULL AND fecha_pago >= ? AND fecha_pago < ?
       GROUP BY prestamo_id`,
      [inicio, fin]
    );
    const yaMap = new Map(yaPagos.map((r) => [r.prestamo_id, r]));
    const form = loadForm(d.file);

    for (const p of form) {
      const idNum = Number(p.id_form);
      if (IDS_RENOVACION.has(idNum)) {
        excluidosForm.push({
          ...p,
          dia: d.dia,
          label: d.label,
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
        erroresPrep.push({ ...p, dia: d.dia, error: 'sin_match_activo' });
        continue;
      }
      const saldoAntes = money(c.saldo_pendiente);
      const pago = money(p.pago);
      if (pago > saldoAntes + 0.01) {
        erroresPrep.push({
          ...p,
          dia: d.dia,
          codigo: c.codigo,
          error: `pago ${pago} > saldo ${saldoAntes}`,
        });
        continue;
      }
      // Simular en memoria para 2º día del mismo cliente (cascada dry-run / plan)
      c.saldo_pendiente = money(saldoAntes - pago);

      planCobros.push({
        i: p.i,
        dia: d.dia,
        label: d.label,
        fecha_pago: d.fecha_pago,
        codigo: c.codigo,
        prestamo_id: c.prestamo_id,
        nombre_form: p.nombre_form,
        nombre_nube: c.nombre_completo,
        pago,
        saldo_antes: saldoAntes,
        saldo_despues: money(saldoAntes - pago),
        liquidacion: money(saldoAntes - pago) <= 0.01,
        es_admin: isJuanCarlosAdmin(p.usuario),
        cobrador_asignado_id: c.cobrador_id,
        usuario_form: p.usuario,
        omitir_ya: !!yaMap.get(c.prestamo_id),
        obs: p.obs,
      });
    }
  }

  // Renov plan (usa saldos reales actuales, no memoria de cobros aún no aplicados)
  byCodigo = await loadActivos();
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
    const meta = DIAS.find((x) => x.dia === r.dia);
    planRenov.push({
      ...r,
      ...split,
      saldo_anterior: saldo,
      efectivo: money(r.monto - saldo),
      prestamo_anterior_id: c.prestamo_id,
      cliente_id: c.codigo,
      cobrador_id: c.cobrador_id,
      dias_json: diasJson(c.dias_de_cobro),
      tasa: calc.tasaInteresAplicada,
      total: calc.montoTotalPagar,
      cuota: calc.cuotaSemanalBase,
      fecha_renov: meta.fecha_renov,
      fecha_desembolso: meta.dia,
    });
  }

  const planNuevos = [];
  for (const n of NUEVOS) {
    const split = splitPlazo(n.plazo_total);
    const calc = calcularCuotaYDistribucion(n.monto, split.plazo_base, ['LUNES'], TASA_MENSUAL);
    const yaCli = await query(
      `SELECT id FROM Clientes WHERE id = ? AND deleted_at IS NULL LIMIT 1`,
      [n.codigo]
    );
    const yaAct = await query(
      `SELECT id FROM Prestamos WHERE cliente_id = ? AND estado = 'Activo' AND deleted_at IS NULL LIMIT 1`,
      [n.codigo]
    );
    const meta = DIAS.find((x) => x.dia === n.dia);
    planNuevos.push({
      ...n,
      ...split,
      tasa: calc.tasaInteresAplicada,
      total: calc.montoTotalPagar,
      cuota: calc.cuotaSemanalBase,
      cobrador_id: cobrador1?.id || null,
      cliente_existe: yaCli.length > 0,
      ya_activo: yaAct.length > 0,
      fecha_desembolso: meta.dia,
      fecha_nuevo: meta.fecha_nuevo,
    });
    if (yaAct.length) {
      erroresPrep.push({ codigo: n.codigo, error: 'ya tiene activo' });
    }
  }

  if (!APPLY) {
    console.log(
      JSON.stringify(
        {
          dry_run: true,
          cobros_plan: planCobros.length,
          sum_cobros: money(planCobros.reduce((s, x) => s + x.pago, 0)),
          excluidos_renov: excluidosForm.length,
          renov: planRenov.map((r) => ({
            dia: r.dia,
            codigo: r.codigo,
            recibo: r.recibo,
            saldo: r.saldo_anterior,
            monto: r.monto,
            efectivo: r.efectivo,
            total: r.total,
            base_prorroga: `${r.plazo_base}+${r.semanas_prorroga}`,
          })),
          nuevos: planNuevos.map((n) => ({
            dia: n.dia,
            codigo: n.codigo,
            recibo: n.recibo,
            monto: n.monto,
            total: n.total,
            base_prorroga: `${n.plazo_base}+${n.semanas_prorroga}`,
          })),
          erroresPrep,
          msg: 'CONFIRM_APLICAR_7_8=yes para aplicar',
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
  const nuevosAplicados = [];
  const errores = [];

  try {
    // 1) Cobros form en orden 7 luego 8
    for (const row of planCobros) {
      if (row.omitir_ya) {
        cobrosAplicados.push({ ...row, status: 'omitido_ya_pago_dia' });
        continue;
      }
      try {
        await conn.beginTransaction();
        const meta = DIAS.find((x) => x.dia === row.dia);
        const { inicio, fin } = rangoDiaLocal(row.dia);
        const [pr] = await conn.execute(
          `SELECT * FROM Prestamos WHERE id = ? AND deleted_at IS NULL AND estado = 'Activo' LIMIT 1`,
          [row.prestamo_id]
        );
        if (!pr.length) {
          await conn.rollback();
          errores.push({ tipo: 'cobro', codigo: row.codigo, dia: row.dia, error: 'no activo' });
          continue;
        }
        const prestamo = pr[0];
        const saldoAntes = money(prestamo.saldo_pendiente);
        if (row.pago > saldoAntes + 0.01) {
          await conn.rollback();
          errores.push({
            tipo: 'cobro',
            codigo: row.codigo,
            dia: row.dia,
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
        const cobradorRegistro = esAdmin ? adminUser.id : row.cobrador_asignado_id || adminUser.id;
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
            meta.fecha_pago,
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
        errores.push({ tipo: 'cobro', codigo: row.codigo, dia: row.dia, error: e.message });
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
        if (saldoAnt <= 0.01) {
          await conn.rollback();
          errores.push({ tipo: 'renov', codigo: r.codigo, error: 'ya sin saldo' });
          continue;
        }

        const pagoId = uuidv4();
        const nuevoId = uuidv4();
        const logId = uuidv4();
        const cobradorCumpl = ant.cobrador_id || r.cobrador_id || adminUser.id;

        await conn.execute(
          `INSERT INTO Pagos (
             id, prestamo_id, cobrador_id, monto_pagado, fecha_pago,
             latitud, longitud, registrado_por_admin, operador_id, is_synced
           ) VALUES (?, ?, ?, ?, ?, 0, 0, 0, ?, 1)`,
          [pagoId, ant.id, cobradorCumpl, saldoAnt, r.fecha_renov, adminUser.id]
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
            r.fecha_desembolso,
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
            r.fecha_renov,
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
            comentario: `Recibo ${r.recibo} (${r.dia}): plazo ${r.plazo_total} = base ${r.plazo_base} @10%/mes + ${r.semanas_prorroga} prórroga`,
            operador_id: adminUser.id,
          });
        }

        await conn.commit();
        renovAplicadas.push({
          dia: r.dia,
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

    // 3) Nuevos
    for (const n of planNuevos) {
      try {
        await conn.beginTransaction();
        const partes = splitNombreCompleto(n.nombre);
        if (!n.cliente_existe) {
          await conn.execute(
            `INSERT INTO Clientes (
              id, primer_nombre, segundo_nombre, primer_apellido, segundo_apellido,
              nombre_completo, cedula, documento_tipo, telefono, direccion,
              cobrador_id, is_synced
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 'nacional', NULL, NULL, ?, 1)`,
            [
              n.codigo,
              partes.primer_nombre || n.nombre.split(' ')[0] || 'Cliente',
              partes.segundo_nombre || '',
              partes.primer_apellido || '',
              partes.segundo_apellido || '',
              n.nombre.toUpperCase(),
              n.cedula,
              n.cobrador_id,
            ]
          );
        }
        const [act] = await conn.execute(
          `SELECT id FROM Prestamos WHERE cliente_id = ? AND estado = 'Activo' AND deleted_at IS NULL LIMIT 1`,
          [n.codigo]
        );
        if (act.length) {
          await conn.rollback();
          errores.push({ tipo: 'nuevo', codigo: n.codigo, error: 'ya tiene activo' });
          continue;
        }
        const nuevoId = uuidv4();
        const calc = calcularCuotaYDistribucion(n.monto, n.plazo_base, ['LUNES'], TASA_MENSUAL);
        await conn.execute(
          `INSERT INTO Prestamos (
            id, cliente_id, monto_desembolsado, plazo_semanas, tasa_interes_aplicada,
            cuota_semanal_base, monto_total_pagar, saldo_pendiente, dias_de_cobro, periodicidad,
            estado, fecha_desembolso, numero_recibo_fisico,
            cobrador_registro_id, cobrador_entrega_id, is_synced
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'SEMANAL', 'Activo', ?, ?, ?, ?, 1)`,
          [
            nuevoId,
            n.codigo,
            n.monto,
            n.plazo_base,
            calc.tasaInteresAplicada,
            calc.cuotaSemanalBase,
            calc.montoTotalPagar,
            calc.montoTotalPagar,
            JSON.stringify(['LUNES']),
            n.fecha_desembolso,
            n.recibo,
            adminUser.id,
            n.cobrador_id || adminUser.id,
          ]
        );
        if (n.semanas_prorroga > 0) {
          await aplicarProrrogaEnNube(conn, {
            prestamo_id: nuevoId,
            semanas_extra: n.semanas_prorroga,
            comentario: `Recibo ${n.recibo}: plazo ${n.plazo_total} = base ${n.plazo_base} + prórroga ${n.semanas_prorroga}`,
            operador_id: adminUser.id,
          });
        }
        await conn.commit();
        nuevosAplicados.push({
          dia: n.dia,
          codigo: n.codigo,
          recibo: n.recibo,
          monto: n.monto,
          plazo_base: n.plazo_base,
          prorroga: n.semanas_prorroga,
          total: calc.montoTotalPagar,
          cuota: calc.cuotaSemanalBase,
          tasa: calc.tasaInteresAplicada,
          prestamo_id: nuevoId,
          cliente_creado: !n.cliente_existe,
        });
      } catch (e) {
        try {
          await conn.rollback();
        } catch {
          /* */
        }
        errores.push({ tipo: 'nuevo', codigo: n.codigo, error: e.message });
      }
    }
  } finally {
    conn.release();
  }

  // 4) Cierres por día
  const cierresHechos = [];
  const cierresYa = [];
  const cierresErr = [];
  for (const d of DIAS) {
    const { inicio, fin } = rangoDiaLocal(d.dia);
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
          [g.uid, d.dia]
        );
        if (existente.length) {
          cierresYa.push({
            dia: d.dia,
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
            d.fecha_cierre,
            Number(g.monto),
            Number(g.transacciones),
            `Cierre post ${d.label}: form cobros + pago renov. ${usr.nombre_completo || g.uid}`,
          ]
        );
        cierresHechos.push({
          dia: d.dia,
          cobrador_id: g.uid,
          nombre: usr.nombre_completo,
          email: usr.email,
          monto: Number(g.monto),
          transacciones: Number(g.transacciones),
          id,
        });
      } catch (e) {
        cierresErr.push({ dia: d.dia, cobrador_id: g.uid, error: e.message });
      }
    }
  }

  try {
    await bumpCarteraVersion();
  } catch {
    /* */
  }

  const verif = {};
  for (const d of DIAS) {
    const { inicio, fin } = rangoDiaLocal(d.dia);
    const v = await query(
      `SELECT COUNT(*) AS n, ROUND(COALESCE(SUM(monto_pagado),0),2) AS total
       FROM Pagos WHERE deleted_at IS NULL AND fecha_pago >= ? AND fecha_pago < ?`,
      [inicio, fin]
    );
    verif[d.dia] = v[0];
  }

  const xwb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    xwb,
    XLSX.utils.json_to_sheet([
      {
        cobros_ok: cobrosAplicados.filter((c) => c.status === 'ok').length,
        cobros_omitidos: cobrosAplicados.filter((c) => c.status !== 'ok').length,
        renov: renovAplicadas.length,
        nuevos: nuevosAplicados.length,
        cierres: cierresHechos.length,
        errores: errores.length,
        verif_7: JSON.stringify(verif['2026-08-07']),
        verif_8: JSON.stringify(verif['2026-08-08']),
      },
    ]),
    'Resumen'
  );
  XLSX.utils.book_append_sheet(
    xwb,
    XLSX.utils.json_to_sheet(cobrosAplicados.length ? cobrosAplicados : [{ ok: 1 }]),
    'Cobros'
  );
  XLSX.utils.book_append_sheet(
    xwb,
    XLSX.utils.json_to_sheet(renovAplicadas.length ? renovAplicadas : [{ ok: 1 }]),
    'Renov'
  );
  XLSX.utils.book_append_sheet(
    xwb,
    XLSX.utils.json_to_sheet(nuevosAplicados.length ? nuevosAplicados : [{ ok: 1 }]),
    'Nuevos'
  );
  XLSX.utils.book_append_sheet(
    xwb,
    XLSX.utils.json_to_sheet(
      cierresHechos.length || cierresYa.length
        ? [...cierresHechos.map((c) => ({ ...c, status: 'creado' })), ...cierresYa.map((c) => ({ ...c, status: 'ya' }))]
        : [{ ok: 1 }]
    ),
    'Cierres'
  );
  XLSX.utils.book_append_sheet(
    xwb,
    XLSX.utils.json_to_sheet(errores.length ? errores : [{ ok: 1, msg: 'sin errores' }]),
    'Errores'
  );
  XLSX.writeFile(xwb, OUT);

  console.log(
    JSON.stringify(
      {
        ok: errores.length === 0,
        cobros: {
          ok: cobrosAplicados.filter((c) => c.status === 'ok').length,
          omitidos: cobrosAplicados.filter((c) => c.status !== 'ok').length,
          sum_ok: money(
            cobrosAplicados.filter((c) => c.status === 'ok').reduce((s, x) => s + x.pago, 0)
          ),
        },
        renov: renovAplicadas,
        nuevos: nuevosAplicados,
        cierres: { hechos: cierresHechos.length, ya: cierresYa.length, err: cierresErr },
        verif_pagos_dia: verif,
        errores,
        excel: OUT,
      },
      null,
      2
    )
  );
  await pool.end();
  if (errores.length) process.exit(2);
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

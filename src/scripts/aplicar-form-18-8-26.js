/**
 * 18-ago-2026: cobros Accner+Albaro (todo calza) + renovación Keydi 002000
 * + cliente nuevo Julio 002001.
 *
 *   node src/scripts/aplicar-form-18-8-26.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const XLSX = require('xlsx');
const { v4: uuidv4 } = require('uuid');
const { getConnection, pool, query } = require('../config/db');
const { actualizarPrestamoTrasCobro } = require('../utils/registrarPagoNube');
const { calcularCuotaYDistribucion } = require('../utils/finanzasNube');
const { aplicarProrrogaEnNube } = require('../utils/prorrogasNube');
const { nextClienteId } = require('../utils/clienteId');
const { splitNombreCompleto } = require('../utils/cliente');
const { sincronizarRutaClienteAsignado } = require('../utils/rutas');
const { bumpCarteraVersion } = require('../utils/carteraVersion');
const { validarCedula } = require('../utils/cedulaNic');
const { rangoDiaLocal } = require('../utils/fechasSql');

const FILE = path.join(__dirname, '../../../18-8-26.xlsx');
const DIA = '2026-08-18';
const FECHA_PAGO = '2026-08-18 12:00:00';
const FECHA = '2026-08-18';
const FECHA_RENOV = '2026-08-18 15:00:00';
const TOL = 1.01;
const TASA = 0.1;
const COB1 = 'COB-mq879bqw';
const COB2 = 'COB-mq879qxc';
const ADMIN = 'USER-ADMIN-1';
const KEYDI = 43;

const JULIO = {
  nombre_completo: 'JULIO JOSUE HIDALGO AROSTEGUI',
  cedula: '1612310840004R',
  telefono: '86980176',
  direccion: 'Distribuidora San Luis 3 c al sur 1 c al este, Estelí',
  actividad_economica: 'Albañil',
  recibo: '002001',
  monto: 15000,
  pct: 20,
  plazo: 8,
  dias: ['MIERCOLES'],
};

const money = (n) => Number(Number(n || 0).toFixed(2));
const norm = (s) =>
  String(s || '')
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim();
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
      fila: i + 1,
      id: Number(r['ID del Cliente']),
      nombre: String(r['Nombre del Cliente'] || '').trim(),
      pago: money(r['Pago: '] ?? r['Pago:'] ?? 0),
      saldo_form: money(r['Saldo: '] ?? r['Saldo:'] ?? NaN),
      usuario: String(r.Usuario || '').trim(),
    }))
    .filter((p) => p.pago > 0);

  const cloud = await query(`
    SELECT c.id AS codigo, c.nombre_completo, c.cobrador_id,
           p.id AS prestamo_id, p.saldo_pendiente, p.estado, p.dias_de_cobro,
           p.monto_desembolsado, p.numero_recibo_fisico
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
    `SELECT prestamo_id FROM Pagos
     WHERE deleted_at IS NULL AND fecha_pago >= ? AND fecha_pago < ?`,
    [inicio, fin]
  );
  const yaSet = new Set(yaPagos.map((r) => r.prestamo_id));

  const plan = [];
  const omitidos = [];
  let keydiForm = null;
  for (const p of form) {
    if (p.id === KEYDI) {
      keydiForm = p;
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
    plan.push({
      codigo: c.codigo,
      prestamo_id: c.prestamo_id,
      nombre: c.nombre_completo,
      pago: p.pago,
      saldo_antes: saldoAntes,
      saldo_despues: post,
      cobrador_id: c.cobrador_id,
      omitir_ya: yaSet.has(c.prestamo_id),
    });
    if (!yaSet.has(c.prestamo_id)) c.saldo_pendiente = post;
  }

  if (omitidos.length) {
    console.error('ABORTADO descuadres', omitidos);
    await pool.end();
    process.exit(1);
  }

  const cob1 = await query(`SELECT id, nombre_completo FROM Usuarios WHERE id = ?`, [COB1]);
  const cob2 = await query(`SELECT id, nombre_completo FROM Usuarios WHERE id = ?`, [COB2]);
  if (!cob1.length || !cob2.length) throw new Error('cobrador no encontrado');

  const conn = await getConnection();
  const aplicados = [];
  const errores = [];
  let renov = null;
  let nuevo = null;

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

    if (errores.length) throw new Error(`cobros con error: ${JSON.stringify(errores)}`);

    // Renovación Keydi 002000
    const ya2000 = await query(
      `SELECT id FROM Prestamos WHERE numero_recibo_fisico = '002000' AND deleted_at IS NULL LIMIT 1`
    );
    if (ya2000.length) {
      renov = { status: 'ya_existe', id: ya2000[0].id };
    } else {
      await conn.beginTransaction();
      const [act] = await conn.execute(
        `SELECT p.*, c.cobrador_id FROM Prestamos p
         JOIN Clientes c ON c.id = p.cliente_id
         WHERE p.cliente_id = 'CC-43' AND p.deleted_at IS NULL AND p.estado = 'Activo'
         ORDER BY p.fecha_desembolso DESC LIMIT 1`
      );
      if (!act.length) throw new Error('Keydi sin activo para renovar');
      const viejo = act[0];
      const saldoAnt = money(viejo.saldo_pendiente);
      if (keydiForm && Math.abs(keydiForm.pago - saldoAnt) > TOL) {
        throw new Error(`Keydi form pago ${keydiForm.pago} != saldo ${saldoAnt}`);
      }
      const MONTO = 4000;
      const PLAZO_BASE = 6;
      const PRORROGA = 1;
      const dias = parseDias(viejo.dias_de_cobro);
      const calc = calcularCuotaYDistribucion(MONTO, PLAZO_BASE, dias, TASA);
      if (Math.abs(calc.montoTotalPagar - 4600) > 0.5) {
        throw new Error(`Keydi total ${calc.montoTotalPagar} != 4600`);
      }

      await conn.execute(
        `INSERT INTO Pagos (
           id, prestamo_id, cobrador_id, monto_pagado, fecha_pago,
           latitud, longitud, registrado_por_admin, operador_id, is_synced
         ) VALUES (?, ?, ?, ?, ?, 0, 0, 1, ?, 1)`,
        [uuidv4(), viejo.id, viejo.cobrador_id || COB2, saldoAnt, FECHA_PAGO, ADMIN]
      );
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
        ) VALUES (?, 'CC-43', ?, ?, ?, ?, ?, ?, ?, ?, 'SEMANAL', ?, 'Activo', ?, '002000', ?, ?, 1)`,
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
          FECHA,
          ADMIN,
          COB2,
        ]
      );
      await aplicarProrrogaEnNube(conn, {
        prestamo_id: nuevoId,
        semanas_extra: PRORROGA,
        comentario: 'Recibo 002000: 6 semanas base por 15% + 1 prórroga. Renovación con saldo.',
        operador_id: ADMIN,
      });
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
          FECHA_RENOV,
          COB2,
          COB2,
          PLAZO_BASE + PRORROGA,
          MONTO - saldoAnt,
        ]
      );
      await conn.commit();
      renov = {
        status: 'ok',
        codigo: 'CC-43',
        recibo: '002000',
        saldo_anterior: saldoAnt,
        efectivo: MONTO - saldoAnt,
        total: calc.montoTotalPagar,
        cuota: calc.cuotaSemanalBase,
        nuevoId,
      };
    }

    // Julio 002001
    const ya2001 = await query(
      `SELECT id, cliente_id FROM Prestamos WHERE numero_recibo_fisico = '002001' AND deleted_at IS NULL LIMIT 1`
    );
    if (ya2001.length) {
      nuevo = { status: 'ya_existe', ...ya2001[0] };
    } else {
      const calcJ = calcularCuotaYDistribucion(JULIO.monto, JULIO.plazo, JULIO.dias, TASA);
      const totalEsp = money(JULIO.monto * (1 + JULIO.pct / 100));
      if (Math.abs(calcJ.montoTotalPagar - totalEsp) > 0.5) {
        throw new Error(`Julio total ${calcJ.montoTotalPagar} != ${totalEsp}`);
      }
      const valCed = validarCedula(JULIO.cedula, { tipo: 'nacional' });
      if (!valCed.ok) throw new Error(valCed.error);
      const partes = splitNombreCompleto(JULIO.nombre_completo);

      await conn.beginTransaction();
      let codigo = await nextClienteId(conn);
      const [taken] = await conn.execute('SELECT id FROM Clientes WHERE id = ?', [codigo]);
      if (taken.length) codigo = await nextClienteId(conn);

      await conn.execute(
        `INSERT INTO Clientes (
          id, primer_nombre, segundo_nombre, primer_apellido, segundo_apellido,
          nombre_completo, cedula, documento_tipo, telefono, direccion, actividad_economica,
          cobrador_id, is_synced
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'nacional', ?, ?, ?, ?, 1)`,
        [
          codigo,
          partes.primer_nombre,
          partes.segundo_nombre,
          partes.primer_apellido,
          partes.segundo_apellido,
          JULIO.nombre_completo,
          valCed.cedula,
          JULIO.telefono,
          JULIO.direccion,
          JULIO.actividad_economica,
          COB1,
        ]
      );
      const prestamoId = uuidv4();
      await conn.execute(
        `INSERT INTO Prestamos (
          id, cliente_id, monto_desembolsado, plazo_semanas, tasa_interes_aplicada,
          cuota_semanal_base, monto_total_pagar, saldo_pendiente, frecuencia_semana,
          dias_de_cobro, periodicidad, estado, fecha_desembolso, numero_recibo_fisico,
          cobrador_registro_id, cobrador_entrega_id, is_synced
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'SEMANAL', 'Activo', ?, ?, ?, ?, 1)`,
        [
          prestamoId,
          codigo,
          JULIO.monto,
          JULIO.plazo,
          calcJ.tasaInteresAplicada,
          calcJ.cuotaSemanalBase,
          calcJ.montoTotalPagar,
          calcJ.montoTotalPagar,
          calcJ.frecuenciaSemanal || 1,
          JSON.stringify(JULIO.dias),
          FECHA,
          JULIO.recibo,
          ADMIN,
          COB1,
        ]
      );
      await sincronizarRutaClienteAsignado(codigo, COB1, cob1[0].nombre_completo, conn);
      await conn.commit();
      nuevo = {
        status: 'ok',
        codigo,
        recibo: JULIO.recibo,
        total: calcJ.montoTotalPagar,
        cuota: calcJ.cuotaSemanalBase,
        tasa: calcJ.tasaInteresAplicada,
        prestamoId,
      };
    }
  } catch (e) {
    try {
      await conn.rollback();
    } catch {
      /* */
    }
    throw e;
  } finally {
    conn.release();
  }

  await bumpCarteraVersion(null, [COB1, COB2]);

  const ok = aplicados.filter((x) => x.status === 'ok');
  console.log(
    JSON.stringify(
      {
        cobros_ok: ok.length,
        monto_cobros: money(ok.reduce((s, x) => s + x.pago, 0)),
        ya_dia: aplicados.filter((x) => x.status !== 'ok').length,
        errores,
        renov,
        nuevo,
      },
      null,
      2
    )
  );
  for (const r of ok) console.log(' OK', r.codigo, r.nombre, r.pago, '→', r.saldo_despues);
  await pool.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

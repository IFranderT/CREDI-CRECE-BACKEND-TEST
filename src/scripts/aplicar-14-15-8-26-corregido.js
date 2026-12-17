/**
 * Carga validada de 14–15 agosto 2026.
 *
 * Incluye:
 * - Cobros del formulario que aún no están en nube.
 * - Renovaciones 001983 (Angélica) y 001987–001996.
 * - Créditos nuevos 001986, 001991 y 001997.
 *
 * Reglas:
 * - % manda: 10% mensual = 4 semanas; el resto del papel es prórroga.
 * - Las filas de liquidación de renovaciones cierran el préstamo anterior;
 *   no se insertan por segunda vez como un cobro ordinario.
 * - CC-73 Angélica: el pago de C$120 del 15-ago se aplica al préstamo
 *   renovado 001983, creado el 13-ago.
 *
 * Uso:
 *   node src/scripts/aplicar-14-15-8-26-corregido.js
 *   CONFIRM_APLICAR_14_15=yes node src/scripts/aplicar-14-15-8-26-corregido.js
 */
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../../.env.nuevo') });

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
const FILE = path.join(ROOT, '14 y 15 agosto 2026.xlsx');
const OUT = path.join(ROOT, 'Aplicacion_14-15-8-26_corregida.xlsx');
const APPLY = process.env.CONFIRM_APLICAR_14_15 === 'yes';
const TASA_MENSUAL = 0.1;
const TOL = 1.01;

const RECIBOS = [
  {
    recibo: '001983',
    tipo: 'renov',
    fecha: '2026-08-13',
    codigo: 'CC-73',
    nombre: 'Angelica Fabiola Hernandez Munguia',
    monto: 4000,
    plazo_papel: 7,
    pct_papel: 15,
    dias: null, // conserva los días del préstamo anterior
    pago_posterior_form: { fecha: '2026-08-15', monto: 120 },
  },
  {
    recibo: '001986',
    tipo: 'nuevo',
    fecha: '2026-08-14',
    nombre: 'Denis Samuel Espinoza Gonzales',
    monto: 15000,
    plazo_papel: 13,
    pct_papel: 30,
    dias: ['SABADO'],
    cobrador: 'Cobrador 2',
    cedula: '243-090890-0000J',
    tel: '57762354',
  },
  {
    recibo: '001987',
    tipo: 'renov',
    fecha: '2026-08-14',
    codigo: 'CC-55',
    nombre: 'Irela Massiel Siles',
    monto: 12000,
    plazo_papel: 13,
    pct_papel: 30,
    dias: ['SABADO'],
  },
  {
    recibo: '001988',
    tipo: 'renov',
    fecha: '2026-08-14',
    codigo: 'CC-86',
    nombre: 'Juana Francisca Herrera Valdivia',
    monto: 8000,
    plazo_papel: 9,
    pct_papel: 20,
    dias: ['MARTES', 'SABADO'],
  },
  {
    recibo: '001989',
    tipo: 'renov',
    fecha: '2026-08-14',
    codigo: 'CC-217',
    nombre: 'Belkis Paola Torrez Arce',
    monto: 6000,
    plazo_papel: 10,
    pct_papel: 25,
    dias: ['15', '30'],
  },
  {
    recibo: '001990',
    tipo: 'renov',
    fecha: '2026-08-14',
    codigo: 'CC-70',
    nombre: 'Claudia Azucena Rodriguez',
    monto: 15000,
    plazo_papel: 7,
    pct_papel: 15,
    dias: ['MARTES', 'VIERNES'],
  },
  {
    recibo: '001991',
    tipo: 'nuevo',
    fecha: '2026-08-14',
    nombre: 'Martha Vanessa Gutierrez Ortega',
    monto: 4000,
    plazo_papel: 8,
    pct_papel: 20,
    dias: ['VIERNES'],
    cobrador: 'Vielka',
    cedula: '161-260994-0016W',
    tel: '58796699',
  },
  {
    recibo: '001992',
    tipo: 'renov',
    fecha: '2026-08-14',
    codigo: 'CC-16',
    nombre: 'Reyna Yasmina Ramirez Castellon',
    monto: 3400,
    plazo_papel: 7,
    pct_papel: 15,
    dias: ['LUNES', 'MARTES', 'MIERCOLES', 'JUEVES', 'VIERNES', 'SABADO'],
  },
  {
    recibo: '001993',
    tipo: 'renov',
    fecha: '2026-08-15',
    codigo: 'CC-210',
    nombre: 'Johanna Vanessa Sobalbarro Ubeda',
    monto: 12000,
    plazo_papel: 13,
    pct_papel: 30,
    dias: ['SABADO'],
  },
  {
    recibo: '001994',
    tipo: 'renov',
    fecha: '2026-08-15',
    codigo: 'CC-236',
    nombre: 'Niky Alexandra Solis Guerrero',
    monto: 10000,
    plazo_papel: 16,
    pct_papel: 40,
    dias: ['VIERNES'],
  },
  {
    recibo: '001995',
    tipo: 'renov',
    fecha: '2026-08-15',
    codigo: 'CC-212',
    nombre: 'Perla Azucena Estrada Arauz',
    monto: 5000,
    plazo_papel: 12,
    pct_papel: 30,
    dias: ['SABADO'],
  },
  {
    recibo: '001996',
    tipo: 'renov',
    fecha: '2026-08-15',
    codigo: 'CC-116',
    nombre: 'Olga Maria Martinez Gutierrez',
    monto: 15000,
    plazo_papel: 6,
    pct_papel: 10,
    dias: ['MIERCOLES', 'SABADO'],
  },
  {
    recibo: '001997',
    tipo: 'nuevo',
    fecha: '2026-08-15',
    nombre: 'Dannys Samael Cerda Peralta',
    monto: 5000,
    plazo_papel: 8,
    pct_papel: 20,
    dias: ['SABADO'],
    cobrador: 'Cobrador 2',
    cedula: '161-040389-0000U',
    tel: '58076923',
  },
];

const IDS_RENOV = new Set(
  RECIBOS.filter((r) => r.tipo === 'renov').map((r) => Number(String(r.codigo).replace(/\D/g, '')))
);

const money = (n) => Number(Number(n || 0).toFixed(2));

function parseFechaForm(timestamp) {
  const match = String(timestamp || '').match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (!match) return null;
  return `${match[3]}-${match[1].padStart(2, '0')}-${match[2].padStart(2, '0')}`;
}

function parseDias(raw) {
  if (Array.isArray(raw) && raw.length) return raw.map((d) => String(d).toUpperCase());
  try {
    const json = JSON.parse(raw);
    if (Array.isArray(json) && json.length) return json.map((d) => String(d).toUpperCase());
  } catch {
    // se usa el valor por defecto
  }
  return ['LUNES'];
}

function planRecibo(r) {
  const base = Math.round((Number(r.pct_papel) / 10) * 4);
  const plazoTotal = Math.floor(Number(r.plazo_papel));
  const prorroga = Math.max(0, plazoTotal - base);
  const total = money(Number(r.monto) * (1 + Number(r.pct_papel) / 100));
  return { base, plazoTotal, prorroga, total };
}

function horaMediodia(fecha) {
  return `${fecha} 12:00:00`;
}

async function buscarPrestamoPorRecibo(recibo) {
  const rows = await query(
    `SELECT id, cliente_id, estado, saldo_pendiente
     FROM Prestamos
     WHERE deleted_at IS NULL AND (numero_recibo_fisico = ? OR numero_recibo_fisico = ?)
     LIMIT 1`,
    [recibo, String(Number(recibo))]
  );
  return rows[0] || null;
}

async function siguienteCodigoCliente(conn) {
  const [rows] = await conn.execute(
    `SELECT MAX(CAST(SUBSTRING(id, 4) AS UNSIGNED)) AS maximo
     FROM Clientes WHERE id LIKE 'CC-%'`
  );
  return `CC-${Number(rows[0]?.maximo || 0) + 1}`;
}

async function main() {
  const wb = XLSX.readFile(FILE, { raw: true });
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: null, raw: true });
  const form = rows
    .map((r, index) => ({
      fila: index + 1,
      fecha: parseFechaForm(r.Timestamp),
      codigo: `CC-${Number(r['ID del Cliente'])}`,
      idNumero: Number(r['ID del Cliente']),
      nombre: String(r['Nombre del Cliente'] || '').trim(),
      monto: money(r['Pago:'] ?? r['Pago: '] ?? 0),
      saldoForm: money(r['Saldo:'] ?? r['Saldo: '] ?? NaN),
    }))
    .filter((r) => r.fecha && r.monto > 0);

  const usuarios = await query(
    `SELECT u.id, u.email, u.nombre_completo, r.nombre AS rol
     FROM Usuarios u LEFT JOIN Roles r ON r.id = u.rol_id
     WHERE u.deleted_at IS NULL AND u.activo = 1`
  );
  const admin =
    usuarios.find((u) => String(u.rol || '').toUpperCase() === 'ADMIN') ||
    usuarios.find((u) => /admin/i.test(String(u.email || '')));
  if (!admin) throw new Error('No se encontró un usuario administrador activo.');

  const clientesActivos = await query(
    `SELECT c.id AS codigo, c.nombre_completo, c.cobrador_id, p.id AS prestamo_id,
            p.saldo_pendiente, p.dias_de_cobro, p.estado
     FROM Clientes c
     JOIN Prestamos p ON p.cliente_id = c.id
     WHERE c.deleted_at IS NULL AND p.deleted_at IS NULL AND p.estado = 'Activo'`
  );
  const activoPorCodigo = new Map(clientesActivos.map((r) => [r.codigo, r]));

  const pagoFormOrdinario = form.filter((p) => !IDS_RENOV.has(p.idNumero));
  const preErrores = [];
  const planCobros = [];

  for (const p of pagoFormOrdinario) {
    const activo = activoPorCodigo.get(p.codigo);
    if (!activo) {
      preErrores.push({ tipo: 'cobro', codigo: p.codigo, fila: p.fila, error: 'sin préstamo activo' });
      continue;
    }
    if (p.monto > money(activo.saldo_pendiente) + TOL) {
      preErrores.push({
        tipo: 'cobro',
        codigo: p.codigo,
        fila: p.fila,
        error: `pago ${p.monto} supera saldo ${money(activo.saldo_pendiente)}`,
      });
      continue;
    }
    planCobros.push({ ...p, tipo: 'form_ordinario' });
  }

  const planRenov = [];
  const planNuevos = [];
  for (const recibo of RECIBOS) {
    const existe = await buscarPrestamoPorRecibo(recibo.recibo);
    const plan = planRecibo(recibo);
    if (recibo.tipo === 'nuevo') {
      planNuevos.push({ ...recibo, ...plan, existe });
      continue;
    }

    const activo = activoPorCodigo.get(recibo.codigo);
    let previoPagado = null;
    if (!activo && !existe) {
      const anteriores = await query(
        `SELECT p.id, p.saldo_pendiente, p.dias_de_cobro, p.fecha_desembolso, c.cobrador_id
         FROM Prestamos p JOIN Clientes c ON c.id = p.cliente_id
         WHERE p.cliente_id = ? AND p.deleted_at IS NULL AND p.estado = 'Pagado'
         ORDER BY p.fecha_desembolso DESC LIMIT 1`,
        [recibo.codigo]
      );
      previoPagado = anteriores[0] || null;
      if (!previoPagado) {
        preErrores.push({ tipo: 'renov', codigo: recibo.codigo, recibo: recibo.recibo, error: 'sin préstamo previo' });
      }
    }
    if (activo && recibo.codigo !== 'CC-73') {
      const lineaLiq = form.find((f) => f.idNumero === Number(recibo.codigo.replace(/\D/g, '')));
      if (!lineaLiq || Math.abs(lineaLiq.monto - money(activo.saldo_pendiente)) > TOL) {
        preErrores.push({
          tipo: 'renov',
          codigo: recibo.codigo,
          recibo: recibo.recibo,
          error: `liquidación form ${lineaLiq?.monto ?? 'ausente'} vs saldo ${money(activo.saldo_pendiente)}`,
        });
      }
    }
    planRenov.push({ ...recibo, ...plan, existe, activo, previoPagado });
  }

  // La fila CC-73 es el abono posterior al desembolso 001983, no una liquidación.
  const pagoAngelica = form.find((f) => f.idNumero === 73 && f.fecha === '2026-08-15' && f.monto === 120);
  if (!pagoAngelica) preErrores.push({ tipo: 'cobro', codigo: 'CC-73', error: 'no se encontró pago de 120 del 15-ago' });

  const resumenDry = {
    dry_run: !APPLY,
    cobros_form_ordinarios: planCobros.length,
    suma_cobros_form_ordinarios: money(planCobros.reduce((s, p) => s + p.monto, 0)),
    pago_angelica_post_renov: pagoAngelica && { monto: pagoAngelica.monto, saldo_form: pagoAngelica.saldoForm },
    renovaciones: planRenov.map((r) => ({
      recibo: r.recibo,
      codigo: r.codigo,
      monto: r.monto,
      total: r.total,
      base: r.base,
      prorroga: r.prorroga,
      existe: !!r.existe,
      saldo_anterior: r.activo ? money(r.activo.saldo_pendiente) : r.previoPagado ? 'ya liquidado' : null,
    })),
    nuevos: planNuevos.map((r) => ({
      recibo: r.recibo,
      nombre: r.nombre,
      monto: r.monto,
      total: r.total,
      base: r.base,
      prorroga: r.prorroga,
      existe: !!r.existe,
    })),
    errores_preparacion: preErrores,
  };

  if (!APPLY) {
    console.log(JSON.stringify({ ...resumenDry, mensaje: 'Use CONFIRM_APLICAR_14_15=yes para aplicar.' }, null, 2));
    await pool.end();
    return;
  }
  if (preErrores.length) {
    throw new Error(`Abortado: ${preErrores.length} validación(es) fallida(s). Revise la corrida sin confirmación.`);
  }

  const conn = await getConnection();
  const aplicado = { cobros: [], renovaciones: [], nuevos: [], omitidos: [], errores: [] };

  async function registrarPagoSiFalta({ clienteId, fecha, monto, etiqueta }) {
    const { inicio, fin } = rangoDiaLocal(fecha);
    const [activos] = await conn.execute(
      `SELECT p.*, c.cobrador_id
       FROM Prestamos p JOIN Clientes c ON c.id = p.cliente_id
       WHERE p.cliente_id = ? AND p.deleted_at IS NULL AND p.estado = 'Activo'
       ORDER BY p.fecha_desembolso DESC LIMIT 1`,
      [clienteId]
    );
    if (!activos.length) throw new Error(`${clienteId}: no tiene préstamo activo para ${etiqueta}`);
    const prestamo = activos[0];
    const [duplicados] = await conn.execute(
      `SELECT id FROM Pagos
       WHERE prestamo_id = ? AND deleted_at IS NULL AND fecha_pago >= ? AND fecha_pago < ?
         AND ABS(monto_pagado - ?) <= 1
       LIMIT 1`,
      [prestamo.id, inicio, fin, monto]
    );
    if (duplicados.length) {
      aplicado.omitidos.push({ tipo: 'cobro', clienteId, fecha, monto, motivo: 'pago ya registrado', etiqueta });
      return;
    }
    const saldo = money(prestamo.saldo_pendiente);
    if (monto > saldo + TOL) throw new Error(`${clienteId}: pago ${monto} supera saldo activo ${saldo}`);
    const pagoId = uuidv4();
    await conn.beginTransaction();
    try {
      await conn.execute(
        `INSERT INTO Pagos (
          id, prestamo_id, cobrador_id, monto_pagado, fecha_pago,
          latitud, longitud, registrado_por_admin, operador_id, is_synced
        ) VALUES (?, ?, ?, ?, ?, 0, 0, 1, ?, 1)`,
        [pagoId, prestamo.id, prestamo.cobrador_id || admin.id, monto, horaMediodia(fecha), admin.id]
      );
      const saldoDespues = await actualizarPrestamoTrasCobro(conn, prestamo.id, {
        esLiquidacion: monto >= saldo - TOL,
        prestamo,
        montoEfectivo: monto,
      });
      await conn.commit();
      aplicado.cobros.push({ clienteId, fecha, monto, saldo_antes: saldo, saldo_despues: money(saldoDespues), etiqueta });
    } catch (error) {
      await conn.rollback();
      throw error;
    }
  }

  async function insertarPrestamo({ clienteId, recibo, fecha, monto, base, plazoTotal, prorroga, dias, previoId, cobradorId }) {
    const calc = calcularCuotaYDistribucion(monto, base, dias, TASA_MENSUAL);
    const prestamoId = uuidv4();
    await conn.execute(
      `INSERT INTO Prestamos (
        id, cliente_id, monto_desembolsado, plazo_semanas, tasa_interes_aplicada,
        cuota_semanal_base, monto_total_pagar, saldo_pendiente, dias_de_cobro, periodicidad,
        renovacion_previa_id, estado, fecha_desembolso, numero_recibo_fisico,
        cobrador_registro_id, cobrador_entrega_id, is_synced
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'SEMANAL', ?, 'Activo', ?, ?, ?, ?, 1)`,
      [
        prestamoId,
        clienteId,
        monto,
        base,
        calc.tasaInteresAplicada,
        calc.cuotaSemanalBase,
        calc.montoTotalPagar,
        calc.montoTotalPagar,
        JSON.stringify(dias),
        previoId || null,
        fecha,
        recibo,
        admin.id,
        cobradorId || admin.id,
      ]
    );
    if (prorroga > 0) {
      await aplicarProrrogaEnNube(conn, {
        prestamo_id: prestamoId,
        semanas_extra: prorroga,
        comentario: `Recibo ${recibo}: ${base} semanas base por ${Math.round(calc.tasaInteresAplicada * 100)}% + ${prorroga} semana(s) prórroga.`,
        operador_id: admin.id,
      });
    }
    return { prestamoId, calc };
  }

  try {
    // Renovaciones antes de cobros: Angélica necesita el nuevo préstamo para su pago del 15.
    for (const r of planRenov) {
      if (r.existe) {
        aplicado.omitidos.push({ tipo: 'renov', recibo: r.recibo, codigo: r.codigo, motivo: 'recibo ya registrado' });
        continue;
      }
      await conn.beginTransaction();
      try {
        let previo;
        let dias;
        let cobradorId;
        let saldoAnterior = 0;

        if (!r.activo) {
          const [anteriores] = await conn.execute(
            `SELECT p.*, c.cobrador_id FROM Prestamos p
             JOIN Clientes c ON c.id = p.cliente_id
             WHERE p.cliente_id = ? AND p.deleted_at IS NULL AND p.estado = 'Pagado'
             ORDER BY p.fecha_desembolso DESC LIMIT 1`,
            [r.codigo]
          );
          if (!anteriores.length) throw new Error('CC-73: no se encontró préstamo anterior liquidado');
          previo = anteriores[0];
          dias = r.dias || parseDias(previo.dias_de_cobro);
          cobradorId = previo.cobrador_id;
        } else {
          const [activos] = await conn.execute(
            `SELECT p.*, c.cobrador_id FROM Prestamos p
             JOIN Clientes c ON c.id = p.cliente_id
             WHERE p.cliente_id = ? AND p.deleted_at IS NULL AND p.estado = 'Activo'
             ORDER BY p.fecha_desembolso DESC LIMIT 1`,
            [r.codigo]
          );
          if (!activos.length) throw new Error(`${r.codigo}: no tiene préstamo activo`);
          previo = activos[0];
          dias = r.dias || parseDias(previo.dias_de_cobro);
          cobradorId = previo.cobrador_id;
          saldoAnterior = money(previo.saldo_pendiente);

          await conn.execute(
            `INSERT INTO Pagos (
              id, prestamo_id, cobrador_id, monto_pagado, fecha_pago,
              latitud, longitud, registrado_por_admin, operador_id, is_synced
            ) VALUES (?, ?, ?, ?, ?, 0, 0, 1, ?, 1)`,
            [uuidv4(), previo.id, cobradorId || admin.id, saldoAnterior, horaMediodia(r.fecha), admin.id]
          );
          await conn.execute(
            `UPDATE Prestamos
             SET estado = 'Pagado', saldo_pendiente = 0, updated_at = NOW(), is_synced = 1
             WHERE id = ?`,
            [previo.id]
          );
        }

        const nuevo = await insertarPrestamo({
          clienteId: r.codigo,
          recibo: r.recibo,
          fecha: r.fecha,
          monto: r.monto,
          base: r.base,
          plazoTotal: r.plazoTotal,
          prorroga: r.prorroga,
          dias,
          previoId: previo.id,
          cobradorId,
        });
        const logId = uuidv4();
        await conn.execute(
          `INSERT INTO Renovaciones_Log (
            id, prestamo_anterior_id, prestamo_nuevo_id, saldo_pendiente_anterior, nuevo_desembolso,
            base_nominal, tasa_aplicada, monto_total_a_pagar, cuota_semanal, fecha_renovacion,
            cobrador_opero_id, cobrador_entrega_id, plazo_semanas, efectivo_entregar, is_synced
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
          [
            logId,
            previo.id,
            nuevo.prestamoId,
            saldoAnterior,
            r.monto,
            r.monto,
            nuevo.calc.tasaInteresAplicada,
            nuevo.calc.montoTotalPagar,
            nuevo.calc.cuotaSemanalBase,
            horaMediodia(r.fecha),
            admin.id,
            cobradorId || admin.id,
            r.base,
            money(r.monto - saldoAnterior),
          ]
        );
        await conn.commit();
        aplicado.renovaciones.push({
          recibo: r.recibo,
          codigo: r.codigo,
          monto: r.monto,
          total: nuevo.calc.montoTotalPagar,
          saldo_anterior: saldoAnterior,
          prestamo_nuevo: nuevo.prestamoId,
        });
      } catch (error) {
        await conn.rollback();
        throw error;
      }
    }

    for (const r of planNuevos) {
      if (r.existe) {
        aplicado.omitidos.push({ tipo: 'nuevo', recibo: r.recibo, motivo: 'recibo ya registrado' });
        continue;
      }
      await conn.beginTransaction();
      try {
        const cobrador =
          usuarios.find((u) => String(u.nombre_completo || '').toUpperCase() === String(r.cobrador).toUpperCase()) ||
          usuarios.find((u) => String(u.nombre_completo || '').toUpperCase().includes(String(r.cobrador).toUpperCase()));
        if (!cobrador) throw new Error(`No se encontró cobrador "${r.cobrador}" para recibo ${r.recibo}`);

        const codigo = await siguienteCodigoCliente(conn);
        const partes = splitNombreCompleto(r.nombre);
        await conn.execute(
          `INSERT INTO Clientes (
            id, primer_nombre, segundo_nombre, primer_apellido, segundo_apellido,
            nombre_completo, cedula, documento_tipo, telefono, cobrador_id, is_synced
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 'nacional', ?, ?, 1)`,
          [
            codigo,
            partes.primer_nombre || '',
            partes.segundo_nombre || '',
            partes.primer_apellido || '',
            partes.segundo_apellido || '',
            r.nombre.toUpperCase(),
            r.cedula || null,
            r.tel || null,
            cobrador.id,
          ]
        );
        const nuevo = await insertarPrestamo({
          clienteId: codigo,
          recibo: r.recibo,
          fecha: r.fecha,
          monto: r.monto,
          base: r.base,
          plazoTotal: r.plazoTotal,
          prorroga: r.prorroga,
          dias: r.dias,
          previoId: null,
          cobradorId: cobrador.id,
        });
        await conn.commit();
        aplicado.nuevos.push({
          recibo: r.recibo,
          codigo,
          monto: r.monto,
          total: nuevo.calc.montoTotalPagar,
          prestamo_nuevo: nuevo.prestamoId,
        });
      } catch (error) {
        await conn.rollback();
        throw error;
      }
    }

    // Primero los cobros ordinarios, luego el abono explícito de Angélica.
    for (const p of planCobros) {
      await registrarPagoSiFalta({
        clienteId: p.codigo,
        fecha: p.fecha,
        monto: p.monto,
        etiqueta: `form fila ${p.fila}`,
      });
    }
    await registrarPagoSiFalta({
      clienteId: 'CC-73',
      fecha: pagoAngelica.fecha,
      monto: pagoAngelica.monto,
      etiqueta: 'form pago post-renovación Angélica',
    });
  } finally {
    conn.release();
  }

  await bumpCarteraVersion();
  const salida = {
    ...resumenDry,
    dry_run: false,
    aplicado,
    resumen: {
      cobros_insertados: aplicado.cobros.length,
      suma_cobros: money(aplicado.cobros.reduce((s, p) => s + p.monto, 0)),
      renovaciones_creadas: aplicado.renovaciones.length,
      nuevos_creados: aplicado.nuevos.length,
      omitidos: aplicado.omitidos.length,
    },
  };
  const out = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(out, XLSX.utils.json_to_sheet(aplicado.cobros.length ? aplicado.cobros : [{ ok: 1 }]), 'Cobros');
  XLSX.utils.book_append_sheet(out, XLSX.utils.json_to_sheet(aplicado.renovaciones.length ? aplicado.renovaciones : [{ ok: 1 }]), 'Renovaciones');
  XLSX.utils.book_append_sheet(out, XLSX.utils.json_to_sheet(aplicado.nuevos.length ? aplicado.nuevos : [{ ok: 1 }]), 'Nuevos');
  XLSX.utils.book_append_sheet(out, XLSX.utils.json_to_sheet(aplicado.omitidos.length ? aplicado.omitidos : [{ ok: 1 }]), 'Omitidos');
  XLSX.writeFile(out, OUT);
  console.log(JSON.stringify({ ...salida, excel: OUT }, null, 2));
  await pool.end();
}

main().catch(async (error) => {
  console.error(error);
  try {
    await pool.end();
  } catch {
    // No oculta el error principal.
  }
  process.exit(1);
});

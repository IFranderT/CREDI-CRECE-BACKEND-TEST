/**
 * Cruza recibos físicos WhatsApp 6-ago con la nube (solo lectura).
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query, pool } = require('../config/db');
const { rangoDiaLocal } = require('../utils/fechasSql');
const { calcularCuotaYDistribucion } = require('../utils/finanzasNube');

const money = (n) => Number(Number(n || 0).toFixed(2));

/** Recibos leídos de fotos WhatsApp 6-ago-2026 */
const RECIBOS = [
  {
    img: '7.01.13 PM',
    no: '001957',
    nombre: 'Luis Enrique Rizo Espinoza',
    cedula_hint: null,
    monto_recibo: 3500,
    plazo: 7,
    tasa_pct: 15,
    tipo_supuesto: 'post_liquidacion',
  },
  {
    img: '7.01.33 PM',
    no: '001958',
    nombre: 'Sayda Deyanira Talavera Talavera',
    cedula_hint: '161-271192-0006M',
    monto_recibo: 7000,
    plazo: 11,
    tasa_pct: 25,
    tipo_supuesto: 'post_liquidacion',
  },
  {
    img: '7.02.29 PM',
    no: '001959',
    nombre: 'Reyna Yazmina Ramirez Castellon',
    cedula_hint: '001-090386-0048R',
    monto_recibo: 20000,
    plazo: 13,
    tasa_pct: 30,
    tipo_supuesto: 'post_liquidacion_o_nuevo',
  },
  {
    img: '7.03.11 PM',
    no: '001960',
    nombre: 'Jose Modesto Cardenas',
    cedula_hint: '322-150670-0000R',
    monto_recibo: 4000,
    plazo: 8,
    tasa_pct: 20,
    tipo_supuesto: 'nuevo_cliente',
    nota_recibo: 'abono en el mercado #8409-0015 #8476-5255',
  },
  {
    img: '7.03.29 PM',
    no: '001961',
    nombre: 'Reyna Isabel Gonzalez Blandon',
    cedula_hint: '161-200880-0012Y',
    monto_recibo: 30000,
    plazo: 10,
    tasa_pct: 20,
    tipo_supuesto: 'post_liquidacion',
  },
  {
    img: '7.03.49 PM',
    no: '001962',
    nombre: 'Doris Patricia Talavera Alaniz',
    cedula_hint: '161-100283-0006Q',
    monto_recibo: 12000,
    plazo: 13,
    tasa_pct: 30,
    tipo_supuesto: 'post_liquidacion',
  },
];

const norm = (s) =>
  String(s || '')
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim();

const normCed = (s) => String(s || '').replace(/[^0-9A-Za-z]/g, '').toUpperCase();

async function main() {
  const clientes = await query(`
    SELECT c.id AS codigo, c.nombre_completo, c.cedula, c.cobrador_id,
           u.email AS cobrador_email, u.nombre_completo AS cobrador_nombre
    FROM Clientes c
    LEFT JOIN Usuarios u ON u.id = c.cobrador_id
    WHERE c.deleted_at IS NULL
  `);

  const prestamos = await query(`
    SELECT p.*, c.id AS codigo, c.nombre_completo, c.cedula
    FROM Prestamos p
    JOIN Clientes c ON c.id = p.cliente_id
    WHERE p.deleted_at IS NULL
    ORDER BY p.fecha_desembolso DESC
  `);

  const byCodigo = new Map();
  for (const c of clientes) byCodigo.set(String(c.codigo).toUpperCase(), c);

  const matchCliente = (rec) => {
    const ced = normCed(rec.cedula_hint);
    if (ced) {
      const hit = clientes.find((c) => normCed(c.cedula) === ced);
      if (hit) return hit;
      // partial last digits
      const partial = clientes.find((c) => normCed(c.cedula).includes(ced.slice(-8)));
      if (partial) return partial;
    }
    const nn = norm(rec.nombre);
    const words = nn.split(' ').filter((w) => w.length > 3);
    let best = null;
    let bestScore = 0;
    for (const c of clientes) {
      const cn = norm(c.nombre_completo);
      let score = 0;
      if (cn === nn) score = 100;
      else {
        for (const w of words) if (cn.includes(w)) score += 1;
      }
      if (score > bestScore) {
        bestScore = score;
        best = c;
      }
    }
    if (bestScore >= 2) return best;
    return null;
  };

  const { inicio, fin } = rangoDiaLocal('2026-08-06');
  const pagosDia = await query(
    `SELECT pg.*, c.id AS codigo, c.nombre_completo, p.estado AS prestamo_estado
     FROM Pagos pg
     JOIN Prestamos p ON p.id = pg.prestamo_id
     JOIN Clientes c ON c.id = p.cliente_id
     WHERE pg.deleted_at IS NULL AND pg.fecha_pago >= ? AND pg.fecha_pago < ?`,
    [inicio, fin]
  );

  const filas = [];
  for (const rec of RECIBOS) {
    const cli = matchCliente(rec);
    const ps = cli
      ? prestamos.filter((p) => p.codigo === cli.codigo)
      : [];
    const activo = ps.find((p) => p.estado === 'Activo');
    const recientes = ps.slice(0, 4);
    const liqPago = cli
      ? pagosDia.filter((p) => p.codigo === cli.codigo)
      : [];
    const saldoActivo = activo ? money(activo.saldo_pendiente) : 0;
    const esNuevoCliente = !cli;
    const liquidadoHoy =
      liqPago.some((p) => money(p.monto_pagado) > 0) ||
      ps.some(
        (p) =>
          (p.estado === 'Pagado' || p.estado === 'Cerrado por Renovación') &&
          String(p.fecha_desembolso || '').slice(0, 10) < '2026-08-07'
      );

    // Si activo con saldo > 0 y recibo -> renovación con descuento
    // Si no activo y existió préstamo -> nuevo tras liquidar (mismo cliente)
    // Si no cliente -> cliente nuevo
    let clasificacion = '';
    let efectivo_esperado = null;
    let total_esperado = null;
    let base = rec.monto_recibo;
    const tasaMensual = 0.1; // sistema default 10%/mes; recibo anota % global aprox
    // Recibo % es tasa global del plazo, no mensual
    const tasaGlobal = rec.tasa_pct / 100;
    total_esperado = money(base * (1 + tasaGlobal));

    if (esNuevoCliente) {
      clasificacion = 'CLIENTE_NUEVO';
      efectivo_esperado = rec.monto_recibo;
    } else if (activo && saldoActivo > 0.5) {
      clasificacion = 'RENOVACION_CON_SALDO';
      efectivo_esperado = money(rec.monto_recibo - saldoActivo);
      // modelo nuevo: interés sobre recibo
      total_esperado = money(rec.monto_recibo * (1 + tasaGlobal));
    } else if (ps.length && (!activo || saldoActivo <= 0.5)) {
      clasificacion = 'NUEVO_CREDITO_MISMO_CLIENTE'; // liquidó (o pagó) y desembolso
      efectivo_esperado = rec.monto_recibo;
    } else {
      clasificacion = 'REVISAR';
      efectivo_esperado = rec.monto_recibo;
    }

    // Ya hay desembolso del 6-ago en nube?
    const desembolsoHoy = ps.find((p) => {
      const f = p.fecha_desembolso;
      const iso = f instanceof Date ? f.toISOString().slice(0, 10) : String(f || '').slice(0, 10);
      return iso === '2026-08-06' || (iso >= '2026-08-06' && iso < '2026-08-07');
    });

    filas.push({
      recibo: rec.no,
      img: rec.img,
      nombre_recibo: rec.nombre,
      monto_recibo: rec.monto_recibo,
      plazo_sem: rec.plazo,
      tasa_global_recibo_pct: rec.tasa_pct,
      total_si_tasa_recibo: total_esperado,
      nota_recibo: rec.nota_recibo || null,
      codigo_nube: cli?.codigo || null,
      nombre_nube: cli?.nombre_completo || null,
      cedula_nube: cli?.cedula || null,
      cobrador: cli?.cobrador_email || cli?.cobrador_nombre || null,
      clasificacion,
      saldo_activo_hoy: saldoActivo,
      efectivo_a_entregar_esperado: efectivo_esperado,
      estado_activo: activo?.estado || (ps[0]?.estado || null),
      prestamos_hist: recientes.map((p) => ({
        estado: p.estado,
        desemb: money(p.monto_desembolsado),
        total: money(p.monto_total_pagar),
        saldo: money(p.saldo_pendiente),
        plazo: p.plazo_semanas,
        fecha: p.fecha_desembolso,
        recibo: p.numero_recibo_fisico,
      })),
      pagos_6ago: liqPago.map((p) => ({
        monto: money(p.monto_pagado),
        estado_prestamo: p.prestamo_estado,
      })),
      desembolso_ya_en_nube_6ago: desembolsoHoy
        ? {
            monto: money(desembolsoHoy.monto_desembolsado),
            total: money(desembolsoHoy.monto_total_pagar),
            recibo: desembolsoHoy.numero_recibo_fisico,
            estado: desembolsoHoy.estado,
          }
        : null,
    });
  }

  // form 6-8 liquidaciones relevantes
  console.log(JSON.stringify({ dia: '2026-08-06', recibos: filas }, null, 2));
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

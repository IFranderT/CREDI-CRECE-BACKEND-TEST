/**
 * Compara apuntes Accner 15/10/2026 vs sistema.
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.vercel.tokyo-import') });
const mysql = require('mysql2/promise');

const FECHA = '2026-10-15';
const COB = 'COB-mq879bqw'; // Acner Turcios

const APUNTES_COBROS = [
  { nombre: 'Aura Rosalia', monto: 200 },
  { nombre: 'Denis Antonio', monto: 100 },
  { nombre: 'Gloria Talavera', monto: 500 },
  { nombre: 'Josue Co. Alairi', monto: 1000 },
  { nombre: 'Maria Leticia Casco', monto: 500 },
  { nombre: 'Michael Obregon', monto: 1200 },
  { nombre: 'Raul Ramon Rivera', monto: 200 },
  { nombre: 'Victoria del Rosario', monto: 100 },
  { nombre: 'Jose Chavez', monto: 100 },
  { nombre: 'Reyna Ramirez', monto: 170, paren: true },
  { nombre: 'Maycol Jonathan', monto: 3500 },
  { nombre: 'Nubia Peralta', monto: 2100 },
  { nombre: 'Rosa Aura Peralta', monto: 100 },
];
const BASE = 700;
const APUNTES_RENOV = [
  { nombre: 'Blanca Diaz', monto: 1880 },
  { nombre: 'Carmen Melgar', monto: 5900 },
  { nombre: 'Maritza Jimino', monto: 8000 },
  { nombre: 'Johana Peralta', monto: 10000 },
];

function norm(s) {
  return String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
function tokens(s) {
  return norm(s).split(' ').filter((t) => t.length > 2);
}
function scoreMatch(a, b) {
  const ta = tokens(a);
  const tb = tokens(b);
  if (!ta.length || !tb.length) return 0;
  let hit = 0;
  for (const t of ta) if (tb.some((x) => x.includes(t) || t.includes(x))) hit += 1;
  return hit / Math.max(ta.length, tb.length);
}

(async () => {
  const p = await mysql.createPool({
    host: process.env.DB_HOST,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    port: 4000,
    ssl: { minVersion: 'TLSv1.2', rejectUnauthorized: true },
  });

  const [pagos] = await p.query(
    `SELECT pg.id, pg.monto_pagado, pg.tipo_cobro, pg.fecha_pago, pg.cobrador_id,
            c.id AS cliente_id, c.nombre_completo, p.id AS prestamo_id, p.estado,
            u.nombre_completo AS cobrador_nombre
     FROM Pagos pg
     JOIN Prestamos p ON p.id = pg.prestamo_id
     JOIN Clientes c ON c.id = p.cliente_id
     LEFT JOIN Usuarios u ON u.id = pg.cobrador_id
     WHERE pg.deleted_at IS NULL
       AND DATE(pg.fecha_pago) = ?
       AND pg.cobrador_id = ?
     ORDER BY c.nombre_completo, pg.fecha_pago`,
    [FECHA, COB]
  );

  // Pago supervisora del día (posible de ruta Accner)
  const [pagosSup] = await p.query(
    `SELECT pg.id, pg.monto_pagado, pg.tipo_cobro, pg.cobrador_id,
            c.id AS cliente_id, c.nombre_completo, c.cobrador_id AS cartera_cobrador,
            u.nombre_completo AS cobrador_nombre
     FROM Pagos pg
     JOIN Prestamos p ON p.id = pg.prestamo_id
     JOIN Clientes c ON c.id = p.cliente_id
     LEFT JOIN Usuarios u ON u.id = pg.cobrador_id
     WHERE pg.deleted_at IS NULL
       AND DATE(pg.fecha_pago) = ?
       AND pg.cobrador_id = 'USER-SUP-1'`,
    [FECHA]
  );

  const isRenov = (x) => /renov/i.test(String(x.tipo_cobro || ''));
  const cobros = pagos.filter((x) => !isRenov(x));
  const renovPagos = pagos.filter((x) => isRenov(x));

  const [prestamosNuevos] = await p.query(
    `SELECT p.id, p.monto_desembolsado, p.monto_total_pagar, p.numero_recibo_fisico,
            p.fecha_desembolso, c.nombre_completo, c.id AS cliente_id,
            rl.nuevo_desembolso, rl.efectivo_entregar, rl.saldo_pendiente_anterior
     FROM Prestamos p
     JOIN Clientes c ON c.id = p.cliente_id
     LEFT JOIN Renovaciones_Log rl
       ON rl.prestamo_nuevo_id = p.id AND (rl.deleted_at IS NULL OR rl.deleted_at = '')
     WHERE p.deleted_at IS NULL
       AND DATE(p.fecha_desembolso) = ?
       AND c.cobrador_id = ?
       AND p.renovacion_previa_id IS NOT NULL
     ORDER BY c.nombre_completo`,
    [FECHA, COB]
  );

  // También nuevos (no renovacion) del día
  const [nuevos] = await p.query(
    `SELECT p.id, p.monto_desembolsado, p.numero_recibo_fisico, c.nombre_completo, c.id AS cliente_id
     FROM Prestamos p
     JOIN Clientes c ON c.id = p.cliente_id
     WHERE p.deleted_at IS NULL
       AND DATE(p.fecha_desembolso) = ?
       AND c.cobrador_id = ?
       AND (p.renovacion_previa_id IS NULL OR p.renovacion_previa_id = '')
     ORDER BY c.nombre_completo`,
    [FECHA, COB]
  );

  const sumCobros = cobros.reduce((s, x) => s + Number(x.monto_pagado || 0), 0);
  const sumRenovPagos = renovPagos.reduce((s, x) => s + Number(x.monto_pagado || 0), 0);
  const sumAllPagos = pagos.reduce((s, x) => s + Number(x.monto_pagado || 0), 0);
  const sumRenovDesemb = prestamosNuevos.reduce(
    (s, x) => s + Number(x.nuevo_desembolso || x.monto_desembolsado || 0),
    0
  );

  console.log('=== TODOS LOS PAGOS ACCNER', FECHA, '===');
  for (const x of pagos) {
    console.log(
      `${Number(x.monto_pagado).toFixed(2).padStart(10)}  ${(x.tipo_cobro || '-').padEnd(14)}  ${x.cliente_id}  ${x.nombre_completo}`
    );
  }
  console.log('TOTAL pagos Accner:', sumAllPagos.toFixed(2), '| cobros:', sumCobros.toFixed(2), '| renov:', sumRenovPagos.toFixed(2));

  console.log('\n=== PAGO SUPERVISORA HOY ===');
  for (const x of pagosSup) {
    console.log(
      `${Number(x.monto_pagado)}  ${x.nombre_completo}  cartera=${x.cartera_cobrador}  tipo=${x.tipo_cobro}`
    );
  }

  console.log('\n=== RENOVACIONES DESEMBOLSO ===');
  for (const x of prestamosNuevos) {
    console.log(
      `${x.cliente_id}  desembolso=${Number(x.nuevo_desembolso || x.monto_desembolsado)}  efectivo=${x.efectivo_entregar}  saldo_ant=${x.saldo_pendiente_anterior}  ${x.nombre_completo}`
    );
  }
  console.log('TOTAL desembolsos renov:', sumRenovDesemb.toFixed(2));

  console.log('\n=== NUEVOS (no renov) ===');
  console.log(nuevos.length ? nuevos : '(ninguno)');

  console.log('\n=== MATCH COBROS APUNTE ===');
  const used = new Set();
  for (const a of APUNTES_COBROS) {
    let best = null;
    let bestScore = 0;
    for (const x of cobros) {
      if (used.has(x.id)) continue;
      const sc = scoreMatch(a.nombre, x.nombre_completo);
      const montoOk = Math.abs(Number(x.monto_pagado) - a.monto) < 0.5;
      const score = sc + (montoOk ? 0.45 : 0);
      if (score > bestScore) {
        bestScore = score;
        best = x;
      }
    }
    // también buscar en renov pagos / all
    if ((!best || bestScore < 0.35) && a.paren) {
      for (const x of pagos) {
        if (used.has(x.id)) continue;
        const sc = scoreMatch(a.nombre, x.nombre_completo);
        if (sc > bestScore) {
          bestScore = sc;
          best = x;
        }
      }
    }
    if (best && bestScore >= 0.3) {
      used.add(best.id);
      const diff = Number(best.monto_pagado) - a.monto;
      console.log(
        (Math.abs(diff) < 0.5 ? 'OK   ' : 'DIFF ') +
          `${a.nombre.padEnd(22)} apunte=${a.monto}${a.paren ? '( )' : ''}  sist=${Number(best.monto_pagado)}  ${best.nombre_completo} [${best.tipo_cobro}]`
      );
    } else {
      console.log(`MISS ${a.nombre.padEnd(22)} apunte=${a.monto}${a.paren ? '( )' : ''}`);
    }
  }
  for (const x of cobros) {
    if (!used.has(x.id)) {
      console.log(`SOLO SISTEMA cobro: ${Number(x.monto_pagado)}  ${x.nombre_completo} (${x.cliente_id}) [${x.tipo_cobro}]`);
    }
  }
  for (const x of renovPagos) {
    if (!used.has(x.id)) {
      // matched in renov section below
    }
  }

  console.log('\n=== MATCH RENOV APUNTE (monto = desembolso o efectivo?) ===');
  const usedR = new Set();
  for (const a of APUNTES_RENOV) {
    let best = null;
    let bestScore = 0;
    for (const x of prestamosNuevos) {
      if (usedR.has(x.id)) continue;
      const sc = scoreMatch(a.nombre, x.nombre_completo);
      const des = Number(x.nuevo_desembolso || x.monto_desembolsado);
      const efc = Number(x.efectivo_entregar || 0);
      const montoOk = Math.abs(des - a.monto) < 1 || Math.abs(efc - a.monto) < 1;
      const score = sc + (montoOk ? 0.4 : 0);
      if (score > bestScore) {
        bestScore = score;
        best = x;
      }
    }
    // también match por pago renovacion
    const pagoR = renovPagos.find((x) => scoreMatch(a.nombre, x.nombre_completo) >= 0.4);
    if (best && bestScore >= 0.25) {
      usedR.add(best.id);
      const des = Number(best.nuevo_desembolso || best.monto_desembolsado);
      console.log(
        `OK   ${a.nombre.padEnd(18)} apunte=${a.monto}  desembolso=${des}  efectivo=${best.efectivo_entregar}  saldo_ant=${best.saldo_pendiente_anterior}  pago_cierre=${pagoR ? Number(pagoR.monto_pagado) : '?'}`
      );
    } else {
      console.log(`MISS ${a.nombre.padEnd(18)} apunte=${a.monto}`);
    }
  }
  for (const x of prestamosNuevos) {
    if (!usedR.has(x.id)) {
      console.log(
        `SOLO SISTEMA renov: ${x.nombre_completo} desembolso=${x.nuevo_desembolso || x.monto_desembolsado} efectivo=${x.efectivo_entregar}`
      );
    }
  }

  // Totales papel
  const sumaListaCobros = APUNTES_COBROS.filter((a) => !a.paren).reduce((s, a) => s + a.monto, 0);
  const sumaListaConParen = APUNTES_COBROS.reduce((s, a) => s + a.monto, 0);
  const sumaRenov = APUNTES_RENOV.reduce((s, a) => s + a.monto, 0);

  console.log('\n=== RESUMEN DIFERENCIAS ===');
  console.log({
    base: BASE,
    suma_cobros_sin_paren_sin_base: sumaListaCobros,
    suma_cobros_con_paren: sumaListaConParen,
    total_papel_cobros_escrito: 10300,
    check_base_mas_sin_paren: BASE + sumaListaCobros,
    check_base_mas_con_paren: BASE + sumaListaConParen,
    renov_papel: sumaRenov,
    renov_papel_escrito: 25780,
    sist_escrito: 35550,
    pagos_accner_sistema: sumAllPagos,
    cobros_sistema: sumCobros,
    renov_pagos_sistema: sumRenovPagos,
    desembolsos_renov_sistema: sumRenovDesemb,
    sist_escrito_menos_pagos_accner: 35550 - sumAllPagos,
    cobros_papel_10300_menos_cobros_sist: 10300 - sumCobros,
    efc_escrito: 6000,
    gastos: 300,
    calculo_papel_10300_mas_25780_menos_530: 10300 + 25780 - 530,
    calculo_papel_10300_mas_25780: 10300 + 25780,
  });

  await p.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

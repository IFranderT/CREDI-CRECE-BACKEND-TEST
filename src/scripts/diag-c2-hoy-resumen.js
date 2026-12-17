/**
 * Resumen Cobrador 2 hoy: cobros, liquidaciones, no pagos, correcciones.
 * Uso: node src/scripts/diag-c2-hoy-resumen.js [fecha YYYY-MM-DD]
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query } = require('../config/db');
const { rangoDiaLocal } = require('../utils/fechasSql');

(async () => {
  const cobId = 'COB-mq879qxc';
  const fecha = process.argv[2] || '2026-07-09';
  const { inicio, fin } = rangoDiaLocal(fecha);
  console.log('Rango:', inicio, '->', fin);

  const [cob] = await query('SELECT id, nombre_completo FROM Usuarios WHERE id = ?', [cobId]);
  console.log('Cobrador:', cob?.nombre_completo, cobId);

  const colsP = await query(`SHOW COLUMNS FROM Prestamos`);
  const camposP = new Set(colsP.map((c) => c.Field));
  const cuotaCol = ['cuota_semanal_base', 'monto_cuota', 'cuota_diaria', 'valor_cuota'].find((c) =>
    camposP.has(c)
  );
  console.log('Columna cuota prestamo:', cuotaCol || '(ninguna)');

  const pagos = await query(
    `SELECT pg.id, pg.prestamo_id, pg.monto_pagado, pg.fecha_pago, pg.registrado_por_admin,
            pg.operador_id, pg.cobrador_id, c.nombre_completo AS cliente,
            p.saldo_pendiente, p.estado AS estado_prestamo
            ${cuotaCol ? `, p.${cuotaCol} AS cuota` : ', NULL AS cuota'}
     FROM Pagos pg
     LEFT JOIN Prestamos p ON p.id = pg.prestamo_id
     LEFT JOIN Clientes c ON c.id = p.cliente_id
     WHERE pg.deleted_at IS NULL AND pg.fecha_pago >= ? AND pg.fecha_pago < ?
       AND (pg.cobrador_id = ? OR pg.operador_id = ?)
     ORDER BY pg.fecha_pago`,
    [inicio, fin, cobId, cobId]
  );

  let gest = [];
  try {
    gest = await query(
      `SELECT g.id, g.prestamo_id, g.motivo, g.fecha_gestion, c.nombre_completo AS cliente
       FROM Gestiones_No_Pago g
       LEFT JOIN Prestamos p ON p.id = g.prestamo_id
       LEFT JOIN Clientes c ON c.id = p.cliente_id
       WHERE g.deleted_at IS NULL AND g.fecha_gestion >= ? AND g.fecha_gestion < ?
         AND g.cobrador_id = ?
       ORDER BY g.fecha_gestion`,
      [inicio, fin, cobId]
    );
  } catch (e) {
    console.warn('Gestiones:', e.message);
  }

  const tot = pagos.reduce((s, p) => s + Number(p.monto_pagado || 0), 0);
  const esLiqHeur = (p) => {
    const monto = Number(p.monto_pagado || 0);
    const cuota = Number(p.cuota || 0);
    const saldo0 = Number(p.saldo_pendiente) === 0;
    const pagado = String(p.estado_prestamo || '').toLowerCase() === 'pagado';
    if (saldo0 && pagado && cuota > 0 && monto > cuota * 1.5) return true;
    if (saldo0 && pagado && cuota <= 0 && monto >= 500) return true;
    return false;
  };
  const liq = pagos.filter(esLiqHeur);
  const normales = pagos.filter((p) => !esLiqHeur(p));

  console.log('\n=== RESUMEN COBROS HOY ===');
  console.log('Total pagos:', pagos.length, '| Monto C$:', tot.toFixed(2));
  console.log(
    'Cobros cuota/normal:',
    normales.length,
    '| Monto:',
    normales.reduce((s, p) => s + Number(p.monto_pagado), 0).toFixed(2)
  );
  console.log(
    'Liquidaciones (heuristica):',
    liq.length,
    '| Monto:',
    liq.reduce((s, p) => s + Number(p.monto_pagado), 0).toFixed(2)
  );
  console.log('No pagos:', gest.length);

  console.log('\n--- Detalle cobros ---');
  for (const p of pagos) {
    const tag = esLiqHeur(p) ? 'LIQUIDACION?' : 'CUOTA';
    console.log(
      `${tag} C$${Number(p.monto_pagado).toFixed(2)} | ${p.cliente || p.prestamo_id} | ${p.fecha_pago} | cuota~${p.cuota ?? '-'} | saldo=${p.saldo_pendiente} ${p.estado_prestamo} | admin=${p.registrado_por_admin} | ${p.id}`
    );
  }

  console.log('\n--- No pagos ---');
  if (!gest.length) console.log('(ninguno)');
  for (const g of gest) {
    console.log(`${g.motivo || '(sin motivo)'} | ${g.cliente || g.prestamo_id} | ${g.fecha_gestion}`);
  }

  const cierre = await query(
    `SELECT * FROM Cierre_Caja WHERE cobrador_id=? AND deleted_at IS NULL AND fecha_cierre >= ? AND fecha_cierre < ?`,
    [cobId, inicio, fin]
  );
  console.log('\nCierre caja hoy:', cierre.length ? cierre[0] : 'NO HAY');

  const colsSol = await query(`SHOW COLUMNS FROM Solicitudes_Correccion_Cobro`);
  console.log('\nColumnas Solicitudes:', colsSol.map((c) => c.Field).join(', '));

  const sols = await query(
    `SELECT s.*
     FROM Solicitudes_Correccion_Cobro s
     WHERE s.cobrador_id = ?
     ORDER BY COALESCE(s.updated_at, s.created_at) DESC
     LIMIT 20`,
    [cobId]
  ).catch(async () =>
    query(
      `SELECT s.* FROM Solicitudes_Correccion_Cobro s WHERE s.cobrador_id = ? ORDER BY s.id DESC LIMIT 20`,
      [cobId]
    )
  );
  console.log('\n=== SOLICITUDES CORRECCION C2 (ultimas) ===');
  console.log('Total:', sols.length);
  for (const s of sols) console.log(s);

  const solsHoyTodas = await query(
    `SELECT s.*, u.nombre_completo AS cobrador
     FROM Solicitudes_Correccion_Cobro s
     LEFT JOIN Usuarios u ON u.id = s.cobrador_id
     WHERE s.created_at >= ? AND s.created_at < ?
     ORDER BY s.created_at DESC`,
    [inicio, fin]
  ).catch(async () => {
    // si no hay created_at, listar pendientes recientes
    return query(
      `SELECT s.*, u.nombre_completo AS cobrador
       FROM Solicitudes_Correccion_Cobro s
       LEFT JOIN Usuarios u ON u.id = s.cobrador_id
       WHERE s.estado = 'PENDIENTE'
       ORDER BY s.updated_at DESC
       LIMIT 30`
    );
  });
  console.log('\n=== Solicitudes HOY / pendientes ===');
  console.log('Total:', solsHoyTodas.length);
  for (const s of solsHoyTodas) {
    console.log({
      cobrador: s.cobrador || s.cobrador_id,
      estado: s.estado,
      motivo: s.motivo,
      cliente: s.cliente_nombre,
      monto: s.monto_registrado,
      created: s.created_at,
      id: s.id,
    });
  }

  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

require('dotenv').config({ path: require('path').join(__dirname, '../../.env.vercel.tokyo-import') });
const mysql = require('mysql2/promise');
const { rangoDiaLocal } = require('../utils/fechasSql');

const HOY = '2026-10-17';
const COB = 'COB-mq879qxc';

(async () => {
  const p = await mysql.createPool({
    host: process.env.DB_HOST,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    port: 4000,
    ssl: { minVersion: 'TLSv1.2', rejectUnauthorized: true },
  });

  const [all] = await p.query(
    `SELECT c.id, c.nombre_completo, c.cobrador_id, u.nombre_completo AS cobrador
     FROM Clientes c
     LEFT JOIN Usuarios u ON u.id = c.cobrador_id
     WHERE c.deleted_at IS NULL
       AND (
         LOWER(c.nombre_completo) LIKE '%candida%'
         OR LOWER(c.nombre_completo) LIKE '%leticia%dav%'
         OR LOWER(c.nombre_completo) LIKE '%davila%leticia%'
         OR LOWER(c.nombre_completo) LIKE '%davila%' AND LOWER(c.nombre_completo) LIKE '%candi%'
       )`
  );
  console.log('match name', all);

  // fuzzy: Alvaro clientes con LETICIA o DAVILA
  const [alv] = await p.query(
    `SELECT c.id, c.nombre_completo
     FROM Clientes c
     WHERE c.deleted_at IS NULL AND c.cobrador_id = ?
       AND (
         LOWER(c.nombre_completo) LIKE '%leticia%'
         OR LOWER(c.nombre_completo) LIKE '%davila%'
         OR LOWER(c.nombre_completo) LIKE '%dávila%'
         OR LOWER(c.nombre_completo) LIKE '%cand%'
       )
     ORDER BY c.nombre_completo`,
    [COB]
  );
  console.log('Alvaro leticia/davila/cand', alv);

  const targets = all.length ? all : alv.filter((x) => /candida|leticia.*dav|dav.*leticia/i.test(x.nombre_completo));
  const ids = [...new Set((targets.length ? targets : alv).map((x) => x.id))];

  // Si no hay, buscar en todos cobradores LETICIA DAV
  if (!all.length) {
    const [g] = await p.query(
      `SELECT c.id, c.nombre_completo, c.cobrador_id, u.nombre_completo AS cobrador
       FROM Clientes c
       LEFT JOIN Usuarios u ON u.id = c.cobrador_id
       WHERE c.deleted_at IS NULL
         AND LOWER(REPLACE(REPLACE(c.nombre_completo,'Á','A'),'á','a')) LIKE '%candida%'
       LIMIT 20`
    );
    console.log('candida accent-insensitive', g);
    for (const row of g) ids.push(row.id);
  }

  const uniq = [...new Set(ids)];
  const { inicio, fin } = rangoDiaLocal(HOY);

  for (const id of uniq) {
    const [[c]] = await p.query(
      `SELECT c.id, c.nombre_completo, c.cedula, c.cobrador_id, u.nombre_completo AS cobrador
       FROM Clientes c LEFT JOIN Usuarios u ON u.id = c.cobrador_id
       WHERE c.id = ?`,
      [id]
    );
    if (!c) continue;
    if (!/candida|leticia/i.test(c.nombre_completo) && !/davila|dávila/i.test(c.nombre_completo)) continue;

    const [prestamos] = await p.query(
      `SELECT id, estado, saldo_pendiente, monto_desembolsado, monto_total_pagar,
              cuota_semanal_base, plazo_semanas, dias_de_cobro, fecha_desembolso, numero_recibo_fisico
       FROM Prestamos WHERE cliente_id = ? AND deleted_at IS NULL
       ORDER BY fecha_desembolso DESC`,
      [id]
    );
    const activo = prestamos.find((x) => x.estado === 'Activo');
    console.log('\n====', c.id, c.nombre_completo, 'cobrador=', c.cobrador);
    console.log('prestamos', prestamos.map((x) => ({
      estado: x.estado,
      saldo: x.saldo_pendiente,
      total: x.monto_total_pagar,
      cuota: x.cuota_semanal_base,
      dias: x.dias_de_cobro,
      recibo: x.numero_recibo_fisico,
    })));

    if (!activo) {
      console.log('SIN ACTIVO');
      continue;
    }

    let dias = activo.dias_de_cobro;
    try {
      if (typeof dias === 'string') dias = JSON.parse(dias);
    } catch (_) {}
    const diasU = (Array.isArray(dias) ? dias : []).map((d) => String(d).toUpperCase());
    const tocaSabado = diasU.some((d) => d.includes('SAB'));

    const [pagosHoy] = await p.query(
      `SELECT pg.id, pg.monto_pagado, pg.fecha_pago, pg.tipo_cobro, u.nombre_completo AS quien
       FROM Pagos pg
       LEFT JOIN Usuarios u ON u.id = pg.cobrador_id
       WHERE pg.prestamo_id = ? AND pg.deleted_at IS NULL
         AND pg.fecha_pago >= ? AND pg.fecha_pago < ?`,
      [activo.id, inicio, fin]
    );

    const [ult] = await p.query(
      `SELECT monto_pagado, fecha_pago, tipo_cobro FROM Pagos
       WHERE prestamo_id = ? AND deleted_at IS NULL
       ORDER BY fecha_pago DESC LIMIT 3`,
      [activo.id]
    );

    console.log({
      toca_sabado: tocaSabado,
      dias: diasU,
      saldo: activo.saldo_pendiente,
      cuota: activo.cuota_semanal_base,
      cobrado_hoy: pagosHoy.length > 0,
      pagos_hoy: pagosHoy,
      como_sale_hoy: !tocaSabado
        ? 'NO le toca hoy (sábado) — solo con «Cobrar otro cliente»'
        : pagosHoy.length
          ? `COBRADA hoy (${pagosHoy.map((x) => `C$ ${x.monto_pagado}`).join(', ')})`
          : 'PENDIENTE en ruta de sábado (aún sin cobro hoy)',
      ultimos: ult,
    });
  }

  console.log('\nAlvaro totales hoy', (
    await p.query(
      `SELECT COUNT(*) n, SUM(monto_pagado) tot FROM Pagos
       WHERE deleted_at IS NULL AND cobrador_id=? AND fecha_pago>=? AND fecha_pago<?`,
      [COB, inicio, fin]
    )
  )[0][0]);

  await p.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

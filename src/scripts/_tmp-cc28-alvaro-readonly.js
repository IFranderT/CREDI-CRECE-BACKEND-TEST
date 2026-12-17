/** Solo lectura: CC-28 + refs Alvaro WhatsApp vs nube */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.vercel.tokyo-import') });
const mysql = require('mysql2/promise');

function nic(d) {
  if (!d) return null;
  return new Date(d).toLocaleString('es-NI', {
    timeZone: 'America/Managua',
    hour12: true,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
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

  const refs = ['EF43C6DF', '56D56121'];
  for (const ref of refs) {
    const [rows] = await p.query(
      `SELECT pg.id, pg.prestamo_id, pg.monto_pagado, pg.fecha_pago, pg.deleted_at,
              pg.cobrador_id, pg.registrado_por_admin, pg.tipo_cobro,
              u.nombre_completo AS cobrador,
              c.id AS cliente_id, c.nombre_completo AS cliente,
              pr.saldo_pendiente, pr.estado
       FROM Pagos pg
       LEFT JOIN Usuarios u ON u.id = pg.cobrador_id
       LEFT JOIN Prestamos pr ON pr.id = pg.prestamo_id
       LEFT JOIN Clientes c ON c.id = pr.cliente_id
       WHERE UPPER(pg.id) LIKE ?`,
      [`%${ref}%`]
    );
    console.log(`\n=== REF ${ref} ===`);
    if (!rows.length) console.log('(no existe en nube)');
    for (const r of rows) {
      console.log({
        id: r.id,
        cliente: `${r.cliente_id} ${r.cliente}`,
        monto: Number(r.monto_pagado),
        fecha: nic(r.fecha_pago),
        cobrador: r.cobrador,
        deleted_at: r.deleted_at ? nic(r.deleted_at) : null,
        estado: r.deleted_at ? 'ANULADO' : 'ACTIVO',
        saldo_prestamo: Number(r.saldo_pendiente),
        prestamo_estado: r.estado,
      });
    }
  }

  const [[cli]] = await p.query(
    `SELECT id, nombre_completo, cedula, cobrador_id,
            (SELECT nombre_completo FROM Usuarios WHERE id = Clientes.cobrador_id) AS cobrador
     FROM Clientes WHERE id = 'CC-28'`
  );
  console.log('\n=== CLIENTE CC-28 ===');
  console.log(cli);

  const [prestamos] = await p.query(
    `SELECT id, estado, saldo_pendiente, monto_total_pagar, cuota_semanal_base,
            fecha_desembolso, deleted_at
     FROM Prestamos WHERE cliente_id = 'CC-28' ORDER BY fecha_desembolso DESC`
  );
  console.log('\n=== PRESTAMOS ===');
  for (const pr of prestamos) {
    console.log({
      id: pr.id,
      estado: pr.estado,
      saldo: Number(pr.saldo_pendiente),
      total: Number(pr.monto_total_pagar),
      cuota: Number(pr.cuota_semanal_base),
      desembolso: nic(pr.fecha_desembolso),
      deleted: !!pr.deleted_at,
    });
  }

  const activo = prestamos.find((x) => x.estado === 'Activo' && !x.deleted_at);
  if (activo) {
    const [pagos] = await p.query(
      `SELECT id, monto_pagado, fecha_pago, deleted_at, cobrador_id,
              (SELECT nombre_completo FROM Usuarios WHERE id = Pagos.cobrador_id) AS cobrador
       FROM Pagos WHERE prestamo_id = ? ORDER BY fecha_pago`,
      [activo.id]
    );
    console.log('\n=== PAGOS PRESTAMO ACTIVO ===');
    let suma = 0;
    for (const r of pagos) {
      if (!r.deleted_at) suma += Number(r.monto_pagado);
      console.log({
        id: r.id,
        monto: Number(r.monto_pagado),
        fecha: nic(r.fecha_pago),
        cobrador: r.cobrador,
        estado: r.deleted_at ? 'ANULADO' : 'ACTIVO',
      });
    }
    console.log({
      suma_activos: suma,
      saldo_nube: Number(activo.saldo_pendiente),
      saldo_esperado: Number(activo.monto_total_pagar) - suma,
    });
  }

  // Pagos Alvaro hoy (26) — ¿cuántos pendientes de llegar? solo lo que HAY en nube
  const cob = 'COB-mq879qxc';
  const [hoy] = await p.query(
    `SELECT pg.id, c.id AS cliente_id, c.nombre_completo, pg.monto_pagado, pg.fecha_pago, pg.deleted_at
     FROM Pagos pg
     JOIN Prestamos pr ON pr.id = pg.prestamo_id
     JOIN Clientes c ON c.id = pr.cliente_id
     WHERE pg.cobrador_id = ?
       AND pg.fecha_pago >= '2026-10-26' AND pg.fecha_pago < '2026-10-27'
     ORDER BY pg.fecha_pago`,
    [cob]
  );
  console.log('\n=== PAGOS ALVARO EN NUBE HOY 26-oct ===');
  console.log({
    total: hoy.length,
    activos: hoy.filter((x) => !x.deleted_at).length,
    anulados: hoy.filter((x) => x.deleted_at).length,
    monto_activos: hoy.filter((x) => !x.deleted_at).reduce((s, x) => s + Number(x.monto_pagado), 0),
  });
  const cc28hoy = hoy.filter((x) => x.cliente_id === 'CC-28');
  console.log('CC-28 hoy en nube:', cc28hoy.length ? cc28hoy : '(ninguno)');

  // ¿Hay cierre hoy Alvaro?
  const [cierre] = await p.query(
    `SELECT id, monto_efectivo, transacciones, fecha_cierre, deleted_at
     FROM Cierre_Caja
     WHERE cobrador_id = ? AND DATE(fecha_cierre) = '2026-10-26'`,
    [cob]
  );
  console.log('\n=== CIERRE ALVARO HOY ===');
  console.log(cierre.length ? cierre : '(sin cierre aún)');

  await p.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

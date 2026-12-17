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

  const [pagosExact] = await p.query(
    `SELECT pg.id, pg.prestamo_id, pg.cobrador_id, pg.monto_pagado, pg.fecha_pago,
            pg.deleted_at, pg.editado_por_admin_at, pg.registrado_por_admin,
            pg.operador_id,
            u.nombre_completo AS cobrador,
            pr.estado AS prestamo_estado, pr.saldo_pendiente, pr.monto_total_pagar,
            c.id AS cliente_id, c.nombre_completo AS cliente
     FROM Pagos pg
     LEFT JOIN Usuarios u ON u.id = pg.cobrador_id
     LEFT JOIN Prestamos pr ON pr.id = pg.prestamo_id
     LEFT JOIN Clientes c ON c.id = pr.cliente_id
     WHERE pg.id IN ('E587B050', '8B698AC9')
        OR UPPER(pg.id) LIKE '%E587B050%'
        OR UPPER(pg.id) LIKE '%8B698AC9%'
     ORDER BY pg.fecha_pago`
  );

  console.log('=== PAGOS POR REF ===');
  for (const r of pagosExact) {
    console.log({
      id: r.id,
      cliente: `${r.cliente_id} ${r.cliente}`,
      monto: Number(r.monto_pagado),
      fecha: nic(r.fecha_pago),
      cobrador: r.cobrador,
      deleted_at: r.deleted_at ? nic(r.deleted_at) : null,
      editado_por_admin_at: r.editado_por_admin_at ? nic(r.editado_por_admin_at) : null,
      prestamo_id: r.prestamo_id,
      prestamo_estado: r.prestamo_estado,
      saldo_nube: Number(r.saldo_pendiente),
      activo_en_nube: !r.deleted_at,
    });
  }
  if (!pagosExact.length) console.log('(ninguno encontrado por esas refs)');

  const [cli] = await p.query(
    `SELECT id, nombre_completo, cedula, cobrador_id,
            (SELECT nombre_completo FROM Usuarios WHERE id = Clientes.cobrador_id) AS cobrador
     FROM Clientes
     WHERE id = 'CC-86'
        OR cedula LIKE '%244210866%'
        OR nombre_completo LIKE '%JUANA FRANCISCA HERRERA%'`
  );
  console.log('\n=== CLIENTE ===');
  console.log(cli);

  const clienteIds = [...new Set(cli.map((c) => c.id))];
  if (clienteIds.length) {
    const [prestamos] = await p.query(
      `SELECT id, cliente_id, estado, saldo_pendiente, monto_total_pagar, cuota_semanal_base,
              fecha_desembolso, deleted_at
       FROM Prestamos WHERE cliente_id IN (?) ORDER BY fecha_desembolso DESC`,
      [clienteIds]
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
        deleted_at: pr.deleted_at ? nic(pr.deleted_at) : null,
      });
    }

    const [refOct20] = await p.query(
      `SELECT id, prestamo_id, monto_pagado, fecha_pago, deleted_at, cobrador_id
       FROM Pagos
       WHERE UPPER(id) LIKE '%8B698AC9%'
          OR (monto_pagado = 1000 AND fecha_pago >= '2026-10-20' AND fecha_pago < '2026-10-21'
              AND prestamo_id IN (SELECT id FROM Prestamos WHERE cliente_id IN (?)))`,
      [clienteIds]
    );
    console.log('\n=== BUSQUEDA REF 8B698AC9 / cobros 20 oct ===');
    for (const r of refOct20) {
      console.log({
        id: r.id,
        monto: Number(r.monto_pagado),
        fecha: nic(r.fecha_pago),
        deleted_at: r.deleted_at ? nic(r.deleted_at) : null,
        estado: r.deleted_at ? 'ANULADO' : 'ACTIVO',
      });
    }
    if (!refOct20.length) console.log('(no encontrado)');

    const [pagosCli] = await p.query(
      `SELECT pg.id, pg.prestamo_id, pg.monto_pagado, pg.fecha_pago, pg.deleted_at,
              pg.editado_por_admin_at, pg.cobrador_id,
              u.nombre_completo AS cobrador
       FROM Pagos pg
       JOIN Prestamos pr ON pr.id = pg.prestamo_id
       LEFT JOIN Usuarios u ON u.id = pg.cobrador_id
       WHERE pr.cliente_id IN (?)
         AND pg.fecha_pago >= '2026-10-19'
         AND pg.fecha_pago < '2026-10-27'
       ORDER BY pg.fecha_pago`,
      [clienteIds]
    );
    console.log('\n=== PAGOS CC-86 19-26 OCT (todos, activos y anulados) ===');
    for (const r of pagosCli) {
      console.log({
        id: r.id,
        monto: Number(r.monto_pagado),
        fecha: nic(r.fecha_pago),
        cobrador: r.cobrador,
        deleted_at: r.deleted_at ? nic(r.deleted_at) : null,
        estado: r.deleted_at ? 'ANULADO' : 'ACTIVO',
      });
    }
    if (!pagosCli.length) console.log('(sin pagos en ese rango)');
  }

  const [globalRef] = await p.query(
    `SELECT id, prestamo_id, monto_pagado, fecha_pago, deleted_at, cobrador_id
     FROM Pagos WHERE UPPER(id) LIKE '%8B698AC9%'`
  );
  console.log('\n=== GLOBAL REF 8B698AC9 ===');
  console.log(globalRef.length ? globalRef : '(no existe en toda la nube)');

  const prestamoActivo = '76aae170-68da-43b5-a2ab-7d092cde18f0';
  const [todos] = await p.query(
    `SELECT id, monto_pagado, fecha_pago, deleted_at, cobrador_id,
            (SELECT nombre_completo FROM Usuarios WHERE id = Pagos.cobrador_id) AS cobrador
     FROM Pagos WHERE prestamo_id = ? ORDER BY fecha_pago`,
    [prestamoActivo]
  );
  console.log('\n=== TODOS LOS PAGOS DEL PRESTAMO ACTIVO ===');
  let suma = 0;
  for (const r of todos) {
    const activo = !r.deleted_at;
    if (activo) suma += Number(r.monto_pagado);
    console.log({
      id: r.id,
      monto: Number(r.monto_pagado),
      fecha: nic(r.fecha_pago),
      cobrador: r.cobrador,
      estado: activo ? 'ACTIVO' : 'ANULADO',
      deleted_at: r.deleted_at ? nic(r.deleted_at) : null,
    });
  }
  console.log({
    suma_pagos_activos: suma,
    total_credito: 9600,
    saldo_esperado: 9600 - suma,
    saldo_nube: 6600,
  });

  await p.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

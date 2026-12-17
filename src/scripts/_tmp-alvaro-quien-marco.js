/**
 * Solo lectura: ¿admin/supervisora marcó o anuló CC-28 / CC-234 / CC-325?
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.vercel.tokyo-import') });
const mysql = require('mysql2/promise');
const { rangoDiaLocal } = require('../utils/fechasSql');

const IDS = ['CC-28', 'CC-234', 'CC-325'];
const COB_ALVARO = 'COB-mq879qxc';
const HOY = '2026-10-26';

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

function atribucion(pg) {
  const admin = Number(pg.registrado_por_admin) === 1;
  const op = pg.operador_nombre || pg.operador_id || '?';
  const rol = pg.operador_rol_nombre || pg.operador_rol || '?';
  const cob = pg.cobrador_nombre || pg.cobrador_id || '?';
  if (admin) {
    return {
      quien: 'ADMIN_O_SUPERVISORA_PANEL',
      detalle: `registrado_por_admin=1 · operador=${op} (${rol}) · caja=${cob}`,
    };
  }
  if (pg.operador_id && pg.cobrador_id && pg.operador_id !== pg.cobrador_id) {
    return {
      quien: 'OPERADOR_DISTINTO',
      detalle: `operador=${op} (${rol}) · cobrador=${cob}`,
    };
  }
  return {
    quien: 'COBRADOR_CAMPO_APP',
    detalle: `registrado_por_admin=0 · ${cob}`,
  };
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

  const { inicio, fin } = rangoDiaLocal(HOY);

  const [roles] = await p.query(`SELECT id, nombre FROM Roles ORDER BY id`);
  console.log('=== ROLES ===', roles);

  const [usuarios] = await p.query(
    `SELECT u.id, u.nombre_completo, u.rol_id, r.nombre AS rol, u.activo
     FROM Usuarios u
     LEFT JOIN Roles r ON r.id = u.rol_id
     WHERE u.deleted_at IS NULL
       AND (
         u.id = ?
         OR LOWER(u.nombre_completo) LIKE '%alvaro%'
         OR LOWER(u.nombre_completo) LIKE '%belkis%'
         OR LOWER(u.nombre_completo) LIKE '%mery%'
         OR LOWER(u.nombre_completo) LIKE '%mario%'
         OR LOWER(u.nombre_completo) LIKE '%juan carlos%'
         OR LOWER(r.nombre) LIKE '%admin%'
         OR LOWER(r.nombre) LIKE '%super%'
       )
     ORDER BY u.rol_id, u.nombre_completo`,
    [COB_ALVARO]
  );
  console.log('\n=== USUARIOS RELEVANTES ===');
  for (const u of usuarios) {
    console.log({ id: u.id, nombre: u.nombre_completo, rol: u.rol, activo: u.activo });
  }

  for (const cid of IDS) {
    console.log(`\n################ ${cid} ################`);
    const [[cli]] = await p.query(
      `SELECT id, nombre_completo, cobrador_id FROM Clientes WHERE id = ?`,
      [cid]
    );
    console.log('cliente', cli);

    const [pagosHoy] = await p.query(
      `SELECT pg.id, pg.monto_pagado, pg.fecha_pago, pg.deleted_at, pg.editado_por_admin_at,
              pg.registrado_por_admin, pg.tipo_cobro, pg.cobrador_id, pg.operador_id,
              uc.nombre_completo AS cobrador_nombre,
              uo.nombre_completo AS operador_nombre,
              uo.rol_id AS operador_rol,
              ro.nombre AS operador_rol_nombre
       FROM Pagos pg
       JOIN Prestamos pr ON pr.id = pg.prestamo_id
       LEFT JOIN Usuarios uc ON uc.id = pg.cobrador_id
       LEFT JOIN Usuarios uo ON uo.id = pg.operador_id
       LEFT JOIN Roles ro ON ro.id = uo.rol_id
       WHERE pr.cliente_id = ?
         AND pg.fecha_pago >= ? AND pg.fecha_pago < ?
       ORDER BY pg.fecha_pago`,
      [cid, inicio, fin]
    );

    console.log(`--- Pagos HOY (activos+anulados): ${pagosHoy.length} ---`);
    if (!pagosHoy.length) console.log('(ninguno en nube hoy)');
    for (const pg of pagosHoy) {
      const a = atribucion(pg);
      console.log({
        ref: String(pg.id).slice(0, 8).toUpperCase(),
        monto: Number(pg.monto_pagado),
        fecha: nic(pg.fecha_pago),
        estado: pg.deleted_at ? 'ANULADO' : 'ACTIVO',
        deleted_at: nic(pg.deleted_at),
        editado_por_admin_at: nic(pg.editado_por_admin_at),
        tipo: pg.tipo_cobro,
        atribucion: a.quien,
        detalle: a.detalle,
      });
    }

    const [gest] = await p.query(
      `SELECT g.id, g.motivo, g.fecha_gestion, g.deleted_at, g.registrado_por_admin,
              g.cobrador_id, g.operador_id,
              uc.nombre_completo AS cobrador_nombre,
              uo.nombre_completo AS operador_nombre,
              ro.nombre AS operador_rol_nombre
       FROM Gestiones_No_Pago g
       JOIN Prestamos pr ON pr.id = g.prestamo_id
       LEFT JOIN Usuarios uc ON uc.id = g.cobrador_id
       LEFT JOIN Usuarios uo ON uo.id = g.operador_id
       LEFT JOIN Roles ro ON ro.id = uo.rol_id
       WHERE pr.cliente_id = ?
         AND g.fecha_gestion >= ? AND g.fecha_gestion < ?`,
      [cid, inicio, fin]
    );
    console.log(`--- Gestiones no-pago HOY: ${gest.length} ---`);
    for (const g of gest) {
      console.log({
        motivo: g.motivo,
        fecha: nic(g.fecha_gestion),
        estado: g.deleted_at ? 'BORRADO' : 'ACTIVO',
        deleted_at: nic(g.deleted_at),
        admin: Number(g.registrado_por_admin),
        cobrador: g.cobrador_nombre,
        operador: g.operador_nombre,
        rol_op: g.operador_rol_nombre,
      });
    }

    const [anulados] = await p.query(
      `SELECT pg.id, pg.monto_pagado, pg.fecha_pago, pg.deleted_at, pg.editado_por_admin_at,
              pg.registrado_por_admin, pg.cobrador_id, pg.operador_id,
              uc.nombre_completo AS cobrador_nombre,
              uo.nombre_completo AS operador_nombre,
              ro.nombre AS operador_rol_nombre
       FROM Pagos pg
       JOIN Prestamos pr ON pr.id = pg.prestamo_id
       LEFT JOIN Usuarios uc ON uc.id = pg.cobrador_id
       LEFT JOIN Usuarios uo ON uo.id = pg.operador_id
       LEFT JOIN Roles ro ON ro.id = uo.rol_id
       WHERE pr.cliente_id = ?
         AND pg.deleted_at IS NOT NULL
         AND (pg.fecha_pago >= '2026-10-16' OR pg.deleted_at >= '2026-10-16')
       ORDER BY pg.deleted_at DESC`,
      [cid]
    );
    console.log(`--- Anulados recientes: ${anulados.length} ---`);
    for (const pg of anulados) {
      console.log({
        ref: String(pg.id).slice(0, 8).toUpperCase(),
        monto: Number(pg.monto_pagado),
        fecha_pago: nic(pg.fecha_pago),
        deleted_at: nic(pg.deleted_at),
        editado_por_admin_at: nic(pg.editado_por_admin_at),
        atribucion_original: atribucion(pg).quien,
        operador: pg.operador_nombre,
        rol: pg.operador_rol_nombre,
      });
    }
  }

  const [adminHoyAlvaro] = await p.query(
    `SELECT pg.id, c.id AS cliente_id, c.nombre_completo, pg.monto_pagado, pg.fecha_pago,
            pg.deleted_at, pg.registrado_por_admin, pg.tipo_cobro,
            pg.cobrador_id, pg.operador_id,
            uo.nombre_completo AS operador_nombre,
            ro.nombre AS operador_rol_nombre,
            uc.nombre_completo AS cobrador_nombre
     FROM Pagos pg
     JOIN Prestamos pr ON pr.id = pg.prestamo_id
     JOIN Clientes c ON c.id = pr.cliente_id
     LEFT JOIN Usuarios uo ON uo.id = pg.operador_id
     LEFT JOIN Roles ro ON ro.id = uo.rol_id
     LEFT JOIN Usuarios uc ON uc.id = pg.cobrador_id
     WHERE c.cobrador_id = ?
       AND pg.fecha_pago >= ? AND pg.fecha_pago < ?
       AND (
         pg.registrado_por_admin = 1
         OR (pg.operador_id IS NOT NULL AND pg.operador_id != pg.cobrador_id)
       )
     ORDER BY pg.fecha_pago`,
    [COB_ALVARO, inicio, fin]
  );
  console.log('\n=== HOY RUTA ALVARO: cobros con marca admin u operador distinto ===');
  if (!adminHoyAlvaro.length) console.log('(ninguno)');
  for (const x of adminHoyAlvaro) {
    console.log({
      cliente: x.cliente_id,
      nombre: x.nombre_completo,
      monto: Number(x.monto_pagado),
      fecha: nic(x.fecha_pago),
      estado: x.deleted_at ? 'ANULADO' : 'ACTIVO',
      atribucion: atribucion(x).quien,
      operador: x.operador_nombre,
      rol: x.operador_rol_nombre,
      admin_flag: Number(x.registrado_por_admin),
      tipo: x.tipo_cobro,
      ref: String(x.id).slice(0, 8).toUpperCase(),
    });
  }

  const [anulHoy] = await p.query(
    `SELECT pg.id, c.id AS cliente_id, c.nombre_completo, pg.monto_pagado, pg.fecha_pago,
            pg.deleted_at, pg.editado_por_admin_at, pg.registrado_por_admin,
            uo.nombre_completo AS operador_nombre, ro.nombre AS operador_rol_nombre
     FROM Pagos pg
     JOIN Prestamos pr ON pr.id = pg.prestamo_id
     JOIN Clientes c ON c.id = pr.cliente_id
     LEFT JOIN Usuarios uo ON uo.id = pg.operador_id
     LEFT JOIN Roles ro ON ro.id = uo.rol_id
     WHERE c.cobrador_id = ?
       AND pg.deleted_at IS NOT NULL
       AND pg.deleted_at >= ? AND pg.deleted_at < ?`,
    [COB_ALVARO, inicio, fin]
  );
  console.log('\n=== ANULACIONES deleted_at HOY en ruta Alvaro ===');
  console.log(
    anulHoy.length
      ? anulHoy.map((x) => ({
          cliente: x.cliente_id,
          monto: Number(x.monto_pagado),
          fecha_pago: nic(x.fecha_pago),
          deleted_at: nic(x.deleted_at),
          editado_admin: nic(x.editado_por_admin_at),
          operador_original: x.operador_nombre,
          rol: x.operador_rol_nombre,
          era_admin: Number(x.registrado_por_admin),
        }))
      : '(ninguna)'
  );

  // Todos los cobros de los 3 hoy con atribución clara
  console.log('\n=== VEREDICTO POR CLIENTE HOY ===');
  for (const cid of IDS) {
    const [rows] = await p.query(
      `SELECT pg.*, uc.nombre_completo AS cobrador_nombre,
              uo.nombre_completo AS operador_nombre, ro.nombre AS operador_rol_nombre
       FROM Pagos pg
       JOIN Prestamos pr ON pr.id = pg.prestamo_id
       LEFT JOIN Usuarios uc ON uc.id = pg.cobrador_id
       LEFT JOIN Usuarios uo ON uo.id = pg.operador_id
       LEFT JOIN Roles ro ON ro.id = uo.rol_id
       WHERE pr.cliente_id = ? AND pg.fecha_pago >= ? AND pg.fecha_pago < ?`,
      [cid, inicio, fin]
    );
    const activos = rows.filter((r) => !r.deleted_at);
    const anul = rows.filter((r) => r.deleted_at);
    console.log({
      cliente: cid,
      activos_nube: activos.length,
      anulados_nube: anul.length,
      quien_marco_activos: activos.map((r) => ({
        ref: String(r.id).slice(0, 8).toUpperCase(),
        monto: Number(r.monto_pagado),
        ...atribucion(r),
        hora: nic(r.fecha_pago),
      })),
      hubo_anulacion_hoy: anul.length > 0,
    });
  }

  const SUP = 'USER-SUP-1';
  const ADM = 'USER-ADMIN-1';
  const [supHoy] = await p.query(
    `SELECT c.id AS cliente, pg.monto_pagado, pg.fecha_pago, pg.deleted_at, pg.registrado_por_admin,
            uc.nombre_completo AS caja_cobrador
     FROM Pagos pg
     JOIN Prestamos pr ON pr.id = pg.prestamo_id
     JOIN Clientes c ON c.id = pr.cliente_id
     LEFT JOIN Usuarios uc ON uc.id = pg.cobrador_id
     WHERE pg.fecha_pago >= ? AND pg.fecha_pago < ?
       AND pg.operador_id = ?
     ORDER BY pg.fecha_pago`,
    [inicio, fin, SUP]
  );
  const [admHoy] = await p.query(
    `SELECT c.id AS cliente, pg.monto_pagado, pg.fecha_pago, pg.deleted_at, pg.registrado_por_admin
     FROM Pagos pg
     JOIN Prestamos pr ON pr.id = pg.prestamo_id
     JOIN Clientes c ON c.id = pr.cliente_id
     WHERE pg.fecha_pago >= ? AND pg.fecha_pago < ?
       AND pg.operador_id = ?
     ORDER BY pg.fecha_pago`,
    [inicio, fin, ADM]
  );
  const [[flagAdmin]] = await p.query(
    `SELECT COUNT(*) AS n, COALESCE(SUM(monto_pagado),0) AS m
     FROM Pagos
     WHERE fecha_pago >= ? AND fecha_pago < ?
       AND registrado_por_admin = 1 AND deleted_at IS NULL`,
    [inicio, fin]
  );
  console.log('\n=== SUPERVISORA (USER-SUP-1) cobros hoy (cualquier ruta) ===', {
    n: supHoy.length,
    en_casos: supHoy.filter((x) => IDS.includes(x.cliente)),
    sample: supHoy.slice(0, 15).map((x) => ({
      cliente: x.cliente,
      monto: Number(x.monto_pagado),
      hora: nic(x.fecha_pago),
      anulado: !!x.deleted_at,
      admin_flag: Number(x.registrado_por_admin),
      caja: x.caja_cobrador,
    })),
  });
  console.log('=== ADMIN PRINCIPAL cobros hoy ===', {
    n: admHoy.length,
    en_casos: admHoy.filter((x) => IDS.includes(x.cliente)),
  });
  console.log('=== Total registrado_por_admin=1 hoy (global) ===', flagAdmin);

  await p.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

require('dotenv').config({ path: require('path').join(__dirname, '../../.env.vercel.tokyo-import') });
const mysql = require('mysql2/promise');
const { rangoDiaLocal } = require('../utils/fechasSql');

const HOY = '2026-10-19';
const CLI = 'CC-52';
const REF = '3f3460cf';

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

  const [[c]] = await p.query(
    `SELECT c.id, c.nombre_completo, c.cedula, c.cobrador_id, u.nombre_completo AS cobrador
     FROM Clientes c LEFT JOIN Usuarios u ON u.id = c.cobrador_id
     WHERE c.id = ?`,
    [CLI]
  );

  const [prestamos] = await p.query(
    `SELECT id, estado, saldo_pendiente, monto_total_pagar, cuota_semanal_base, dias_de_cobro,
            fecha_desembolso, numero_recibo_fisico, updated_at
     FROM Prestamos WHERE cliente_id = ? AND deleted_at IS NULL ORDER BY fecha_desembolso DESC`,
    [CLI]
  );

  const activo = prestamos.find((x) => x.estado === 'Activo') || prestamos[0];
  const pid = activo?.id;

  const [pagosHoy] = await p.query(
    `SELECT pg.id, pg.monto_pagado, pg.fecha_pago, pg.tipo_cobro, pg.cobrador_id, pg.operador_id,
            pg.is_synced, pg.deleted_at, pg.registrado_por_admin,
            u.nombre_completo AS quien
     FROM Pagos pg
     LEFT JOIN Usuarios u ON u.id = pg.cobrador_id
     WHERE pg.prestamo_id = ? AND pg.fecha_pago >= ? AND pg.fecha_pago < ?
     ORDER BY pg.fecha_pago DESC`,
    [pid, inicio, fin]
  );

  const [pagosRef] = await p.query(
    `SELECT id, prestamo_id, monto_pagado, fecha_pago, cobrador_id, deleted_at, is_synced, tipo_cobro
     FROM Pagos WHERE LOWER(id) LIKE ? LIMIT 10`,
    [`${REF}%`]
  );

  const [ultPagos] = await p.query(
    `SELECT id, monto_pagado, fecha_pago, cobrador_id, is_synced, deleted_at, tipo_cobro
     FROM Pagos WHERE prestamo_id = ? ORDER BY fecha_pago DESC LIMIT 10`,
    [pid]
  );

  const [gestHoy] = await p.query(
    `SELECT id, motivo, fecha_gestion, cobrador_id, operador_id, deleted_at
     FROM Gestiones_No_Pago WHERE prestamo_id = ? AND fecha_gestion >= ? AND fecha_gestion < ?`,
    [pid, inicio, fin]
  );

  const ALVARO = 'COB-mq879qxc';
  const [[alvHoy]] = await p.query(
    `SELECT COUNT(*) n, IFNULL(SUM(monto_pagado),0) tot FROM Pagos
     WHERE deleted_at IS NULL AND cobrador_id = ? AND fecha_pago >= ? AND fecha_pago < ?`,
    [ALVARO, inicio, fin]
  );

  const [like500] = await p.query(
    `SELECT pg.id, pg.monto_pagado, pg.fecha_pago, pg.prestamo_id, p.cliente_id, c.nombre_completo,
            pg.cobrador_id, pg.is_synced, pg.deleted_at
     FROM Pagos pg
     JOIN Prestamos p ON p.id = pg.prestamo_id
     JOIN Clientes c ON c.id = p.cliente_id
     WHERE pg.fecha_pago >= ? AND pg.fecha_pago < ?
       AND pg.monto_pagado = 500
       AND (c.id = ? OR LOWER(c.nombre_completo) LIKE '%jessenia%')
     ORDER BY pg.fecha_pago DESC`,
    [inicio, fin, CLI]
  );

  // Soft-deleted hoy
  const [borrados] = await p.query(
    `SELECT id, monto_pagado, fecha_pago, deleted_at, cobrador_id
     FROM Pagos WHERE prestamo_id = ? AND deleted_at IS NOT NULL
       AND fecha_pago >= ? AND fecha_pago < ?`,
    [pid, inicio, fin]
  );

  console.log(
    JSON.stringify(
      {
        cliente: c,
        prestamo: activo
          ? {
              id: activo.id,
              estado: activo.estado,
              saldo: activo.saldo_pendiente,
              cuota: activo.cuota_semanal_base,
              dias: activo.dias_de_cobro,
              updated: activo.updated_at,
            }
          : null,
        pagos_hoy: pagosHoy,
        pagos_por_ref: pagosRef,
        ultimos_pagos: ultPagos,
        gestiones_hoy: gestHoy,
        borrados_hoy: borrados,
        alvaro_hoy: alvHoy,
        pagos_500_jessenia_hoy: like500,
        esperado: {
          monto: 500,
          saldo_despues: 56700,
          saldo_app: 57200,
          ref: '3F3460CF',
          hora: '14:04',
        },
      },
      null,
      2
    )
  );
  await p.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

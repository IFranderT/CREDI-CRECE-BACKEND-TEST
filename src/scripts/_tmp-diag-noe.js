require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const mysql = require('mysql2/promise');
const { hoyISO, toFechaISO } = require('../utils/zonaHoraria');
const { rangoDiaLocal } = require('../utils/fechasSql');
const { buildAgendaCobrador } = require('../utils/agendaCobrador');

(async () => {
  const pool = await mysql.createPool({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT || 4000),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    ssl: { minVersion: 'TLSv1.2' },
  });
  const q = async (sql, params = []) => (await pool.execute(sql, params))[0];
  const hoy = hoyISO();
  const { inicio, fin } = rangoDiaLocal(hoy);

  const clientes = await q(
    `SELECT id, nombre_completo, cedula, cobrador_id
     FROM Clientes
     WHERE deleted_at IS NULL AND (
       id = 'CC-23'
       OR REPLACE(REPLACE(cedula,'-',''),' ','') LIKE '%1610612061000%'
       OR nombre_completo LIKE '%Noe Antonio Gamez%'
       OR nombre_completo LIKE '%NOE ANTONIO GAMEZ%'
     )`
  );

  const out = { hoy, inicio, fin, clientes };

  for (const c of clientes) {
    const prestamos = await q(
      `SELECT id, estado, ROUND(saldo_pendiente,2) saldo,
              ROUND(cuota_semanal_base,2) cuota,
              ROUND(monto_desembolsado,2) desembolso,
              ROUND(monto_total_pagar,2) total,
              dias_de_cobro, renovacion_previa_id,
              DATE_FORMAT(fecha_desembolso,'%Y-%m-%d') fecha_desembolso
       FROM Prestamos
       WHERE cliente_id = ? AND (deleted_at IS NULL OR deleted_at = '')
       ORDER BY fecha_desembolso DESC`,
      [c.id]
    );
    const pagosHoy = await q(
      `SELECT pg.id, pg.prestamo_id, ROUND(pg.monto_pagado,2) monto,
              DATE_FORMAT(pg.fecha_pago,'%Y-%m-%d %H:%i') fecha,
              pg.tipo_cobro, pg.cobrador_id,
              COALESCE(pg.registrado_por_admin,0) admin
       FROM Pagos pg
       JOIN Prestamos p ON p.id = pg.prestamo_id
       WHERE p.cliente_id = ?
         AND pg.fecha_pago >= ? AND pg.fecha_pago < ?
         AND (pg.deleted_at IS NULL OR pg.deleted_at = '')
       ORDER BY pg.fecha_pago DESC`,
      [c.id, inicio, fin]
    );
    const cob = c.cobrador_id;
    let agendaItems = [];
    if (cob) {
      try {
        const ag = await buildAgendaCobrador(q, cob, hoy);
        agendaItems = (ag.agenda || []).filter(
          (v) =>
            v.cliente_id === c.id ||
            String(v.nombre_completo || '')
              .toLowerCase()
              .includes('noe antonio')
        );
      } catch (e) {
        agendaItems = [{ error: e.message }];
      }
    }
    out[c.id] = { prestamos, pagosHoy, agenda_nube: agendaItems };
  }

  console.log(JSON.stringify(out, null, 2));
  await pool.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

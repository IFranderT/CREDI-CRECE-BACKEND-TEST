require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query, pool } = require('../config/db');
const { rangoDiaLocal } = require('../utils/fechasSql');
const { hoyISO } = require('../utils/zonaHoraria');

(async () => {
  const hoy = hoyISO();
  const { inicio, fin } = rangoDiaLocal(hoy);
  const todos = await query(
    `SELECT pg.id, pg.monto_pagado, pg.cobrador_id, pg.operador_id,
            u.nombre_completo AS cobro_por, uo.nombre_completo AS operador_nombre,
            c.nombre_completo AS cliente, c.cobrador_id AS cliente_cobrador_id,
            uc.nombre_completo AS cliente_cobrador, pg.fecha_pago
     FROM Pagos pg
     JOIN Prestamos p ON p.id = pg.prestamo_id
     JOIN Clientes c ON c.id = p.cliente_id
     LEFT JOIN Usuarios u ON u.id = pg.cobrador_id
     LEFT JOIN Usuarios uo ON uo.id = pg.operador_id
     LEFT JOIN Usuarios uc ON uc.id = c.cobrador_id
     WHERE pg.deleted_at IS NULL AND pg.fecha_pago >= ? AND pg.fecha_pago < ?
     ORDER BY pg.fecha_pago`,
    [inicio, fin]
  );
  console.log('Hoy', hoy, '| pagos en nube:', todos.length);
  for (const p of todos) {
    console.log(
      `- ${p.cliente} | C$${p.monto_pagado} | cobró:${p.cobro_por || p.cobrador_id} | operador:${p.operador_nombre || '-'} | ruta:${p.cliente_cobrador} | id:${p.id}`
    );
  }
  await pool.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

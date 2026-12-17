require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query, pool } = require('../config/db');
const { rangoDiaLocal } = require('../utils/fechasSql');
const { hoyISO } = require('../utils/zonaHoraria');

(async () => {
  const dia = hoyISO();
  const { inicio, fin } = rangoDiaLocal(dia);
  const COB2 = 'COB-mq879qxc';

  const cierre = await query(
    `SELECT id, monto_efectivo, transacciones, fecha_cierre, observaciones
     FROM Cierre_Caja
     WHERE cobrador_id = ? AND deleted_at IS NULL AND DATE(fecha_cierre) = ?`,
    [COB2, dia]
  );

  const pagosAlvaroHoy = await query(
    `SELECT COUNT(*) n, ROUND(SUM(monto_pagado),2) m
     FROM Pagos
     WHERE deleted_at IS NULL AND cobrador_id = ?
       AND fecha_pago >= ? AND fecha_pago < ?`,
    [COB2, inicio, fin]
  );

  // ¿Hay pago CC-94 en cualquier ventana reciente?
  const nancy = await query(
    `SELECT pg.id, pg.monto_pagado, pg.fecha_pago, pg.deleted_at, pg.is_synced,
            pg.cobrador_id, pg.tipo_cobro, p.saldo_pendiente
     FROM Pagos pg
     JOIN Prestamos p ON p.id = pg.prestamo_id
     WHERE p.cliente_id = 'CC-94'
     ORDER BY pg.fecha_pago DESC
     LIMIT 5`
  );

  // Prestamo id exacto
  const prestamo = await query(
    `SELECT id, saldo_pendiente, monto_total_pagar, estado, updated_at
     FROM Prestamos WHERE cliente_id='CC-94' AND deleted_at IS NULL AND estado='Activo'`
  );

  console.log(
    JSON.stringify(
      {
        dia,
        rango: { inicio, fin },
        cierre_alvaro_hoy: cierre,
        pagos_alvaro_hoy: pagosAlvaroHoy[0],
        nancy_ultimos: nancy,
        prestamo_activo: prestamo[0],
      },
      null,
      2
    )
  );
  await pool.end();
})();

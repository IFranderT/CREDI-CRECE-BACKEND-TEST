require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query, pool } = require('../config/db');
const { rangoDiaLocal } = require('../utils/fechasSql');
const { armarAgendaDesdeDatos, cargarDatosCobrador } = require('../utils/agendaCobrador');
const { hoyISO } = require('../utils/zonaHoraria');

(async () => {
  const hoy = hoyISO();
  const { inicio, fin } = rangoDiaLocal(hoy);
  const [cob] = await query(
    `SELECT id, nombre_completo, email FROM Usuarios WHERE email = 'cobrador1' LIMIT 1`
  );
  console.log('Cobrador:', cob, '\nHoy:', hoy, inicio, '->', fin);

  const [nClientes] = await query(
    `SELECT COUNT(DISTINCT c.id) AS n FROM Clientes c
     INNER JOIN Ruta_Clientes rc ON rc.cliente_id = c.id
     INNER JOIN Rutas r ON r.id = rc.ruta_id AND r.cobrador_id = ? AND r.activa = 1
     WHERE c.cobrador_id = ? AND c.deleted_at IS NULL`,
    [cob.id, cob.id]
  );
  console.log('\nClientes en ruta:', nClientes.n);

  const recientesAsign = await query(
    `SELECT c.nombre_completo, c.cedula, c.updated_at
     FROM Clientes c WHERE c.cobrador_id = ? AND c.deleted_at IS NULL
     ORDER BY c.updated_at DESC LIMIT 12`,
    [cob.id]
  );
  console.log('\nÚltimos clientes actualizados:');
  for (const r of recientesAsign) {
    console.log(`  ${String(r.updated_at).slice(0, 19)} | ${r.nombre_completo}`);
  }

  const pagos = await query(
    `SELECT pg.id, pg.monto_pagado, pg.fecha_pago, pg.registrado_por_admin,
            c.nombre_completo, p.estado, p.saldo_pendiente
     FROM Pagos pg
     JOIN Prestamos p ON p.id = pg.prestamo_id
     JOIN Clientes c ON c.id = p.cliente_id
     WHERE pg.cobrador_id = ? AND pg.deleted_at IS NULL
       AND pg.fecha_pago >= ? AND pg.fecha_pago < ?
     ORDER BY pg.fecha_pago`,
    [cob.id, inicio, fin]
  );
  console.log('\nPagos hoy (cobrador_id Vielka):', pagos.length);
  for (const p of pagos) {
    console.log(
      `  ${p.nombre_completo} | C$${p.monto_pagado} | ${p.estado} saldo=${p.saldo_pendiente} admin=${p.registrado_por_admin}`
    );
  }

  const pagosCliente = await query(
    `SELECT pg.id, pg.monto_pagado, c.nombre_completo, u.nombre_completo AS cob
     FROM Pagos pg
     JOIN Prestamos p ON p.id = pg.prestamo_id
     JOIN Clientes c ON c.id = p.cliente_id
     LEFT JOIN Usuarios u ON u.id = pg.cobrador_id
     WHERE c.cobrador_id = ? AND pg.deleted_at IS NULL
       AND pg.fecha_pago >= ? AND pg.fecha_pago < ?
     ORDER BY pg.fecha_pago`,
    [cob.id, inicio, fin]
  );
  console.log('\nPagos hoy clientes Vielka (cualquier cobrador):', pagosCliente.length);

  const datos = await cargarDatosCobrador(query, cob.id, hoy);
  const arm = armarAgendaDesdeDatos(
    hoy,
    datos.clientes,
    datos.prestamos,
    datos.cuotas,
    datos.pagos_hoy,
    datos.gestiones_hoy,
    cob.id
  );
  console.log('\nAgenda nube:', arm.resumen);
  console.log('Total visitas agenda:', arm.agenda.length);

  const [cob2] = await query(`SELECT id FROM Usuarios WHERE email = 'cobrador2' LIMIT 1`);
  const movidos = await query(
    `SELECT c.nombre_completo, c.updated_at
     FROM Clientes c
     WHERE c.cobrador_id = ? AND c.deleted_at IS NULL
       AND c.updated_at >= DATE_SUB(NOW(), INTERVAL 2 DAY)
     ORDER BY c.updated_at DESC LIMIT 15`,
    [cob.id]
  );
  console.log('\nAsignados a Vielka últimas 48h:', movidos.length);

  await pool.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

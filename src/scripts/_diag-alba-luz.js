/** READ-ONLY: detalle préstamo Alba Luz */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const mysql = require('mysql2/promise');

(async () => {
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: 4000,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    ssl: { rejectUnauthorized: true },
  });
  const ced = '6042009840000A';
  const [p] = await conn.query(
    `SELECT p.id, p.estado, p.saldo_pendiente, p.cuota_semanal_base, p.dias_de_cobro,
            p.periodicidad, p.monto_total_pagar, p.monto_desembolsado, p.fecha_desembolso,
            cl.nombre_completo, cl.cedula
     FROM Prestamos p
     JOIN Clientes cl ON cl.id = p.cliente_id
     WHERE cl.cedula = ? AND p.deleted_at IS NULL`,
    [ced]
  );
  console.log('PRESTAMO', JSON.stringify(p, null, 2));
  if (!p[0]) {
    await conn.end();
    return;
  }
  const pid = p[0].id;
  const [c] = await conn.query(
    `SELECT id, monto_programado, monto_pagado, fecha_programada, estado, updated_at
     FROM Cuotas_Calendario WHERE prestamo_id = ? AND deleted_at IS NULL
     ORDER BY fecha_programada`,
    [pid]
  );
  console.log('\nCUOTAS');
  for (const x of c) console.log(JSON.stringify(x));
  const [pg] = await conn.query(
    `SELECT id, monto_pagado, fecha_pago, registrado_por_admin, cobrador_id
     FROM Pagos WHERE prestamo_id = ? AND deleted_at IS NULL ORDER BY fecha_pago`,
    [pid]
  );
  console.log('\nPAGOS');
  for (const x of pg) console.log(JSON.stringify(x));

  // Sum pagos vs programado
  const sumPagos = pg.reduce((a, x) => a + Number(x.monto_pagado), 0);
  const sumProg = c.reduce((a, x) => a + Number(x.monto_programado), 0);
  const sumCuotaPag = c.reduce((a, x) => a + Number(x.monto_pagado || 0), 0);
  console.log('\nSUMAS', { sumPagos, sumProg, sumCuotaPag, saldo: Number(p[0].saldo_pendiente) });
  await conn.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

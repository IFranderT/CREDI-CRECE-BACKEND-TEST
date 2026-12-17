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

  for (const nombre of ['Luis Elena', 'Francisco Alberto']) {
    console.log('\n==========', nombre, '==========');
    const [clientes] = await conn.query(
      `SELECT c.* FROM Clientes c WHERE c.nombre_completo LIKE ? AND c.deleted_at IS NULL`,
      [`%${nombre}%`]
    );
    for (const c of clientes) {
      console.log('Cliente:', c.id, c.nombre_completo);
      const [prestamos] = await conn.query(
        `SELECT id, monto_desembolsado, monto_total_pagar, saldo_pendiente, plazo_semanas,
                tasa_interes_aplicada, cuota_semanal_base, estado, fecha_desembolso,
                dias_de_cobro, periodicidad, frecuencia_semana
         FROM Prestamos WHERE cliente_id = ? AND deleted_at IS NULL ORDER BY fecha_desembolso DESC`,
        [c.id]
      );
      for (const p of prestamos) {
        console.log('Prestamo:', JSON.stringify(p, null, 2));
        const [hist] = await conn.query(
          `SELECT id, fecha_original, fecha_anticipo, estado, comentario, created_at, cuota_id
           FROM Historial_Anticipos WHERE prestamo_id = ? AND deleted_at IS NULL ORDER BY created_at DESC`,
          [p.id]
        );
        console.log('Historial anticipos:', JSON.stringify(hist, null, 2));
        const [cuotas] = await conn.query(
          `SELECT id, DATE_FORMAT(fecha_programada,'%Y-%m-%d') fecha, estado, monto_programado, monto_pagado, updated_at
           FROM Cuotas_Calendario WHERE prestamo_id = ? AND deleted_at IS NULL
           ORDER BY fecha_programada LIMIT 15`,
          [p.id]
        );
        console.log('Primeras cuotas:', JSON.stringify(cuotas, null, 2));
        const [neg] = await conn.query(
          `SELECT * FROM Historial_Prorrogas WHERE prestamo_id = ? ORDER BY created_at DESC LIMIT 5`,
          [p.id]
        ).catch(() => [[]]);
        console.log('Prorrogas/neg:', JSON.stringify(neg, null, 2));
      }
    }
  }
  await conn.end();
})().catch((e) => { console.error(e); process.exit(1); });

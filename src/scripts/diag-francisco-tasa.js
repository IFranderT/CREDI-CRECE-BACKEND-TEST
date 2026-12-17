require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const mysql = require('mysql2/promise');

const PID = '1226a281-56cc-40d5-8f12-72530d489bc3';

(async () => {
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: 4000,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    ssl: { rejectUnauthorized: true },
  });

  const [rows] = await conn.query(
    `SELECT p.id, p.cliente_id, c.nombre_completo,
            p.monto_desembolsado, p.plazo_semanas, p.tasa_interes_aplicada,
            p.monto_total_pagar, p.cuota_semanal_base, p.fecha_desembolso,
            p.cobrador_registro_id, p.cobrador_entrega_id,
            ur.nombre_completo AS registrado_por,
            ue.nombre_completo AS entregado_por,
            p.numero_recibo_fisico, p.updated_at
     FROM Prestamos p
     JOIN Clientes c ON c.id = p.cliente_id
     LEFT JOIN Usuarios ur ON ur.id = p.cobrador_registro_id
     LEFT JOIN Usuarios ue ON ue.id = p.cobrador_entrega_id
     WHERE p.id = ?`,
    [PID]
  );
  console.log('Prestamo:', JSON.stringify(rows[0], null, 2));

  const p = rows[0];
  const cap = Number(p.monto_desembolsado);
  const plazo = Number(p.plazo_semanas);
  const tasaGlobal = Number(p.tasa_interes_aplicada);
  const meses = plazo / 4;
  const tasaMensual = tasaGlobal / meses;
  console.log({
    meses_financieros: meses,
    tasa_global_pct: (tasaGlobal * 100).toFixed(2) + '%',
    tasa_mensual_implicita_pct: (tasaMensual * 100).toFixed(2) + '%',
    total_contrato_por_tasa: Number((cap * (1 + tasaGlobal)).toFixed(2)),
  });

  // Renovaciones / log si existe
  try {
    const [ren] = await conn.query(
      `SELECT * FROM Renovaciones_Log WHERE prestamo_nuevo_id = ? OR prestamo_anterior_id = ? LIMIT 5`,
      [PID, PID]
    );
    console.log('Renovaciones_Log:', JSON.stringify(ren, null, 2));
  } catch (e) {
    console.log('Renovaciones_Log:', e.message);
  }

  await conn.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

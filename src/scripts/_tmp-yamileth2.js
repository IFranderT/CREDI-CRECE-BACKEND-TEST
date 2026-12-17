require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query, pool } = require('../config/db');

(async () => {
  const clientes = await query(`
    SELECT c.id, c.nombre_completo, c.cedula, u.nombre_completo cobrador,
           p.id prestamo_id, p.estado, ROUND(p.saldo_pendiente,2) saldo,
           p.numero_recibo_fisico recibo, p.monto_desembolsado, p.fecha_desembolso,
           p.renovacion_previa_id
    FROM Clientes c
    LEFT JOIN Prestamos p ON p.cliente_id = c.id AND p.deleted_at IS NULL
    LEFT JOIN Usuarios u ON u.id = c.cobrador_id
    WHERE c.deleted_at IS NULL
      AND (c.cedula LIKE '%489300179%' OR c.nombre_completo LIKE '%HERN%DAVILA%')
    ORDER BY c.id, p.fecha_desembolso DESC
  `);
  const log283 = await query(`
    SELECT r.*, p.numero_recibo_fisico, c.nombre_completo
    FROM Renovaciones_Log r
    JOIN Prestamos p ON p.id = r.prestamo_nuevo_id
    JOIN Clientes c ON c.id = p.cliente_id
    WHERE c.id = 'CC-283' AND p.numero_recibo_fisico = '002037'
  `);
  console.log(JSON.stringify({ clientes, log283 }, null, 2));
  await pool.end();
})();

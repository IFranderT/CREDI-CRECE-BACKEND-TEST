require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query, pool } = require('../config/db');

const VIELKA = 'COB-mq879bqw';

async function main() {
  const pagos = await query(`
    SELECT pg.id, pg.monto_pagado, pg.cobrador_id AS pago_cobrador, pg.operador_id,
           c.id AS cliente_id, c.nombre_completo, c.cobrador_id AS cliente_cobrador, c.updated_at,
           uc.nombre_completo AS ruta_nombre, uo.nombre_completo AS cobro_nombre
    FROM Pagos pg
    JOIN Prestamos p ON p.id = pg.prestamo_id
    JOIN Clientes c ON c.id = p.cliente_id
    LEFT JOIN Usuarios uc ON c.cobrador_id = uc.id
    LEFT JOIN Usuarios uo ON pg.cobrador_id = uo.id
    WHERE DATE(pg.fecha_pago) = CURDATE() AND pg.deleted_at IS NULL
    ORDER BY c.nombre_completo
  `);

  console.log('=== 5 COBROS HOY — asignación en Clientes vs quién cobró ===\n');
  for (const p of pagos) {
    const ok = p.cliente_cobrador === VIELKA;
    console.log(
      ok ? '✓ ruta Vielka' : '✗ ruta ' + (p.ruta_nombre || p.cliente_cobrador),
      '|',
      p.nombre_completo,
      '| cobró:',
      p.cobro_nombre,
      '| cliente.updated_at:',
      p.updated_at
    );
  }

  const rutas = await query(`
    SELECT c.nombre_completo, u.nombre_completo AS ruta_en_rc
    FROM Pagos pg
    JOIN Prestamos p ON p.id = pg.prestamo_id
    JOIN Clientes c ON c.id = p.cliente_id
    JOIN Ruta_Clientes rc ON rc.cliente_id = c.id
    JOIN Rutas r ON r.id = rc.ruta_id AND r.activa = 1
    LEFT JOIN Usuarios u ON r.cobrador_id = u.id
    WHERE DATE(pg.fecha_pago) = CURDATE() AND pg.deleted_at IS NULL
    ORDER BY c.nombre_completo
  `);
  console.log('\n=== En qué Ruta_Clientes están hoy ===\n');
  rutas.forEach((r) => console.log(' ', r.nombre_completo, '→', r.ruta_en_rc));

  const mal = pagos.filter((p) => p.cliente_cobrador !== VIELKA);
  if (mal.length) {
    console.log('\n=== INCONSISTENCIA: cobró Vielka pero Clientes.cobrador_id no es Vielka ===');
    mal.forEach((p) => console.log(' ', p.cliente_id, p.nombre_completo, '→', p.ruta_nombre));
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => pool.end());

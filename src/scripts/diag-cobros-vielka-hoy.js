/**
 * Diagnóstico: cobros de Vielka (cobrador1) hoy en TiDB + zona Nicaragua.
 * Uso: node src/scripts/diag-cobros-vielka-hoy.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env') });
const { query, pool } = require('../config/db');
const { rangoDiaLocal } = require('../utils/fechasSql');

async function main() {
  const [cob] = await query(
    `SELECT id, email, nombre_completo FROM Usuarios
     WHERE email = 'cobrador1' OR nombre_completo LIKE '%Vielka%' LIMIT 1`
  );
  if (!cob) {
    console.log('No se encontró cobrador Vielka');
    await pool.end();
    return;
  }
  console.log('Cobrador:', cob.id, cob.nombre_completo, cob.email);

  const { inicio, fin } = rangoDiaLocal(new Date());
  console.log('Rango Nicaragua hoy:', inicio, '→', fin);

  const [utc] = await query(
    `SELECT COUNT(*) n, COALESCE(SUM(monto_pagado),0) total
     FROM Pagos WHERE cobrador_id = ? AND deleted_at IS NULL AND DATE(fecha_pago) = CURDATE()`,
    [cob.id]
  );
  const [ni] = await query(
    `SELECT COUNT(*) n, COALESCE(SUM(monto_pagado),0) total
     FROM Pagos WHERE cobrador_id = ? AND deleted_at IS NULL
       AND fecha_pago >= ? AND fecha_pago < ?`,
    [cob.id, inicio, fin]
  );
  const [totalHist] = await query(
    `SELECT COUNT(*) n FROM Pagos WHERE cobrador_id = ? AND deleted_at IS NULL`,
    [cob.id]
  );

  console.log('\nPagos CURDATE() UTC:', utc.n, 'monto', Number(utc.total).toFixed(2));
  console.log('Pagos rango Nicaragua:', ni.n, 'monto', Number(ni.total).toFixed(2));
  console.log('Pagos históricos totales (carga masiva):', totalHist.n);

  const recientes = await query(
    `SELECT pg.id, pg.monto_pagado, pg.fecha_pago, pg.latitud, pg.longitud,
            c.nombre_completo, c.id AS codigo_cliente
     FROM Pagos pg
     JOIN Prestamos p ON p.id = pg.prestamo_id
     JOIN Clientes c ON c.id = p.cliente_id
     WHERE pg.cobrador_id = ? AND pg.deleted_at IS NULL
     ORDER BY pg.fecha_pago DESC LIMIT 20`,
    [cob.id]
  );

  console.log('\nÚltimos 20 pagos en nube:');
  for (const r of recientes) {
    const esHoy = r.fecha_pago >= inicio && r.fecha_pago < fin;
    console.log(
      `  ${esHoy ? '★' : ' '} ${r.fecha_pago} | ${r.nombre_completo} | C$ ${Number(r.monto_pagado).toFixed(2)} | GPS ${r.latitud},${r.longitud}`
    );
  }

  const gestiones = await query(
    `SELECT COUNT(*) n FROM Gestiones_No_Pago
     WHERE cobrador_id = ? AND deleted_at IS NULL AND fecha_gestion >= ? AND fecha_gestion < ?`,
    [cob.id, inicio, fin]
  );
  console.log('\nGestiones no pago hoy (NI):', gestiones[0]?.n ?? 0);

  await pool.end();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

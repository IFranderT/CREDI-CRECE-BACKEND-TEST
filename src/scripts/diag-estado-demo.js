require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query, pool } = require('../config/db');
const { buildAgendaCobrador } = require('../utils/agendaCobrador');

async function main() {
  const nombres = await query(`
    SELECT SUBSTRING_INDEX(nombre_completo, ' ', 2) AS inicio, COUNT(*) n
    FROM Clientes WHERE deleted_at IS NULL
    GROUP BY SUBSTRING_INDEX(nombre_completo, ' ', 2)
    ORDER BY n DESC LIMIT 10`);
  console.log('=== Top nombres (2 palabras) ===');
  nombres.forEach((r) => console.log(`  ${r.n} x ${r.inicio}`));

  const [c0] = await query(`
    SELECT COUNT(*) n FROM Cuotas_Calendario cc
    JOIN Prestamos p ON p.id=cc.prestamo_id AND p.estado='Activo'
    WHERE cc.estado IN ('Programada','Parcial') AND cc.deleted_at IS NULL
      AND (cc.monto_programado - cc.monto_pagado) < 1`);
  console.log('\nCuotas pendientes < C$1:', c0.n);

  const sample = await query(`
    SELECT c.nombre_completo, p.cuota_semanal_base, p.saldo_pendiente,
           cc.monto_programado, cc.monto_pagado,
           (cc.monto_programado - cc.monto_pagado) AS pendiente
    FROM Cuotas_Calendario cc
    JOIN Prestamos p ON p.id=cc.prestamo_id AND p.estado='Activo'
    JOIN Clientes c ON c.id=p.cliente_id
    WHERE cc.estado IN ('Programada','Parcial') AND cc.deleted_at IS NULL
      AND cc.fecha_programada <= CURDATE()
      AND (cc.monto_programado - cc.monto_pagado) < 10
    LIMIT 12`);
  console.log('\nCuotas bajas hoy:');
  sample.forEach((r) =>
    console.log(`  ${r.nombre_completo?.slice(0, 35)} | pend=${Number(r.pendiente).toFixed(2)} | cuota_base=${r.cuota_semanal_base} | saldo=${r.saldo_pendiente}`)
  );

  const cob = await query(`SELECT id FROM Usuarios WHERE email='cobrador2' LIMIT 1`);
  if (cob[0]) {
    const ag = await buildAgendaCobrador(query, cob[0].id);
    const bajos = ag.agenda.filter((a) => Number(a.monto_programado || 0) < 10);
    console.log(`\nAgenda cobrador2 monto < 10: ${bajos.length}/${ag.agenda.length}`);
    bajos.slice(0, 8).forEach((a) =>
      console.log(`  ${a.nombre_completo?.slice(0, 35)} | monto=${a.monto_programado}`)
    );
    console.log('\nMuestra agenda (5):');
    ag.agenda.slice(0, 5).forEach((a) =>
      console.log(`  ${a.nombre_completo} | C$ ${a.monto_programado}`)
    );
  }
}

main().finally(() => pool.end());

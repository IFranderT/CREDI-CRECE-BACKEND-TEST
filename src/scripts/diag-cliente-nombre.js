require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query, pool } = require('../config/db');
const { buildAgendaCobrador } = require('../utils/agendaCobrador');
const { hoyISO } = require('../utils/zonaHoraria');

const buscar = (process.argv[2] || '').toLowerCase();

async function main() {
  const [c] = await query('SELECT COUNT(*) AS n FROM Clientes WHERE deleted_at IS NULL');
  const [p] = await query(`SELECT COUNT(*) AS n FROM Prestamos WHERE estado = 'Activo' AND deleted_at IS NULL`);
  console.log('Cartera:', c.n, 'clientes,', p.n, 'activos\n');

  if (buscar) {
    const rows = await query(
      `SELECT c.nombre_completo, p.saldo_pendiente, p.cuota_semanal_base, p.id AS prestamo_id
       FROM Clientes c
       JOIN Prestamos p ON p.cliente_id = c.id AND p.estado = 'Activo' AND p.deleted_at IS NULL
       WHERE LOWER(c.nombre_completo) LIKE ?`,
      [`%${buscar}%`]
    );
    console.log(`Búsqueda "${buscar}":`, rows.length);
    rows.forEach((r) => console.log(' ', r.nombre_completo, '| saldo', r.saldo_pendiente, '| cuota', r.cuota_semanal_base));
  }

  const cobs = await query(`SELECT id, email FROM Usuarios WHERE email IN ('cobrador1','cobrador2')`);
  for (const cob of cobs) {
    const agenda = await buildAgendaCobrador(query, cob.id);
    let bajos = agenda.agenda.filter(
      (a) => Number(a.saldo_pendiente || 0) > 50 && Number(a.monto_programado || 0) < 1
    );
    if (buscar) {
      bajos = bajos.filter((a) => String(a.nombre_completo).toLowerCase().includes(buscar));
    }
    console.log(`\n${cob.email} — cobro hoy < C$1 con saldo > C$50: ${bajos.length}`);
    bajos.slice(0, 15).forEach((a) =>
      console.log(`  ${a.nombre_completo} | cobro=${a.monto_programado} | saldo=${a.saldo_pendiente}`)
    );
  }

  const [ceroBase] = await query(`
    SELECT COUNT(*) AS n FROM Prestamos
    WHERE estado = 'Activo' AND deleted_at IS NULL AND saldo_pendiente > 50
      AND (cuota_semanal_base IS NULL OR cuota_semanal_base < 0.01)`);
  console.log('\nPréstamos activos con cuota_semanal_base ~0:', ceroBase.n);

  const [cuotaCero] = await query(`
    SELECT COUNT(DISTINCT p.id) AS n FROM Prestamos p
    JOIN Cuotas_Calendario cc ON cc.prestamo_id = p.id
    WHERE p.estado = 'Activo' AND p.deleted_at IS NULL AND cc.deleted_at IS NULL
      AND cc.estado IN ('Programada','Parcial')
      AND cc.monto_programado < 0.01 AND p.saldo_pendiente > 50`);
  console.log('Préstamos con cuota calendario programada en C$0:', cuotaCero.n);
}

main().finally(() => pool.end());

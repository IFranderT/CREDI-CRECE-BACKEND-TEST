require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query, pool } = require('../config/db');

async function main() {
  const vid = 'COB-mq879bqw';
  const c2id = 'COB-mq879qxc';

  const rutaDiariaCount = await query(
    `SELECT COUNT(DISTINCT c.id) AS n FROM Clientes c
     INNER JOIN Ruta_Clientes rc ON c.id = rc.cliente_id
     INNER JOIN Rutas r ON rc.ruta_id = r.id AND r.cobrador_id = ? AND r.activa = 1
     WHERE c.deleted_at IS NULL AND c.cobrador_id = ?`,
    [vid, vid]
  );
  console.log('Vielka — clientes que ve ruta-diaria:', rutaDiariaCount[0]?.n);

  const porCobrador = await query(
    `SELECT cobrador_id, COUNT(*) AS n FROM Clientes WHERE deleted_at IS NULL GROUP BY cobrador_id`
  );
  console.log('\nClientes por cobrador_id:');
  for (const row of porCobrador) {
    const name = await query('SELECT nombre_completo FROM Usuarios WHERE id = ?', [row.cobrador_id]);
    console.log(`  ${name[0]?.nombre_completo || row.cobrador_id || 'NULL'}: ${row.n}`);
  }

  const cart = await query(
    `SELECT clave, valor, updated_at FROM Parametros_Globales WHERE clave = 'CARTERA_DEMO_VERSION'`
  );
  console.log('\nCARTERA_DEMO_VERSION:', cart[0] || '(no existe)');

  const mismatchV = await query(
    `SELECT COUNT(*) AS n FROM Ruta_Clientes rc
     JOIN Rutas r ON r.id = rc.ruta_id
     JOIN Clientes c ON c.id = rc.cliente_id
     WHERE r.cobrador_id = ? AND c.cobrador_id != ? AND c.deleted_at IS NULL`,
    [vid, vid]
  );
  console.log('En ruta Vielka pero cobrador_id != Vielka:', mismatchV[0]?.n);

  const recientesV = await query(
    `SELECT c.id, c.nombre_completo, c.updated_at
     FROM Clientes c WHERE c.cobrador_id = ? AND c.deleted_at IS NULL
     ORDER BY c.updated_at DESC LIMIT 15`,
    [vid]
  );
  console.log('\nÚltimos 15 asignados a Vielka (por updated_at):');
  recientesV.forEach((s) => console.log(`  ${s.updated_at} | ${s.id} | ${s.nombre_completo}`));

  const recientesC2 = await query(
    `SELECT c.id, c.nombre_completo, c.updated_at
     FROM Clientes c WHERE c.cobrador_id = ? AND c.deleted_at IS NULL
     ORDER BY c.updated_at DESC LIMIT 5`,
    [c2id]
  );
  console.log('\nÚltimos 5 aún en Cobrador 2:');
  recientesC2.forEach((s) => console.log(`  ${s.updated_at} | ${s.id} | ${s.nombre_completo}`));
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => pool.end());

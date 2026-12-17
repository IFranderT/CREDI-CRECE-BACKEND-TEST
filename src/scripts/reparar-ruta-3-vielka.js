/**
 * Danilo, Flor y Máximo: cobró Vielka hoy pero Clientes.cobrador_id sigue Cobrador 2.
 * Reasigna a Vielka + sincroniza ruta (confirmado por admin: siempre fueron de ella).
 *
 *   node src/scripts/reparar-ruta-3-vielka.js --dry-run
 *   node src/scripts/reparar-ruta-3-vielka.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query, getConnection, pool } = require('../config/db');
const { sincronizarRutaClienteAsignado, optimizarOrdenRuta } = require('../utils/rutas');
const { bumpCarteraVersion } = require('../utils/carteraVersion');

const VIELKA = 'COB-mq879bqw';
const CLIENTES = ['CC-2187', 'CC-2037', 'CC-2163']; // Danilo, Flor, Máximo

async function main() {
  const dry = process.argv.includes('--dry-run');
  const rows = await query(
    `SELECT c.id, c.nombre_completo, c.cobrador_id, u.nombre_completo AS cobrador_nombre
     FROM Clientes c LEFT JOIN Usuarios u ON u.id = c.cobrador_id
     WHERE c.id IN (${CLIENTES.map(() => '?').join(',')})`,
    CLIENTES
  );
  console.log('Estado actual:');
  rows.forEach((r) => console.log(`  ${r.id} ${r.nombre_completo} → ${r.cobrador_nombre || r.cobrador_id}`));

  if (dry) {
    console.log('\n(dry-run) Se asignarían a Vielka y se optimizaría su ruta.');
    return;
  }

  const [vielka] = await query('SELECT nombre_completo FROM Usuarios WHERE id = ?', [VIELKA]);
  const conn = await getConnection();
  try {
    await conn.beginTransaction();
    for (const id of CLIENTES) {
      await conn.execute(
        `UPDATE Clientes SET cobrador_id = ?, updated_at = NOW() WHERE id = ?`,
        [VIELKA, id]
      );
      const rutaId = await sincronizarRutaClienteAsignado(id, VIELKA, vielka?.nombre_completo, conn);
      if (rutaId) await optimizarOrdenRuta(rutaId, undefined, undefined, conn);
    }
    await bumpCarteraVersion(conn);
    await conn.commit();
    console.log('\n✓ 3 clientes reasignados a Vielka. Cartera actualizada.');
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => pool.end());

require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query, pool } = require('../config/db');

async function main() {
  const activados = await query(
    `SELECT device_id, activado_at FROM Licencias_Activados ORDER BY activado_at DESC LIMIT 10`
  );
  const codigos = await query(
    `SELECT device_id, created_at, used_at FROM Licencias_Codigos ORDER BY created_at DESC LIMIT 5`
  );
  const health = await fetch('https://ccrece.vercel.app/api/health').then((r) => r.json());

  console.log('=== API health ===');
  console.log(JSON.stringify(health, null, 2));
  console.log('\n=== Dispositivos activados ===');
  if (!activados.length) console.log('  (ninguno)');
  activados.forEach((r) => {
    const id = r.device_id;
    const corto = id.length > 20 ? `${id.slice(0, 12)}…${id.slice(-6)}` : id;
    console.log(`  ${corto}  activado: ${r.activado_at}`);
  });
  console.log('\n=== Últimos códigos solicitados ===');
  codigos.forEach((r) => {
    const id = String(r.device_id || '');
    const corto = id.length > 20 ? `${id.slice(0, 12)}…${id.slice(-6)}` : id;
    console.log(`  ${corto}  creado: ${r.created_at}  usado: ${r.used_at || 'pendiente'}`);
  });
  console.log(`\nTotal activados: ${activados.length}`);
}

main()
  .catch((e) => {
    console.error(e.message);
    process.exit(1);
  })
  .finally(() => pool.end());

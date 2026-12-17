/**
 * Marca un valor solo en BD nueva; consulta un dato público vía SQL local
 * y compara fingerprints vieja vs nueva. Para saber si Vercel cambió,
 * usa un marker en Parametros_Globales en NUEVA y lee con login API... 
 * Más simple: comparar updated_at max de Pagos en ambas + pedir a health
 * no basta. Insertamos marker SOLO en nueva, leemos ambas; luego
 * pedimos a la API un endpoint que lea ese parametro.
 */
const path = require('path');
const mysql = require('mysql2/promise');
require('dotenv').config({ path: path.join(__dirname, '../../.env.nuevo') });

const MARKER_KEY = 'MIGRACION_PROBE_HOST';
const MARKER_VAL = 'tokyo-ap-northeast-1-' + Date.now();

async function poolFor(cfg) {
  return mysql.createPool({
    host: cfg.host,
    user: cfg.user,
    password: cfg.password,
    database: cfg.database,
    port: Number(cfg.port || 4000),
    ssl: { minVersion: 'TLSv1.2', rejectUnauthorized: true },
    connectionLimit: 1,
  });
}

async function main() {
  const vieja = {
    host: process.env.DB_HOST,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME || 'microfinanzas_nica',
    port: process.env.DB_PORT || 4000,
    label: 'vieja-local-env',
  };
  const nueva = {
    host: process.env.MIGRA_HOST || 'gateway01.ap-northeast-1.prod.aws.tidbcloud.com',
    user: process.env.MIGRA_USER || 'Bm5pL4qvxD4KcVx.root',
    password: process.env.MIGRA_PASSWORD,
    database: process.env.MIGRA_DATABASE || 'microfinanzas_nica',
    port: process.env.MIGRA_PORT || 4000,
    label: 'nueva-tokyo',
  };
  if (!nueva.password) throw new Error('MIGRA_PASSWORD requerida');

  const pOld = await poolFor(vieja);
  const pNew = await poolFor(nueva);

  // Marker solo en NUEVA
  await pNew.execute(
    `INSERT INTO Parametros_Globales (id, clave, valor, descripcion, is_synced)
     VALUES (?, ?, ?, 'probe migracion', 1)
     ON DUPLICATE KEY UPDATE valor = VALUES(valor), updated_at = NOW()`,
    ['PROBE-MIGRA-HOST', MARKER_KEY, MARKER_VAL]
  );

  const [[oldM]] = await pOld.execute(
    `SELECT valor FROM Parametros_Globales WHERE clave = ? LIMIT 1`,
    [MARKER_KEY]
  ).catch(() => [[{}]]);
  const [[newM]] = await pNew.execute(
    `SELECT valor FROM Parametros_Globales WHERE clave = ? LIMIT 1`,
    [MARKER_KEY]
  );

  // Fingerprints
  const [[oldFp]] = await pOld.execute(
    `SELECT COUNT(*) AS pagos, MAX(fecha_pago) AS max_pago FROM Pagos WHERE deleted_at IS NULL`
  );
  const [[newFp]] = await pNew.execute(
    `SELECT COUNT(*) AS pagos, MAX(fecha_pago) AS max_pago FROM Pagos WHERE deleted_at IS NULL`
  );

  // Login API y leer permisos/raw no expone marker. Usar query vía script que
  // el health no da. Alternativa: endpoint inexistente.
  // Leemos con mysql desde... no. Usamos fetch a un admin que necesite token.
  // Mejor: comparar si Vercel DB_HOST tip — llamar API que ejecute SELECT DATABASE/host
  // No existe. Usamos trick: escribir en NUEVA un cliente fake no — 
  // Usar fetch health no sirve.
  //
  // Trick usable: sync o login no. 
  // Crear endpoint no.
  // 
  // Pedir a la API el valor del parametro vía getPermisos no.
  // 
  // Usaremos: intentar login y luego GET algo... 
  // Revisar si hay ruta pública.
  //
  // Practical: use `npx vercel env ls` if possible.
  // Or compare by updating JWT - no.
  //
  // Another approach: the API pool connects at cold start. Write marker to NEW.
  // Call an authenticated route... 
  // Simplest probe for user: run SELECT on both and also try 
  // `curl` with a temporary debug - can't.
  //
  // I'll use vercel CLI env pull to /tmp and check DB_HOST without printing password.

  console.log(
    JSON.stringify(
      {
        marker: MARKER_VAL,
        marker_en_vieja: oldM?.valor || null,
        marker_en_nueva: newM?.valor || null,
        pagos_vieja: oldFp,
        pagos_nueva: newFp,
        nota: 'Si Vercel ya usa Tokyo, un redeploy + endpoint que lea el marker lo confirmaría. Intentando vercel env...',
      },
      null,
      2
    )
  );

  await pOld.end();
  await pNew.end();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

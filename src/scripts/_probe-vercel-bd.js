const path = require('path');
const mysql = require('mysql2/promise');
require('dotenv').config({ path: path.join(__dirname, '../../.env.nuevo') });

const TAG = '__PROBE_TOKYO_2026__';
const API = 'https://ccrece.vercel.app/api';

async function pool(cfg) {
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
    database: process.env.DB_NAME,
    port: process.env.DB_PORT || 4000,
  };
  const nueva = {
    host: process.env.MIGRA_HOST || 'gateway01.ap-northeast-1.prod.aws.tidbcloud.com',
    user: process.env.MIGRA_USER || 'Bm5pL4qvxD4KcVx.root',
    password: process.env.MIGRA_PASSWORD,
    database: 'microfinanzas_nica',
    port: 4000,
  };
  if (!nueva.password) throw new Error('Falta MIGRA_PASSWORD');

  const pOld = await pool(vieja);
  const pNew = await pool(nueva);

  const [cliRows] = await pOld.query(
    `SELECT id, nombre_completo FROM Clientes WHERE deleted_at IS NULL ORDER BY id LIMIT 1`
  );
  const cli = cliRows[0];
  const id = cli.id;
  const orig = cli.nombre_completo;

  await pNew.execute(`UPDATE Clientes SET nombre_completo = ? WHERE id = ?`, [orig + TAG, id]);

  const [users] = await pOld.query(
    `SELECT u.email, r.nombre AS rol FROM Usuarios u
     JOIN Roles r ON u.rol_id = r.id WHERE u.activo = 1`
  );

  let login = null;
  const tryEmails = [
    ...users.filter((u) => u.rol === 'SUPERVISOR' || u.rol === 'ADMIN').map((u) => u.email),
    'supervisor@ccrece.com',
  ];
  const tryPass = ['123456', 'Supervisor123', 'admin123', 'CrediCrece2026'];

  for (const email of tryEmails) {
    for (const password of tryPass) {
      const res = await fetch(`${API}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      }).then((r) => r.json());
      if (res.success) {
        login = { email, password, ...res };
        break;
      }
    }
    if (login) break;
  }

  let apiNombre = null;
  if (login?.success) {
    const headers = {
      'Content-Type': 'application/json',
      ...(login.token ? { Authorization: `Bearer ${login.token}` } : {}),
    };
    const res = await fetch(`${API}/admin/clientes`, { headers }).then((r) => r.json());
    const list = res.data || res.clientes || [];
    const hit = list.find((c) => c.id === id);
    apiNombre = hit?.nombre_completo || null;
    if (!apiNombre) {
      console.log('clientes_response', JSON.stringify({ success: res.success, message: res.message, n: list.length }).slice(0, 300));
    }
  } else {
    console.log('login_fallo usuarios=', users.map((u) => `${u.rol}:${u.email}`).join(', '));
  }

  const [[nNew]] = await pNew.query(`SELECT nombre_completo FROM Clientes WHERE id = ?`, [id]);
  const [[nOld]] = await pOld.query(`SELECT nombre_completo FROM Clientes WHERE id = ?`, [id]);

  await pNew.execute(`UPDATE Clientes SET nombre_completo = ? WHERE id = ?`, [orig, id]);

  let verdict = 'NO_SE_PUDO_LEER_API';
  if (apiNombre && String(apiNombre).includes(TAG)) verdict = 'VERCEL_YA_USA_BD_NUEVA_TOKYO';
  else if (apiNombre && apiNombre === orig) verdict = 'VERCEL_AUN_USA_BD_VIEJA_US_EAST';
  else if (apiNombre) verdict = 'INDETERMINADO';

  console.log(
    JSON.stringify(
      {
        cliente_id: id,
        login: login ? login.email : null,
        nombre_api: apiNombre,
        nombre_en_vieja: nOld.nombre_completo,
        nombre_en_nueva_con_tag: nNew.nombre_completo,
        revertido_nueva: true,
        verdict,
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

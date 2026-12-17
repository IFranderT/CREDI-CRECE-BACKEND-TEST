require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const bcrypt = require('bcryptjs');
const { query } = require('../config/db');

(async () => {
  const rows = await query(
    `SELECT u.id, u.email, u.nombre_completo, u.activo, u.deleted_at, u.password_hash,
            r.nombre AS rol, r.id AS rol_id
     FROM Usuarios u
     JOIN Roles r ON u.rol_id = r.id
     WHERE u.id = ? OR LOWER(TRIM(u.email)) = ?`,
    ['USER-SUP-1', 'supervisora']
  );
  console.log('DB user:', rows);
  if (rows[0]) {
    console.log('password_ok', await bcrypt.compare('Supervisor123', rows[0].password_hash));
  }
  const roles = await query(`SELECT id, nombre FROM Roles`);
  console.log('Roles:', roles);

  // Probar API produccion
  const res = await fetch('https://ccrece.vercel.app/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'supervisora', password: 'Supervisor123' }),
  });
  const body = await res.json().catch(() => ({}));
  console.log('API status', res.status, body);
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

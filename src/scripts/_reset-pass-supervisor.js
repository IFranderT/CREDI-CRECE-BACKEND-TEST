require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const bcrypt = require('bcryptjs');
const { query } = require('../config/db');

(async () => {
  const pass = '123456';
  const hash = await bcrypt.hash(pass, 10);
  await query(
    `UPDATE Usuarios
     SET password_hash = ?, email = 'supervisora', nombre_completo = 'Supervisora', activo = 1,
         deleted_at = NULL, updated_at = NOW()
     WHERE id = 'USER-SUP-1'`,
    [hash]
  );

  const res = await fetch('https://ccrece.vercel.app/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'supervisora', password: pass }),
  });
  const body = await res.json();
  console.log('login API', res.status, body.success, body.usuario || body.message);
  console.log('USAR → email: supervisora  password:', pass);
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

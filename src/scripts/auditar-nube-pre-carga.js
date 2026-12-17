/**
 * Audita estado de nube tras limpieza / antes de carga masiva.
 * node src/scripts/auditar-nube-pre-carga.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query, pool } = require('../config/db');

async function count(sql, params = []) {
  const rows = await query(sql, params);
  return Number(rows[0]?.n || 0);
}

async function main() {
  const db = await query('SELECT DATABASE() AS db, NOW() AS ahora');
  const out = {
    conexion: { ok: true, database: db[0]?.db, ahora: db[0]?.ahora },
    conteos: {},
  };

  const tablas = [
    'Clientes',
    'Prestamos',
    'Pagos',
    'Cuotas_Calendario',
    'Ruta_Clientes',
    'Rutas',
    'Historial_Prorrogas',
    'Garantias',
    'Fiadores',
    'Gestiones_No_Pago',
    'Cierre_Caja',
    'Usuarios',
    'Roles',
    'Solicitudes_Correccion_Cobro',
    'Prestamo_Garantias',
    'Castigos_Perdida',
    'Renovaciones_Log',
  ];

  for (const t of tablas) {
    try {
      out.conteos[t] = await count(`SELECT COUNT(*) AS n FROM \`${t}\``);
    } catch (e) {
      out.conteos[t] = null;
      out.conteos[`${t}_err`] = e.message.slice(0, 100);
    }
  }

  out.activos = {
    clientes: await count(
      `SELECT COUNT(*) AS n FROM Clientes WHERE deleted_at IS NULL`
    ).catch(() => out.conteos.Clientes),
    prestamos: await count(
      `SELECT COUNT(*) AS n FROM Prestamos WHERE deleted_at IS NULL`
    ).catch(() => out.conteos.Prestamos),
    prestamos_activos: await count(
      `SELECT COUNT(*) AS n FROM Prestamos WHERE deleted_at IS NULL AND estado = 'Activo'`
    ).catch(() => 0),
    pagos: await count(
      `SELECT COUNT(*) AS n FROM Pagos WHERE deleted_at IS NULL`
    ).catch(() => out.conteos.Pagos),
  };

  out.usuarios = await query(
    `SELECT u.id, u.email, u.nombre_completo, u.activo, r.nombre AS rol
     FROM Usuarios u
     JOIN Roles r ON u.rol_id = r.id
     WHERE r.nombre IN ('COBRADOR', 'ADMIN')
       AND (u.deleted_at IS NULL OR u.deleted_at IS NULL)
     ORDER BY r.nombre, u.nombre_completo`
  );

  try {
    out.rutas = await query(
      `SELECT rt.id, rt.nombre, rt.cobrador_id, u.email AS cobrador_email,
         (SELECT COUNT(*) FROM Ruta_Clientes rc WHERE rc.ruta_id = rt.id) AS n_clientes
       FROM Rutas rt
       LEFT JOIN Usuarios u ON u.id = rt.cobrador_id
       ORDER BY rt.nombre`
    );
  } catch {
    out.rutas = await query(`SELECT * FROM Rutas LIMIT 20`);
  }

  const c = out.conteos;
  const limpia =
    Number(c.Clientes || 0) === 0 &&
    Number(c.Prestamos || 0) === 0 &&
    Number(c.Pagos || 0) === 0 &&
    Number(c.Ruta_Clientes || 0) === 0 &&
    Number(c.Historial_Prorrogas || 0) === 0;

  const cobradores = (out.usuarios || []).filter(
    (u) => u.rol === 'COBRADOR' && Number(u.activo) === 1
  );
  const adminOk = (out.usuarios || []).some(
    (u) => u.rol === 'ADMIN' && Number(u.activo) === 1
  );

  out.veredicto = {
    cartera_vacia: limpia,
    cobradores_activos: cobradores.length,
    admin_ok: adminOk,
    listo_para_carga: limpia && cobradores.length >= 1 && adminOk,
    mensaje: limpia
      ? 'Cartera limpia. Usuarios y rutas base conservados. Lista para carga masiva.'
      : 'Aún hay filas de cartera; no está vacía del todo.',
  };

  console.log(JSON.stringify(out, null, 2));
  await pool.end();
  if (!out.veredicto.listo_para_carga) process.exitCode = 2;
}

main().catch(async (e) => {
  console.error(e);
  try {
    await pool.end();
  } catch {
    /* */
  }
  process.exit(1);
});

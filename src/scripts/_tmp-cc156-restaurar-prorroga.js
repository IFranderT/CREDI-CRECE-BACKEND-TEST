/**
 * Restaura Historial_Prorrogas de CC-156 (Alvaro) que se soft-deleteó
 * al corregir monto 7000→8000. Deja vigente +4 sem (20+4=24).
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.vercel.tokyo-import') });
const mysql = require('mysql2/promise');

(async () => {
  const p = await mysql.createPool({
    host: process.env.DB_HOST,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    port: 4000,
    ssl: { minVersion: 'TLSv1.2', rejectUnauthorized: true },
  });
  const prestamoId = '75fb58cf-8158-42cb-93b5-c1e6ec693a9b';

  const [all] = await p.query(
    `SELECT id, semanas_extra, nueva_cuota_semanal, saldo_anterior, deleted_at, comentario
     FROM Historial_Prorrogas WHERE prestamo_id = ? ORDER BY id DESC`,
    [prestamoId]
  );
  console.log('=== antes ===');
  console.log(JSON.stringify(all, null, 2));

  const [[pr]] = await p.query(
    `SELECT plazo_semanas, monto_desembolsado, monto_total_pagar, cuota_semanal_base
     FROM Prestamos WHERE id = ?`,
    [prestamoId]
  );
  console.log('=== prestamo ===', pr);

  const cuota = Number(pr?.cuota_semanal_base) || 533.33;
  const total = Number(pr?.monto_total_pagar) || 12800;

  const [upd] = await p.query(
    `UPDATE Historial_Prorrogas
     SET deleted_at = NULL,
         nueva_cuota_semanal = ?,
         saldo_anterior = ?,
         updated_at = NOW(),
         is_synced = 1
     WHERE prestamo_id = ?
       AND deleted_at IS NOT NULL`,
    [cuota, total, prestamoId]
  );
  console.log('=== filas restauradas ===', upd.affectedRows);

  const [vig] = await p.query(
    `SELECT id, semanas_extra, nueva_cuota_semanal, saldo_anterior, deleted_at
     FROM Historial_Prorrogas
     WHERE prestamo_id = ? AND (deleted_at IS NULL OR deleted_at = '')`,
    [prestamoId]
  );
  console.log('=== vigentes ===');
  console.log(JSON.stringify(vig, null, 2));

  const [[sum]] = await p.query(
    `SELECT COALESCE(SUM(semanas_extra),0) AS semanas_prorroga
     FROM Historial_Prorrogas
     WHERE prestamo_id = ? AND (deleted_at IS NULL OR deleted_at = '')`,
    [prestamoId]
  );
  console.log('=== suma prórroga ===', sum);
  console.log(
    `OK: plazo prestamo ${pr.plazo_semanas} = base ${pr.plazo_semanas - Number(sum.semanas_prorroga)}+${sum.semanas_prorroga}`
  );

  await p.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

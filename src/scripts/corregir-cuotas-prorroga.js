/**
 * Corrige cuota_semanal_base en activos con prórroga donde la cuota quedó
 * como total/plazo_base en lugar de total/plazo_total.
 * No toca saldo, monto_total_pagar, tasa ni plazo.
 *
 *   node src/scripts/corregir-cuotas-prorroga.js           # dry-run
 *   node src/scripts/corregir-cuotas-prorroga.js --aplicar
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const { query, getConnection, pool } = require('../config/db');
const { bumpCarteraVersion } = require('../utils/carteraVersion');

const APLICAR = process.argv.includes('--aplicar');
const TOL = 0.03;
const money = (n) => Number(Number(n || 0).toFixed(2));

async function listarCandidatos() {
  const rows = await query(`
    SELECT
      c.id AS codigo,
      c.nombre_completo,
      c.cobrador_id,
      p.id AS prestamo_id,
      p.plazo_semanas,
      p.monto_total_pagar,
      p.cuota_semanal_base,
      p.renovacion_previa_id,
      COALESCE((
        SELECT SUM(h.semanas_extra)
        FROM Historial_Prorrogas h
        WHERE h.prestamo_id = p.id AND h.deleted_at IS NULL
      ), 0) AS prorroga,
      (
        SELECT GROUP_CONCAT(
          CONCAT(h.semanas_extra, ':', IFNULL(LEFT(h.comentario, 80), ''))
          SEPARATOR ' | '
        )
        FROM Historial_Prorrogas h
        WHERE h.prestamo_id = p.id AND h.deleted_at IS NULL
      ) AS comentarios
    FROM Prestamos p
    JOIN Clientes c ON c.id = p.cliente_id AND c.deleted_at IS NULL
    WHERE p.deleted_at IS NULL AND p.estado = 'Activo'
    HAVING prorroga > 0
    ORDER BY CAST(SUBSTRING(c.id, 4) AS UNSIGNED), c.id
  `);

  const aCorregir = [];
  const yaOk = [];
  const otros = [];

  for (const r of rows) {
    const total = money(r.monto_total_pagar);
    const plazo = Number(r.plazo_semanas) || 0;
    const pr = Number(r.prorroga) || 0;
    const cuota = money(r.cuota_semanal_base);
    const base = plazo > pr ? plazo - pr : null;

    const baseItem = {
      codigo: r.codigo,
      nombre: r.nombre_completo,
      cobrador_id: r.cobrador_id,
      prestamo_id: r.prestamo_id,
      renovacion: r.renovacion_previa_id ? 1 : 0,
      total,
      plazo,
      base,
      pr,
      cuota,
      comentarios: r.comentarios || '',
    };

    if (!base || base < 1 || plazo < 1 || total <= 0) {
      otros.push({ ...baseItem, reason: 'plazo_invalido' });
      continue;
    }

    const espTotal = money(total / plazo);
    const espBase = money(total / base);
    const matchTotal = Math.abs(cuota - espTotal) <= TOL;
    const matchBase = Math.abs(cuota - espBase) <= TOL;

    if (matchTotal) {
      yaOk.push({ ...baseItem, espTotal });
    } else if (matchBase) {
      aCorregir.push({ ...baseItem, espTotal, espBase, cuota_nueva: espTotal });
    } else {
      otros.push({ ...baseItem, espTotal, espBase, reason: 'cuota_no_coincide' });
    }
  }

  return { aCorregir, yaOk, otros, totalConProrroga: rows.length };
}

async function main() {
  const { aCorregir, yaOk, otros, totalConProrroga } = await listarCandidatos();

  console.log(
    JSON.stringify(
      {
        modo: APLICAR ? 'APLICAR' : 'DRY-RUN',
        total_activos_con_prorroga: totalConProrroga,
        ya_ok: yaOk.length,
        a_corregir: aCorregir.length,
        otros: otros.length,
        muestra_otros: otros.slice(0, 20),
        correcciones: aCorregir.map((x) => ({
          codigo: x.codigo,
          nombre: x.nombre,
          cobrador_id: x.cobrador_id,
          renovacion: x.renovacion,
          plazo: `${x.base}+${x.pr}=${x.plazo}`,
          total: x.total,
          cuota_actual: x.cuota,
          cuota_nueva: x.cuota_nueva,
          comentarios: x.comentarios,
        })),
      },
      null,
      2
    )
  );

  if (!APLICAR) {
    console.log('\nDry-run OK. Ejecute con --aplicar para grabar.');
    await pool.end();
    return;
  }

  if (!aCorregir.length) {
    console.log('Nada que corregir.');
    await pool.end();
    return;
  }

  const conn = await getConnection();
  const cobradorIds = new Set();
  try {
    await conn.beginTransaction();
    for (const x of aCorregir) {
      await conn.execute(
        `UPDATE Prestamos SET
           cuota_semanal_base = ?,
           updated_at = NOW(),
           is_synced = 1
         WHERE id = ? AND deleted_at IS NULL AND estado = 'Activo'`,
        [x.cuota_nueva, x.prestamo_id]
      );
      if (x.cobrador_id) cobradorIds.add(x.cobrador_id);
    }
    await bumpCarteraVersion(conn, [...cobradorIds]);
    await conn.commit();
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }

  console.log(
    JSON.stringify(
      {
        aplicado: aCorregir.length,
        cobradores_bump: [...cobradorIds],
      },
      null,
      2
    )
  );
  await pool.end();
}

main().catch(async (e) => {
  console.error(e);
  try {
    await pool.end();
  } catch {
    /* ignore */
  }
  process.exit(1);
});

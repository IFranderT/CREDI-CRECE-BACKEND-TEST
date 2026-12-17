/**
 * Sube CC-109 (Magdiel) y CC-186 (Sergio) como préstamos NUEVOS, ignorando historial.
 * - Magdiel: 12,000 @ 30% → plazo base 12 sem + 1 prórroga (=13)
 * - Sergio: 5,000 @ 15% → 6 semanas
 *
 * Uso: node src/scripts/cargar-magdiel-sergio-nuevos.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const XLSX = require('xlsx');
const { query, getConnection, pool } = require('../config/db');
const { importarFilas } = require('../utils/cargaMasivaPrestamos');
const { aplicarProrrogaEnNube } = require('../utils/prorrogasNube');
const { bumpCarteraVersion } = require('../utils/carteraVersion');

const ROOT = path.join(__dirname, '../../..');
const CARGA16 = path.join(ROOT, 'CrediCrece_carga_masiva_desde_cartera_16072026.xlsx');
const SALDOS = path.join(ROOT, 'Saldos Credicrece al 26072026 new.xlsx');
const FECHA_NUEVO = '2026-07-28';

function num(v) {
  if (v === '' || v == null) return null;
  const n = Number(String(v).replace(/[C$\s,%]/gi, '').trim());
  return Number.isFinite(n) ? n : null;
}

(async () => {
  const c16 = XLSX.utils.sheet_to_json(XLSX.readFile(CARGA16).Sheets.Cartera, { defval: '' });
  const by = new Map(c16.map((r) => [String(r.codigo_cliente).toUpperCase(), r]));
  const mag = by.get('CC-109');
  const ser = by.get('CC-186');
  if (!mag || !ser) throw new Error('Faltan CC-109 o CC-186 en carga 16 (datos de cliente)');

  // Motor: tasa_mensual 10% × (plazo/4 meses) = % producto
  // Magdiel 30% en 12 sem → 10% * 3 = 30%. Luego +1 prórroga.
  // Sergio 15% en 6 sem → 10% * 1.5 = 15%.
  const filas = [
    {
      codigo_cliente: 'CC-109',
      cedula: mag.cedula,
      documento_tipo: 'nacional',
      primer_nombre: mag.primer_nombre,
      segundo_nombre: mag.segundo_nombre,
      primer_apellido: mag.primer_apellido,
      segundo_apellido: mag.segundo_apellido,
      nombre_completo: mag.nombre_completo,
      telefono: mag.telefono,
      direccion: mag.direccion,
      actividad_economica: mag.actividad_economica,
      cobrador_email: mag.cobrador_email || 'cobrador1',
      monto_desembolsado: 12000,
      plazo_semanas: 12,
      tasa_mensual: 10,
      tipo_frecuencia: 'SEMANAL',
      dias_cobro: String(mag.dias_cobro || 'SABADO').toUpperCase(),
      fecha_desembolso: FECHA_NUEVO,
      saldo_pendiente: 15600,
      monto_pagado_historico: 0,
      semanas_pagadas: 0,
      fecha_ultimo_abono: '',
    },
    {
      codigo_cliente: 'CC-186',
      cedula: ser.cedula,
      documento_tipo: 'nacional',
      primer_nombre: ser.primer_nombre,
      segundo_nombre: ser.segundo_nombre,
      primer_apellido: ser.primer_apellido,
      segundo_apellido: ser.segundo_apellido,
      nombre_completo: ser.nombre_completo,
      telefono: ser.telefono,
      direccion: ser.direccion,
      actividad_economica: ser.actividad_economica,
      cobrador_email: ser.cobrador_email || 'cobrador1',
      monto_desembolsado: 5000,
      plazo_semanas: 6,
      tasa_mensual: 10,
      tipo_frecuencia: 'SEMANAL',
      dias_cobro: String(ser.dias_cobro || 'JUEVES').toUpperCase(),
      fecha_desembolso: FECHA_NUEVO,
      saldo_pendiente: 5750,
      monto_pagado_historico: 0,
      semanas_pagadas: 0,
      fecha_ultimo_abono: '',
    },
  ];

  console.log('Importando:', filas.map((f) => ({
    codigo: f.codigo_cliente,
    desemb: f.monto_desembolsado,
    plazo: f.plazo_semanas,
    saldo: f.saldo_pendiente,
  })));

  const res = await importarFilas(filas, query, getConnection, { optimizar_rutas: false });
  console.log(JSON.stringify({
    importados: res.importados,
    fallidos: res.fallidos,
    exitos: res.detalle_exitos,
    fallos: res.detalle_fallos,
  }, null, 2));

  if (res.fallidos > 0 && res.importados === 0) {
    await pool.end();
    process.exit(1);
  }

  // Prórroga Magdiel +1 semana (12 + 1 = 13)
  const [p109] = await query(
    `SELECT id FROM Prestamos WHERE cliente_id='CC-109' AND deleted_at IS NULL AND estado='Activo' LIMIT 1`
  );
  if (p109?.id) {
    const conn = await getConnection();
    try {
      await aplicarProrrogaEnNube(conn, {
        prestamo_id: p109.id,
        semanas_extra: 1,
        comentario: 'Renovación Magdiel: 12 sem base (30%) + 1 prórroga = 13',
      });
      console.log('Prórroga +1 aplicada a CC-109');
    } finally {
      conn.release();
    }
  }

  const version = await bumpCarteraVersion();
  const [check] = await query(
    `SELECT c.id, c.nombre_completo, p.monto_desembolsado, p.plazo_semanas, p.tasa_interes_aplicada,
            p.monto_total_pagar, p.saldo_pendiente, p.cuota_semanal_base, p.fecha_desembolso, p.estado,
            (SELECT COALESCE(SUM(semanas_extra),0) FROM Historial_Prorrogas h
             WHERE h.prestamo_id=p.id AND h.deleted_at IS NULL) AS semanas_prorroga
     FROM Clientes c
     JOIN Prestamos p ON p.cliente_id=c.id AND p.deleted_at IS NULL AND p.estado='Activo'
     WHERE c.id IN ('CC-109','CC-186')`
  );
  console.log('NUBE', check);
  console.log('cartera_version', version);

  // Actualizar Saldos new
  try {
    const wb = XLSX.readFile(SALDOS);
    const name = wb.SheetNames[0];
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[name], { defval: '', raw: false });
    const mapSaldo = { '109': 15600, '186': 5750, 'CC-109': 15600, 'CC-186': 5750 };
    for (const row of rows) {
      const no = String(row.No || '');
      if (!(no in mapSaldo) && !(`CC-${no}` in mapSaldo)) continue;
      const k =
        Object.keys(row).find((x) => String(x).trim().toLowerCase() === 'saldo_pendiente') ||
        ' saldo_pendiente ';
      row[k] = mapSaldo[no] ?? mapSaldo[`CC-${no}`];
    }
    const out = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(out, XLSX.utils.json_to_sheet(rows), name);
    XLSX.writeFile(out, SALDOS);
    console.log('Saldos new actualizado');
  } catch (e) {
    console.warn('Saldos new:', e.message);
  }

  await pool.end();
})().catch(async (e) => {
  console.error(e);
  try {
    await pool.end();
  } catch (_) {
    /* ignore */
  }
  process.exit(1);
});

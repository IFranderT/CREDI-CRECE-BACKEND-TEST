/**
 * Exporta cartera activa de TiDB al formato CSV de carga masiva (plantilla app).
 * Uso: node src/scripts/exportar-cartera-desde-bd.js
 * Salida: backend/output/carga_masiva_desde_bd_YYYY-MM-DD.csv
 *         y copia en raíz del proyecto.
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const fs = require('fs');
const path = require('path');
const { query, pool } = require('../config/db');
const { hoyISO } = require('../utils/zonaHoraria');

const COLUMNAS = [
  'cedula',
  'primer_nombre',
  'primer_apellido',
  'segundo_nombre',
  'segundo_apellido',
  'nombre_completo',
  'telefono',
  'direccion',
  'actividad_economica',
  'cobrador_email',
  'monto_desembolsado',
  'plazo_semanas',
  'tasa_mensual',
  'dias_cobro',
  'fecha_desembolso',
  'saldo_pendiente',
  'monto_pagado_historico',
  'fecha_ultimo_abono',
  'semanas_pagadas',
  'latitud',
  'longitud',
  'orden_visita',
];

function escCsv(v) {
  if (v == null || v === '') return '';
  const s = String(v);
  return s.includes(',') || s.includes('"') || s.includes('\n') ? `"${s.replace(/"/g, '""')}"` : s;
}

function fechaISO(v) {
  if (!v) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  const m = String(v).match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : '';
}

function diasCobroCsv(raw) {
  if (!raw) return 'LUNES,MIERCOLES,VIERNES';
  try {
    const arr = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (Array.isArray(arr) && arr.length) return arr.join(',');
  } catch {
    return String(raw).replace(/[\[\]"]/g, '');
  }
  return String(raw);
}

function tasaMensualCsv(tasaAplicada, plazo) {
  const t = Number(tasaAplicada);
  if (!Number.isFinite(t) || t <= 0) return 10;
  if (t <= 1) {
    const meses = Number(plazo) / 4;
    if (meses > 0) return Number((t / meses * 100).toFixed(2));
    return Number((t * 100).toFixed(2));
  }
  return t > 1 && t <= 100 ? t : 10;
}

async function main() {
  const rows = await query(`
    SELECT c.cedula, c.primer_nombre, c.primer_apellido, c.segundo_nombre, c.segundo_apellido,
           c.nombre_completo, c.telefono, c.direccion, c.actividad_economica,
           u.email AS cobrador_email,
           p.monto_desembolsado, p.plazo_semanas, p.tasa_interes_aplicada,
           p.dias_de_cobro, p.fecha_desembolso, p.saldo_pendiente, p.monto_total_pagar,
           c.latitud, c.longitud,
           (SELECT COALESCE(SUM(pg.monto_pagado), 0) FROM Pagos pg
            WHERE pg.prestamo_id = p.id AND pg.deleted_at IS NULL) AS sum_pagos,
           (SELECT MAX(pg.fecha_pago) FROM Pagos pg
            WHERE pg.prestamo_id = p.id AND pg.deleted_at IS NULL) AS fecha_ultimo_abono,
           (SELECT COUNT(*) FROM Cuotas_Calendario cc
            WHERE cc.prestamo_id = p.id AND cc.deleted_at IS NULL
              AND (cc.estado = 'Pagada' OR cc.monto_pagado >= cc.monto_programado - 0.01)) AS cuotas_pagadas,
           (SELECT MIN(rc.orden_visita) FROM Ruta_Clientes rc
            INNER JOIN Rutas r ON r.id = rc.ruta_id AND r.activa = 1 AND r.deleted_at IS NULL
            WHERE rc.cliente_id = c.id AND r.cobrador_id = c.cobrador_id) AS orden_visita
    FROM Prestamos p
    INNER JOIN Clientes c ON c.id = p.cliente_id AND c.deleted_at IS NULL
    LEFT JOIN Usuarios u ON u.id = c.cobrador_id
    WHERE p.estado = 'Activo' AND p.deleted_at IS NULL
    ORDER BY u.email, orden_visita, c.nombre_completo
  `);

  const filas = rows.map((r) => {
    const total = Number(r.monto_total_pagar || 0);
    const saldo = Number(r.saldo_pendiente || 0);
    const pagos = Number(r.sum_pagos || 0);
    const montoHist = pagos > 0.01 ? pagos : Number(Math.max(0, total - saldo).toFixed(2));
    return {
      cedula: r.cedula || '',
      primer_nombre: r.primer_nombre || '',
      primer_apellido: r.primer_apellido || '',
      segundo_nombre: r.segundo_nombre || '',
      segundo_apellido: r.segundo_apellido || '',
      nombre_completo: r.nombre_completo || '',
      telefono: r.telefono || '',
      direccion: r.direccion || '',
      actividad_economica: r.actividad_economica || '',
      cobrador_email: r.cobrador_email || '',
      monto_desembolsado: Number(r.monto_desembolsado || 0),
      plazo_semanas: Number(r.plazo_semanas || 16),
      tasa_mensual: tasaMensualCsv(r.tasa_interes_aplicada, r.plazo_semanas),
      dias_cobro: diasCobroCsv(r.dias_de_cobro),
      fecha_desembolso: fechaISO(r.fecha_desembolso),
      saldo_pendiente: saldo,
      monto_pagado_historico: Number(montoHist.toFixed(2)),
      fecha_ultimo_abono: fechaISO(r.fecha_ultimo_abono),
      semanas_pagadas: '',
      latitud: r.latitud != null ? Number(r.latitud) : '',
      longitud: r.longitud != null ? Number(r.longitud) : '',
      orden_visita: r.orden_visita != null ? Number(r.orden_visita) : '',
    };
  });

  const hoy = hoyISO();
  const lines = [COLUMNAS.join(',')];
  for (const f of filas) {
    lines.push(COLUMNAS.map((c) => escCsv(f[c])).join(','));
  }
  const contenido = `\uFEFF${lines.join('\r\n')}`;

  const outDir = path.join(__dirname, '../../output');
  fs.mkdirSync(outDir, { recursive: true });
  const nombre = `carga_masiva_desde_bd_${hoy}.csv`;
  const outPath = path.join(outDir, nombre);
  const rootPath = path.join(__dirname, '../../../', nombre);

  fs.writeFileSync(outPath, contenido, 'utf8');
  fs.writeFileSync(rootPath, contenido, 'utf8');

  const porCobrador = {};
  for (const f of filas) {
    const k = f.cobrador_email || '(sin cobrador)';
    porCobrador[k] = (porCobrador[k] || 0) + 1;
  }

  console.log(`\n✅ CSV exportado — ${filas.length} préstamos activos`);
  console.log(`   ${outPath}`);
  console.log(`   ${rootPath}`);
  console.log('\nPor cobrador:');
  Object.entries(porCobrador).forEach(([e, n]) => console.log(`   ${e}: ${n}`));
  console.log('\nMuestra (3 filas):');
  filas.slice(0, 3).forEach((f) =>
    console.log(`   ${f.nombre_completo} | ${f.cobrador_email} | saldo C$ ${f.saldo_pendiente}`)
  );
}

main()
  .catch((e) => {
    console.error('❌', e.message);
    process.exit(1);
  })
  .finally(() => pool.end());

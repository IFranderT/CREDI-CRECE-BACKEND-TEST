/**
 * 1) Carga CC-160 desde "Nuevos Creditos Julio 2026 new.xlsx"
 * 2) Genera Excel de inconsistencias con prefijo new para revisión
 *
 * Uso: node src/scripts/cargar-cc160-y-reporte-new.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const fs = require('fs');
const XLSX = require('xlsx');
const mysql = require('mysql2/promise');
const { query, getConnection, pool } = require('../config/db');
const { importarFilas } = require('../utils/cargaMasivaPrestamos');

const ROOT = path.join(__dirname, '../../..');
const NUEVOS_NEW = path.join(ROOT, 'Nuevos Creditos Julio 2026 new.xlsx');
const SALDOS_NEW = path.join(ROOT, 'Saldos Credicrece al 26072026 new.xlsx');
const OUT_INCONS = path.join(ROOT, 'new_Inconsistencias_saldos_vs_nube.xlsx');
const TOL = 2;

function num(v) {
  if (v === '' || v == null) return null;
  const n = Number(String(v).replace(/[C$\s,%]/gi, '').trim());
  return Number.isFinite(n) ? n : null;
}
function txt(v) {
  return String(v ?? '').trim();
}
function r2(v) {
  return Number(Number(v || 0).toFixed(2));
}
function pick(row, ...keys) {
  for (const k of keys) if (row[k] != null && row[k] !== '') return row[k];
  for (const [k, v] of Object.entries(row)) {
    const nk = String(k).trim().toLowerCase();
    for (const want of keys) {
      if (nk === String(want).trim().toLowerCase()) return v;
    }
  }
  return '';
}
function codigoDeNo(no) {
  const n = parseInt(String(no).replace(/^CC-/i, ''), 10);
  return Number.isFinite(n) && n >= 1 ? `CC-${n}` : '';
}
function fechaISO(v) {
  if (v == null || v === '') return '';
  if (v instanceof Date && !Number.isNaN(v.getTime())) {
    try {
      return new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/Managua',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(v);
    } catch {
      return v.toISOString().slice(0, 10);
    }
  }
  const s = String(v).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const m = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})/);
  if (m) {
    let y = Number(m[3]);
    if (y < 100) y += 2000;
    return `${y}-${String(m[1]).padStart(2, '0')}-${String(m[2]).padStart(2, '0')}`;
  }
  return '';
}
function mapCobrador(raw) {
  const s = String(raw || '')
    .trim()
    .toLowerCase();
  if (!s) return 'cobrador1';
  if (s.includes('2')) return 'cobrador2';
  return 'cobrador1';
}

async function cargarCc160() {
  const wb = XLSX.readFile(NUEVOS_NEW, { cellDates: true, raw: true });
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: '', raw: true });
  const r = rows[0];
  if (!r) throw new Error('Nuevos Creditos *new* vacío');

  const code = codigoDeNo(pick(r, 'No'));
  const fila = {
    codigo_cliente: code,
    cedula: txt(pick(r, 'cedula')),
    documento_tipo: 'nacional',
    nombre_completo: txt(pick(r, 'nombre_completo')),
    telefono: txt(pick(r, 'telefono')),
    direccion: txt(pick(r, 'direccion')),
    actividad_economica: txt(pick(r, 'actividad_economica')),
    cobrador_email: mapCobrador(pick(r, 'cobrador_email')),
    monto_desembolsado: num(pick(r, 'monto_desembolsado', ' monto_desembolsado ')),
    plazo_semanas: num(pick(r, 'plazo_semanas')),
    // 0.25 en archivo = 25%/mes → pasar como 25 para el importador
    tasa_mensual: (() => {
      const t = num(pick(r, 'tasa_mensual'));
      if (t == null) return 10;
      if (t > 0 && t <= 1) return Number((t * 100).toFixed(2));
      return t;
    })(),
    tipo_frecuencia: 'SEMANAL',
    dias_cobro: txt(pick(r, 'dias_cobro')).toUpperCase().replace(/\s+/g, ''),
    fecha_desembolso: fechaISO(pick(r, 'fecha_desembolso')) || '2026-07-21',
    saldo_pendiente: num(pick(r, 'saldo_pendiente', ' saldo_pendiente ')),
    monto_pagado_historico: num(pick(r, 'monto_pagado_historico', ' monto_pagado_historico ')),
    fecha_ultimo_abono: fechaISO(pick(r, 'fecha_ultimo_abono')) || '',
    semanas_pagadas: '',
  };
  // Normalizar MARTES
  if (/MARTES/i.test(fila.dias_cobro)) fila.dias_cobro = 'MARTES';

  console.log('Importando fila:', JSON.stringify(fila, null, 2));

  // Si ya existe, no duplicar
  const existentes = await query(
    `SELECT c.id, p.id AS prestamo_id, p.estado, p.saldo_pendiente
     FROM Clientes c
     LEFT JOIN Prestamos p ON p.cliente_id = c.id AND p.deleted_at IS NULL AND p.estado = 'Activo'
     WHERE c.id = ? AND c.deleted_at IS NULL`,
    [code]
  );
  const ex = existentes[0];
  if (ex?.prestamo_id) {
    console.log('Ya existe activo en nube:', ex);
    return { skipped: true, existing: ex, fila };
  }

  const res = await importarFilas([fila], query, getConnection, { optimizar_rutas: true });
  console.log('Resultado import:', JSON.stringify(res, null, 2));
  return { skipped: false, res, fila };
}

async function generarReporteInconsistenciasNew() {
  const saldosWb = XLSX.readFile(SALDOS_NEW);
  const saldos = XLSX.utils.sheet_to_json(saldosWb.Sheets[saldosWb.SheetNames[0]], {
    defval: '',
    raw: false,
  });
  const nuevosWb = XLSX.readFile(NUEVOS_NEW, { cellDates: true, raw: true });
  const nuevos = XLSX.utils.sheet_to_json(nuevosWb.Sheets[nuevosWb.SheetNames[0]], {
    defval: '',
    raw: true,
  });

  const conn = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: 4000,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    ssl: { rejectUnauthorized: true },
  });
  const [nube] = await conn.query(
    `SELECT c.id AS codigo, c.cedula, c.nombre_completo, c.direccion, u.email AS cobrador_email,
            p.saldo_pendiente, p.monto_desembolsado, p.plazo_semanas, p.fecha_desembolso,
            p.monto_total_pagar,
            (SELECT ROUND(COALESCE(SUM(monto_pagado),0),2) FROM Pagos pg
             WHERE pg.prestamo_id = p.id AND pg.deleted_at IS NULL) AS pagado_hist
     FROM Clientes c
     LEFT JOIN Prestamos p ON p.cliente_id = c.id AND p.deleted_at IS NULL AND p.estado = 'Activo'
     LEFT JOIN Usuarios u ON u.id = c.cobrador_id
     WHERE c.deleted_at IS NULL`
  );
  await conn.end();
  const byCode = new Map(nube.map((r) => [String(r.codigo).toUpperCase(), r]));

  const diferencias = [];
  const noEnNube = [];
  const okRows = [];

  for (const s of saldos) {
    const code = codigoDeNo(pick(s, 'No'));
    if (!code) continue;
    const saldoArch = num(pick(s, 'saldo_pendiente', ' saldo_pendiente '));
    const n = byCode.get(code);
    const saldoNube = n && n.saldo_pendiente != null ? Number(n.saldo_pendiente) : null;
    const diff = saldoArch != null && saldoNube != null ? r2(saldoNube - saldoArch) : null;

    let tipo = 'OK';
    let detalle = '';
    if (!n || n.saldo_pendiente == null) {
      tipo = saldoArch != null && saldoArch <= TOL ? 'NO_EN_NUBE_SALDO_BAJO' : 'NO_EN_NUBE';
      detalle = 'Está en Saldos *new* pero no tiene préstamo activo en nube';
    } else if (diff != null && Math.abs(diff) > TOL) {
      tipo = 'DIFERENCIA_SALDO';
      detalle = `Archivo new C$ ${saldoArch} vs nube C$ ${saldoNube} (diff ${diff})`;
    }

    const row = {
      tipo,
      codigo_cliente: code,
      cedula: txt(pick(s, 'cedula')),
      nombre_completo: txt(pick(s, 'nombre_completo')),
      saldo_archivo_new: saldoArch,
      saldo_nube: saldoNube,
      diferencia_nube_menos_archivo: diff,
      cobrador_nube: n?.cobrador_email || '',
      pagado_hist_nube: n?.pagado_hist ?? '',
      total_contrato_nube: n?.monto_total_pagar != null ? Number(n.monto_total_pagar) : '',
      detalle,
      fuente: path.basename(SALDOS_NEW),
      revisar: tipo === 'OK' ? 'NO' : 'SI',
    };

    if (tipo === 'OK') okRows.push(row);
    else if (tipo.startsWith('NO_EN_NUBE')) noEnNube.push(row);
    else diferencias.push(row);
  }

  const nuevosCmp = [];
  for (const r of nuevos) {
    const code = codigoDeNo(pick(r, 'No'));
    if (!code) continue;
    const n = byCode.get(code);
    const saldoArch = num(pick(r, 'saldo_pendiente', ' saldo_pendiente '));
    const montoArch = num(pick(r, 'monto_desembolsado', ' monto_desembolsado '));
    let tipo = 'OK';
    const issues = [];
    if (!n || n.saldo_pendiente == null) {
      tipo = 'NUEVO_CREDITO_NO_EN_NUBE';
      issues.push('Crédito del archivo Nuevos *new* sin activo en TiDB');
    } else {
      if (saldoArch != null && Math.abs(Number(n.saldo_pendiente) - saldoArch) > TOL) {
        tipo = 'NUEVO_CREDITO_SALDO_DIFF';
        issues.push(`Saldo new C$ ${saldoArch} vs nube C$ ${Number(n.saldo_pendiente)}`);
      }
      if (montoArch != null && Math.abs(Number(n.monto_desembolsado) - montoArch) > TOL) {
        tipo = 'NUEVO_CREDITO_MONTO_DIFF';
        issues.push(`Desembolso new C$ ${montoArch} vs nube C$ ${Number(n.monto_desembolsado)}`);
      }
    }
    nuevosCmp.push({
      tipo,
      codigo_cliente: code,
      nombre: txt(pick(r, 'nombre_completo')),
      cedula: txt(pick(r, 'cedula')),
      saldo_archivo_new: saldoArch,
      monto_archivo_new: montoArch,
      plazo_archivo: num(pick(r, 'plazo_semanas')),
      dias_cobro: txt(pick(r, 'dias_cobro')),
      fecha_desembolso: fechaISO(pick(r, 'fecha_desembolso')),
      direccion: txt(pick(r, 'direccion')),
      en_nube: n && n.saldo_pendiente != null ? 'SI' : 'NO',
      saldo_nube: n?.saldo_pendiente != null ? Number(n.saldo_pendiente) : '',
      monto_nube: n?.monto_desembolsado != null ? Number(n.monto_desembolsado) : '',
      detalle: issues.join(' | ') || 'Cargado / OK tras import',
      fuente: path.basename(NUEVOS_NEW),
      revisar: tipo === 'OK' ? 'NO' : 'SI',
    });
  }

  const inconsistencias = [
    ...diferencias.map((d, i) => ({ n: i + 1, ...d })),
    ...noEnNube.map((d, i) => ({ n: diferencias.length + i + 1, ...d })),
    ...nuevosCmp
      .filter((d) => d.revisar === 'SI')
      .map((d, i) => ({ n: diferencias.length + noEnNube.length + i + 1, ...d })),
  ];

  const resumen = [
    { metric: 'ok_saldos', valor: okRows.length },
    { metric: 'diff_saldo', valor: diferencias.length },
    { metric: 'no_en_nube', valor: noEnNube.length },
    {
      metric: 'nuevos_pendientes_revision',
      valor: nuevosCmp.filter((x) => x.revisar === 'SI').length,
    },
    { metric: 'total_inconsistencias_a_revisar', valor: inconsistencias.length },
    { metric: 'tol_C$', valor: TOL },
    { metric: 'generado', valor: new Date().toISOString() },
    {
      metric: 'nota',
      valor:
        'Prefijo new = comparación contra archivos *new*. Enviar hoja Inconsistencias a revisión.',
    },
  ];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(inconsistencias), 'Inconsistencias');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(diferencias), 'Diff_saldos');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(noEnNube), 'No_en_nube');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(nuevosCmp), 'Nuevos_creditos_new');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(resumen), 'Resumen');
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet([
      {
        campo: 'proposito',
        nota: 'Inconsistencias detectadas con archivos *new* vs nube — para revisión operativa',
      },
      { campo: 'saldos', nota: path.basename(SALDOS_NEW) },
      { campo: 'nuevos', nota: path.basename(NUEVOS_NEW) },
      {
        campo: 'CC-160',
        nota: 'Crédito nuevo Ana Fabiola: se intentó cargar desde Nuevos *new* en esta corrida',
      },
    ]),
    'Instrucciones'
  );

  XLSX.writeFile(wb, OUT_INCONS);
  try {
    XLSX.writeFile(wb, path.join(process.env.USERPROFILE || '', 'Downloads', path.basename(OUT_INCONS)));
  } catch {
    /* ignore */
  }

  return {
    inconsistencias: inconsistencias.length,
    diff: diferencias.length,
    noEnNube: noEnNube.length,
    nuevosCmp,
    out: OUT_INCONS,
  };
}

(async () => {
  const carga = await cargarCc160();
  const reporte = await generarReporteInconsistenciasNew();

  // Verificación final CC-160
  const ver = await query(
    `SELECT c.id, c.nombre_completo, c.direccion, p.saldo_pendiente, p.monto_desembolsado,
            p.plazo_semanas, u.email AS cobrador
     FROM Clientes c
     JOIN Prestamos p ON p.cliente_id = c.id AND p.deleted_at IS NULL AND p.estado = 'Activo'
     LEFT JOIN Usuarios u ON u.id = c.cobrador_id
     WHERE c.id = 'CC-160'`
  );
  const v = ver[0];

  console.log(
    JSON.stringify(
      {
        carga,
        verificacion_cc160: v || null,
        reporte,
      },
      null,
      2
    )
  );
  await pool.end();
})().catch(async (e) => {
  console.error(e);
  try {
    await pool.end();
  } catch {
    /* ignore */
  }
  process.exit(1);
});

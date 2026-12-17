/**
 * Incorpora "otros nuevos.xlsx" a la nube:
 * - Si ya cuadra (Magdiel/Sergio) → no tocar
 * - Si es inconsistencia y viene en archivo (Karla) → USAR datos del archivo
 * - Si no está en nube (Alex renovación, Itzayana nuevo) → incorporar
 *
 * Uso: node src/scripts/incorporar-otros-nuevos.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const XLSX = require('xlsx');
const { v4: uuidv4 } = require('uuid');
const { query, getConnection, pool } = require('../config/db');
const { importarFilas } = require('../utils/cargaMasivaPrestamos');
const { aplicarProrrogaEnNube } = require('../utils/prorrogasNube');
const { bumpCarteraVersion } = require('../utils/carteraVersion');

const ROOT = path.join(__dirname, '../../..');
const OTROS = path.join(ROOT, 'otros nuevos.xlsx');
const NUEVOS_JULIO = path.join(ROOT, 'Nuevos Creditos Julio 2027 (1).xlsx');
const OUT = path.join(ROOT, 'Incorporacion_otros_nuevos.xlsx');

function num(v) {
  if (v === '' || v == null) return null;
  const n = Number(String(v).replace(/[C$\s,%]/gi, '').trim());
  return Number.isFinite(n) ? n : null;
}
function txt(v) {
  return String(v ?? '').trim();
}
function codigoDe(id) {
  const n = parseInt(String(id).replace(/^CC-/i, ''), 10);
  return Number.isFinite(n) && n >= 1 ? `CC-${n}` : '';
}
function fechaISO(v) {
  if (v == null || v === '') return '';
  if (v instanceof Date && !Number.isNaN(v.getTime())) {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Managua' }).format(v);
  }
  if (typeof v === 'number') {
    const d = XLSX.SSF.parse_date_code(v);
    return d ? `${d.y}-${String(d.m).padStart(2, '0')}-${String(d.d).padStart(2, '0')}` : '';
  }
  const s = String(v).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  return '';
}
function mapCobrador(v) {
  const s = txt(v).toLowerCase();
  if (s.includes('2') || s === 'cobrador2') return 'cobrador2';
  return 'cobrador1';
}
function diasNorm(v) {
  return txt(v)
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/MIERCOLES/, 'MIERCOLES');
}
/** tasa producto 0.2 → plazo base 8; 0.3 → 12; 0.15 → 6 */
function plazoBaseDeTasaProducto(tasa) {
  const pct = tasa > 1 ? tasa : tasa * 100;
  return Math.round((pct / 10) * 4);
}

function leerOtros() {
  const objs = XLSX.utils.sheet_to_json(XLSX.readFile(OTROS, { cellDates: true }).Sheets.Hoja1, {
    defval: '',
    raw: true,
  });
  let seccion = 'DESCONOCIDO';
  const filas = [];
  for (const r of objs) {
    const no = txt(r.No);
    if (/^renov/i.test(no)) {
      seccion = 'RENOVACION';
      continue;
    }
    if (/^nuevo/i.test(no)) {
      seccion = 'NUEVO';
      continue;
    }
    const code = codigoDe(r.No);
    if (!code) continue;
    const tasaProd = num(r.tasa_mensual);
    const plazoArchivo = num(r.plazo_semanas);
    const plazoBase = plazoBaseDeTasaProducto(tasaProd);
    filas.push({
      seccion,
      codigo: code,
      cedula: txt(r.cedula),
      nombre: txt(r.nombre_completo),
      telefono: txt(r.telefono),
      direccion: txt(r.direccion),
      actividad: txt(r.actividad_economica),
      monto: num(r[' monto_desembolsado '] ?? r.monto_desembolsado),
      plazo_archivo: plazoArchivo,
      plazo_base: plazoBase,
      prorroga: Math.max(0, (plazoArchivo || 0) - plazoBase),
      tasa_producto: tasaProd > 1 ? tasaProd / 100 : tasaProd,
      dias_cobro: diasNorm(r.dias_cobro),
      fecha_desembolso: fechaISO(r.fecha_desembolso) || '2026-07-27',
      saldo: num(r[' saldo_pendiente '] ?? r.saldo_pendiente),
      cobrador_email: mapCobrador(r.cobrador_email),
    });
  }
  return filas;
}

function aFilaImport(f) {
  const partes = f.nombre.split(/\s+/);
  return {
    codigo_cliente: f.codigo,
    cedula: f.cedula,
    documento_tipo: 'nacional',
    primer_nombre: partes[0] || f.nombre,
    segundo_nombre: partes.length > 3 ? partes[1] : '',
    primer_apellido: partes.length >= 2 ? partes[partes.length - 2] : '',
    segundo_apellido: partes.length >= 3 ? partes[partes.length - 1] : '',
    nombre_completo: f.nombre,
    telefono: f.telefono,
    direccion: f.direccion,
    actividad_economica: f.actividad,
    cobrador_email: f.cobrador_email,
    monto_desembolsado: f.monto,
    plazo_semanas: f.plazo_base,
    tasa_mensual: 10, // 10% mensual × (plazo/4) = tasa producto
    tipo_frecuencia: 'SEMANAL',
    dias_cobro: f.dias_cobro,
    fecha_desembolso: f.fecha_desembolso,
    saldo_pendiente: f.saldo,
    monto_pagado_historico: 0,
    semanas_pagadas: 0,
    fecha_ultimo_abono: '',
  };
}

async function fixKarlaViejo(conn) {
  const PRESTAMO_VIEJO = '9c8f05d8-e1f9-4a05-bf28-b26785048275';
  // Soft-delete pago erróneo 7200 (era el total de la renovación, no un abono)
  await conn.execute(
    `UPDATE Pagos SET deleted_at = NOW(), is_synced = 1
     WHERE prestamo_id = ? AND deleted_at IS NULL AND DATE(fecha_pago) = '2026-07-27'
       AND ABS(monto_pagado - 7200) < 1`,
    [PRESTAMO_VIEJO]
  );
  // Registrar liquidación real del form (2400 → 0)
  const [dup] = await conn.execute(
    `SELECT id FROM Pagos
     WHERE prestamo_id = ? AND deleted_at IS NULL AND DATE(fecha_pago) = '2026-07-27'
       AND ABS(monto_pagado - 2400) < 1 LIMIT 1`,
    [PRESTAMO_VIEJO]
  );
  if (!dup.length) {
    const [cli] = await conn.execute(`SELECT cobrador_id FROM Clientes WHERE id = 'CC-179'`);
    const cobradorId = cli[0]?.cobrador_id || null;
    await conn.execute(
      `INSERT INTO Pagos
         (id, prestamo_id, cobrador_id, monto_pagado, fecha_pago, latitud, longitud,
          is_synced, registrado_por_admin, operador_id)
       VALUES (?, ?, ?, 2400, '2026-07-27', 0, 0, 1, 1, ?)`,
      [uuidv4(), PRESTAMO_VIEJO, cobradorId, cobradorId]
    );
  }
  await conn.execute(
    `UPDATE Prestamos SET saldo_pendiente = 0, estado = 'Pagado', updated_at = NOW(), is_synced = 1
     WHERE id = ?`,
    [PRESTAMO_VIEJO]
  );
}

function appendNuevosJulio(filasNuevas) {
  if (!filasNuevas.length) return;
  try {
    const wb = XLSX.readFile(NUEVOS_JULIO, { cellDates: true });
    const sn = wb.SheetNames[0];
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[sn], { defval: '', raw: false });
    const existing = new Set(
      rows.map((r) => codigoDe(r.No || r.codigo_cliente)).filter(Boolean)
    );
    for (const f of filasNuevas) {
      if (existing.has(f.codigo)) continue;
      rows.push({
        No: f.codigo.replace(/^CC-/i, ''),
        cedula: f.cedula,
        primer_nombre: '',
        primer_apellido: '',
        segundo_nombre: '',
        segundo_apellido: '',
        nombre_completo: f.nombre,
        telefono: f.telefono,
        direccion: f.direccion,
        actividad_economica: f.actividad,
        cobrador_email: f.cobrador_email === 'cobrador2' ? 'Cobrador 2' : 'Cobrador 1',
        ' monto_desembolsado ': f.monto,
        plazo_semanas: f.plazo_archivo,
        tasa_mensual: f.tasa_producto,
        dias_cobro: f.dias_cobro,
        fecha_desembolso: f.fecha_desembolso,
        ' saldo_pendiente ': f.saldo,
        ' monto_pagado_historico ': 0,
        fecha_ultimo_abono: '',
        semanas_pagadas: 0,
      });
      existing.add(f.codigo);
    }
    const out = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(out, XLSX.utils.json_to_sheet(rows), sn);
    XLSX.writeFile(out, NUEVOS_JULIO);
  } catch (e) {
    console.warn('append Nuevos Julio:', e.message);
  }
}

(async () => {
  const todos = leerOtros();
  const reporte = [];

  for (const f of todos) {
    const activos = await query(
      `SELECT id, saldo_pendiente, monto_desembolsado, plazo_semanas,
              DATE_FORMAT(fecha_desembolso,'%Y-%m-%d') AS desembolso, estado
       FROM Prestamos WHERE cliente_id = ? AND deleted_at IS NULL AND estado = 'Activo'`,
      [f.codigo]
    );
    const activo = activos[0];
    if (activo && Math.abs(Number(activo.saldo_pendiente) - f.saldo) <= 2) {
      reporte.push({
        codigo: f.codigo,
        nombre: f.nombre,
        seccion: f.seccion,
        accion: 'YA_OK_EN_NUBE',
        saldo: f.saldo,
      });
      continue;
    }

    // Karla: liquidar viejo bien, luego cargar renovación
    if (f.codigo === 'CC-179') {
      const conn = await getConnection();
      try {
        await conn.beginTransaction();
        await fixKarlaViejo(conn);
        await conn.commit();
      } catch (e) {
        await conn.rollback();
        throw e;
      } finally {
        conn.release();
      }
    }

    const fila = aFilaImport(f);
    const res = await importarFilas([fila], query, getConnection, { optimizar_rutas: false });
    if (res.fallidos > 0 && res.importados === 0) {
      reporte.push({
        codigo: f.codigo,
        nombre: f.nombre,
        seccion: f.seccion,
        accion: 'ERROR_IMPORT',
        error: JSON.stringify(res.detalle_fallos),
      });
      continue;
    }

    if (f.prorroga > 0) {
      const [p] = await query(
        `SELECT id FROM Prestamos WHERE cliente_id = ? AND deleted_at IS NULL AND estado = 'Activo' LIMIT 1`,
        [f.codigo]
      );
      if (p?.id) {
        const conn = await getConnection();
        try {
          await aplicarProrrogaEnNube(conn, {
            prestamo_id: p.id,
            semanas_extra: f.prorroga,
            comentario: `${f.seccion} desde otros nuevos.xlsx: base ${f.plazo_base} + ${f.prorroga} prórroga`,
          });
        } finally {
          conn.release();
        }
      }
    }

    const [check] = await query(
      `SELECT saldo_pendiente, monto_desembolsado, plazo_semanas, monto_total_pagar, estado,
              DATE_FORMAT(fecha_desembolso,'%Y-%m-%d') AS desembolso
       FROM Prestamos WHERE cliente_id = ? AND deleted_at IS NULL AND estado = 'Activo' LIMIT 1`,
      [f.codigo]
    );
    reporte.push({
      codigo: f.codigo,
      nombre: f.nombre,
      seccion: f.seccion,
      accion: 'INCORPORADO',
      saldo_archivo: f.saldo,
      saldo_nube: check ? Number(check.saldo_pendiente) : null,
      plazo_nube: check?.plazo_semanas,
      total_nube: check ? Number(check.monto_total_pagar) : null,
      desembolso: check?.desembolso,
      prorroga: f.prorroga,
    });
  }

  // Incorporar al Excel Nuevos Julio los que no estaban
  appendNuevosJulio(todos.filter((f) => ['CC-179', 'CC-132', 'CC-262'].includes(f.codigo)));

  const version = await bumpCarteraVersion();
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(reporte), 'Resultado');
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(
      todos.map((f) => ({
        seccion: f.seccion,
        codigo: f.codigo,
        nombre: f.nombre,
        monto: f.monto,
        saldo: f.saldo,
        plazo_archivo: f.plazo_archivo,
        plazo_base: f.plazo_base,
        prorroga: f.prorroga,
        tasa: f.tasa_producto,
        fecha: f.fecha_desembolso,
      }))
    ),
    'Fuente_otros_nuevos'
  );
  XLSX.writeFile(wb, OUT);
  try {
    XLSX.writeFile(wb, path.join(process.env.USERPROFILE || '', 'Downloads', path.basename(OUT)));
  } catch (_) {}

  console.log(JSON.stringify({ reporte, version, out: OUT }, null, 2));
  await pool.end();
})().catch(async (e) => {
  console.error(e);
  try {
    await pool.end();
  } catch (_) {}
  process.exit(1);
});

/**
 * Revisa "otros nuevos.xlsx" vs las 8 inconsistencias:
 * ¿aparecen como nuevo o renovación?
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const XLSX = require('xlsx');
const { pool, query } = require('../config/db');

const ROOT = path.join(__dirname, '../../..');
const OTROS = path.join(ROOT, 'otros nuevos.xlsx');
const CODES = ['CC-235', 'CC-179', 'CC-16', 'CC-8', 'CC-11', 'CC-58', 'CC-68', 'CC-133'];
const NUEVOS = path.join(ROOT, 'Nuevos Creditos Julio 2027 (1).xlsx');
const CARGA27 = path.join(ROOT, 'CrediCrece_carga_masiva_corte_27072026.xlsx');

function num(v) {
  if (v === '' || v == null) return null;
  const n = Number(String(v).replace(/[C$\s,%]/gi, '').trim());
  return Number.isFinite(n) ? n : null;
}
function txt(v) {
  return String(v ?? '').trim();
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
  const m = s.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})$/);
  if (m) {
    let y = Number(m[3]);
    if (y < 100) y += 2000;
    return `${y}-${String(m[2]).padStart(2, '0')}-${String(m[1]).padStart(2, '0')}`;
  }
  return '';
}
function saldoFrom(row) {
  if (!row) return null;
  return num(
    pick(row, 'saldo_pendiente', ' saldo_pendiente ', 'Saldo', 'saldo', 'SALDO', 'Saldo Pendiente')
  );
}

(async () => {
  const wb = XLSX.readFile(OTROS, { cellDates: true });
  console.log('otros_sheets', wb.SheetNames);

  const sheetsInfo = {};
  const allOtros = [];
  for (const sn of wb.SheetNames) {
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[sn], { defval: '', raw: true });
    sheetsInfo[sn] = {
      count: rows.length,
      cols: rows[0] ? Object.keys(rows[0]) : [],
      sample: rows[0] || null,
    };
    for (const r of rows) {
      let code = codigoDe(pick(r, 'codigo_cliente', 'codigo', 'Codigo', 'No', 'ID', 'id'));
      if (!code) {
        for (const k of Object.keys(r).slice(0, 10)) {
          const c = codigoDe(r[k]);
          if (c) {
            code = c;
            break;
          }
        }
      }
      const tipoHint = /renov/i.test(sn)
        ? 'RENOVACION'
        : /nuevo/i.test(sn)
          ? 'NUEVO'
          : txt(pick(r, 'tipo', 'Tipo', 'tipo_credito', 'clasificacion')) || sn;
      allOtros.push({
        sheet: sn,
        codigo: code,
        nombre: txt(pick(r, 'nombre_completo', 'nombre', 'Nombre')),
        saldo: saldoFrom(r),
        monto: num(pick(r, 'monto_desembolsado', ' monto_desembolsado ', 'monto')),
        fecha_desembolso: fechaISO(pick(r, 'fecha_desembolso', 'fecha')),
        plazo: num(pick(r, 'plazo_semanas', 'plazo')),
        tasa: num(pick(r, 'tasa_mensual', 'tasa')),
        tipo: tipoHint,
        raw: r,
      });
    }
  }

  // Also check carga 27 nuevos/renovaciones sheets
  const wb27 = XLSX.readFile(CARGA27, { cellDates: true });
  const corteExtra = {};
  for (const sn of wb27.SheetNames) {
    if (!/nuevo|renov/i.test(sn)) continue;
    const rows = XLSX.utils.sheet_to_json(wb27.Sheets[sn], { defval: '', raw: true });
    corteExtra[sn] = rows.map((r) => ({
      codigo: codigoDe(pick(r, 'codigo_cliente', 'No', 'codigo')),
      nombre: txt(pick(r, 'nombre_completo')),
      saldo: saldoFrom(r),
      fecha: fechaISO(pick(r, 'fecha_desembolso')),
    }));
  }

  const byOtros = new Map();
  for (const o of allOtros) {
    if (!o.codigo) continue;
    if (!byOtros.has(o.codigo)) byOtros.set(o.codigo, []);
    byOtros.get(o.codigo).push(o);
  }

  const nube = await query(
    `SELECT c.id AS codigo, c.nombre_completo, p.saldo_pendiente, p.estado,
            DATE_FORMAT(p.fecha_desembolso,'%Y-%m-%d') AS desembolso,
            p.monto_desembolsado, p.plazo_semanas
     FROM Clientes c
     JOIN Prestamos p ON p.cliente_id=c.id AND p.deleted_at IS NULL
     WHERE c.id IN (${CODES.map(() => '?').join(',')})
     ORDER BY FIELD(p.estado,'Activo','Pagado'), p.fecha_desembolso DESC`,
    CODES
  );
  const byNube = new Map();
  for (const r of nube) if (!byNube.has(r.codigo)) byNube.set(r.codigo, r);

  // form 27 saldos
  const cob = XLSX.utils.sheet_to_json(
    XLSX.readFile(path.join(ROOT, 'Cobros formulario.xlsx'), { cellDates: true }).Sheets[
      'Respuestas de formulario 1'
    ],
    { defval: '', raw: true }
  );
  const form27 = new Map();
  for (const r of cob) {
    const code = codigoDe(r['ID del Cliente']);
    if (!CODES.includes(code)) continue;
    const f = fechaISO(r.Timestamp);
    if (f !== '2026-07-27') continue;
    form27.set(code, {
      pago: num(r['Pago: '] ?? r['Pago:']),
      saldo: num(r['Saldo: '] ?? r['Saldo:']),
    });
  }

  const resultado = CODES.map((code) => {
    const hits = byOtros.get(code) || [];
    const n = byNube.get(code);
    const f = form27.get(code);
    return {
      codigo: code,
      nombre: n?.nombre_completo,
      saldo_nube: n ? Number(n.saldo_pendiente) : null,
      form_27: f || null,
      en_otros_nuevos: hits.length > 0,
      hits: hits.map((h) => ({
        sheet: h.sheet,
        tipo: h.tipo,
        saldo: h.saldo,
        monto: h.monto,
        fecha_desembolso: h.fecha_desembolso,
        plazo: h.plazo,
        tasa: h.tasa,
      })),
      accion_sugerida: hits.length
        ? 'USAR_DATOS_DE_OTROS_NUEVOS'
        : 'NO_ESTA_EN_OTROS_NUEVOS',
    };
  });

  const enArchivo = resultado.filter((r) => r.en_otros_nuevos);
  const noEnArchivo = resultado.filter((r) => !r.en_otros_nuevos);

  // dump all codes in otros for reference
  const catalogo = allOtros
    .filter((o) => o.codigo)
    .map((o) => ({
      codigo: o.codigo,
      sheet: o.sheet,
      tipo: o.tipo,
      nombre: o.nombre,
      saldo: o.saldo,
      monto: o.monto,
      fecha_desembolso: o.fecha_desembolso,
    }));

  const outPath = path.join(ROOT, 'Revision_otros_nuevos_vs_8.xlsx');
  const outWb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    outWb,
    XLSX.utils.json_to_sheet(
      resultado.map((r) => ({
        codigo: r.codigo,
        nombre: r.nombre,
        saldo_nube: r.saldo_nube,
        form_pago_27: r.form_27?.pago,
        form_saldo_27: r.form_27?.saldo,
        en_otros_nuevos: r.en_otros_nuevos,
        hits: r.hits.map((h) => `${h.sheet}/${h.tipo} saldo=${h.saldo} monto=${h.monto} fecha=${h.fecha_desembolso}`).join(' | '),
        accion: r.accion_sugerida,
      }))
    ),
    'Los_8'
  );
  XLSX.utils.book_append_sheet(outWb, XLSX.utils.json_to_sheet(catalogo), 'Todo_otros_nuevos');
  XLSX.utils.book_append_sheet(
    outWb,
    XLSX.utils.json_to_sheet(
      Object.entries(sheetsInfo).map(([sn, info]) => ({
        sheet: sn,
        count: info.count,
        cols: info.cols.join(' | '),
      }))
    ),
    'Meta'
  );
  XLSX.writeFile(outWb, outPath);

  console.log(
    JSON.stringify(
      {
        sheetsInfo,
        corteExtra_resumen: Object.fromEntries(
          Object.entries(corteExtra).map(([k, v]) => [k, { count: v.length, codes8: v.filter((x) => CODES.includes(x.codigo)) }])
        ),
        en_otros_nuevos: enArchivo,
        no_en_otros_nuevos: noEnArchivo.map((r) => ({
          codigo: r.codigo,
          nombre: r.nombre,
          saldo_nube: r.saldo_nube,
          form_27: r.form_27,
        })),
        total_otros: catalogo.length,
        outPath,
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
  } catch (_) {}
  process.exit(1);
});

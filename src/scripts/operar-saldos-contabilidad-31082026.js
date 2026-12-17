/**
 * Compara y aplica saldos nube vs "Saldos al 31-8-26 contabilidad.xlsx"
 *
 *   node src/scripts/operar-saldos-contabilidad-31082026.js           # solo comparar
 *   node src/scripts/operar-saldos-contabilidad-31082026.js --apply   # aplicar en nube
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const XLSX = require('xlsx');
const { v4: uuidv4 } = require('uuid');
const { getConnection, pool, query } = require('../config/db');
const { bumpCarteraVersion } = require('../utils/carteraVersion');

const FILE = path.join(__dirname, '../../../Saldos al 31-8-26 contabilidad.xlsx');
const OUT_CMP = path.join(__dirname, '../../../Comparacion_Saldos_31082026_contabilidad_vs_nube.xlsx');
const OUT_APL = path.join(__dirname, '../../../Aplicacion_Saldos_31082026_contabilidad.xlsx');
const APPLY = process.argv.includes('--apply');
const TOL = 1.01;

const money = (n) => Number(Number(n || 0).toFixed(2));
const normCed = (s) =>
  String(s || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
const normNom = (s) =>
  String(s || '')
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim();

function parseArchivo() {
  const wb = XLSX.readFile(FILE, { raw: true });
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: null });
  const out = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (!Array.isArray(r) || r.length < 4) continue;
    const no = Number(r[0]);
    const cedula = String(r[1] || '').trim();
    const nombre = String(r[2] || '').trim();
    const saldo = money(r[3]);
    if (!Number.isFinite(no) || no < 1 || !nombre) continue;
    if (!cedula && saldo === 0) continue;
    out.push({
      fila: i + 1,
      no,
      cedula,
      ced_key: normCed(cedula),
      nombre,
      nom_key: normNom(nombre),
      saldo,
    });
  }
  return out;
}

function esSegundo(nombre) {
  return /\/\s*2\b|\bPTMO\s*2\b|\bPRESTAMO\s*2\b|\bPR[EÉ]STAMO\s*2\b|\bHNA\b|\bHERMANA\b/i.test(
    String(nombre || '')
  );
}
function esSegundoNube(c) {
  return /\/\s*2\b|\bHNA\b|\bHERMANA\b/i.test(String(c.nombre_completo || '')) || /\/2$/i.test(String(c.cedula || ''));
}

function pick(list, wantSecond, saldoHint) {
  if (!list?.length) return null;
  let cand = [...list];
  if (wantSecond) {
    const s = cand.filter(esSegundoNube);
    if (s.length) cand = s;
  } else {
    const p = cand.filter((c) => !esSegundoNube(c));
    if (p.length) cand = p;
  }
  if (saldoHint != null && cand.length > 1) {
    cand.sort((a, b) => Math.abs(Number(a.saldo) - saldoHint) - Math.abs(Number(b.saldo) - saldoHint));
  }
  return cand[0] || null;
}

function nomBase(nk) {
  return nk
    .replace(/\s*\/\s*2\s*$/g, '')
    .replace(/\s+PTMO\s*2.*$/g, '')
    .replace(/\s+PRESTAMO\s*2.*$/g, '')
    .replace(/\s+PR[EÉ]STAMO\s*2.*$/g, '')
    .replace(/\s+HNA\b.*$/g, '')
    .replace(/\s+HERMANA\b.*$/g, '')
    .trim();
}

async function cargarNube() {
  return query(`
    SELECT c.id AS codigo, c.nombre_completo, c.cedula, c.cobrador_id,
           u.nombre_completo AS cobrador,
           p.id AS prestamo_id, p.estado,
           ROUND(p.saldo_pendiente, 2) AS saldo,
           ROUND(p.monto_total_pagar, 2) AS total,
           p.fecha_desembolso
    FROM Prestamos p
    JOIN Clientes c ON c.id = p.cliente_id AND c.deleted_at IS NULL
    LEFT JOIN Usuarios u ON u.id = c.cobrador_id
    WHERE p.deleted_at IS NULL AND p.estado = 'Activo'
  `);
}

function ccFromNo(no) {
  return `CC-${Number(no)}`;
}

function indexCloud(cloud) {
  const byCodigo = new Map();
  const byCed = new Map();
  const byNom = new Map();
  const byBase = new Map();
  for (const c of cloud) {
    if (c.codigo) byCodigo.set(String(c.codigo), c);
    const ck = normCed(c.cedula).replace(/\/2$/, '');
    if (ck) {
      if (!byCed.has(ck)) byCed.set(ck, []);
      byCed.get(ck).push(c);
    }
    const nk = normNom(c.nombre_completo);
    if (nk) {
      if (!byNom.has(nk)) byNom.set(nk, []);
      byNom.get(nk).push(c);
    }
    const base = nomBase(nk);
    if (base) {
      if (!byBase.has(base)) byBase.set(base, []);
      byBase.get(base).push(c);
    }
  }
  return { byCodigo, byCed, byNom, byBase };
}

function matchArchivo(a, idx) {
  const codigo = ccFromNo(a.no);
  if (idx.byCodigo.has(codigo)) {
    return { ...idx.byCodigo.get(codigo), match_via: 'no_cc' };
  }
  return null;
}

function fechaPagoISO(v) {
  if (v instanceof Date && !Number.isNaN(v.getTime())) return v.toISOString().slice(0, 10);
  const s = String(v || '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : '2026-08-31';
}

(async () => {
  const archivo = parseArchivo();
  const cloud = await cargarNube();
  const idx = indexCloud(cloud);
  const matchedPrestamo = new Set();

  const detalle = [];
  const aAplicar = [];

  for (const a of archivo) {
    const m = matchArchivo(a, idx);
    if (!m) {
      detalle.push({
        no: a.no,
        fila: a.fila,
        cedula: a.cedula,
        nombre_arch: a.nombre,
        saldo_arch: a.saldo,
        codigo: null,
        match: 'NO_EN_NUBE',
        ok: false,
      });
      continue;
    }
    matchedPrestamo.add(m.prestamo_id);
    const salN = money(m.saldo);
    const ok = Math.abs(a.saldo - salN) <= TOL;
    detalle.push({
      no: a.no,
      fila: a.fila,
      codigo: m.codigo,
      cedula: a.cedula,
      nombre_arch: a.nombre,
      nombre_nube: m.nombre_completo,
      cobrador: m.cobrador,
      match: m.match_via,
      saldo_arch: a.saldo,
      saldo_nube: salN,
      diff: money(a.saldo - salN),
      ok,
    });
    if (!ok) {
      aAplicar.push({
        ...a,
        codigo: m.codigo,
        prestamo_id: m.prestamo_id,
        cobrador_id: m.cobrador_id,
        saldo_nube: salN,
        total: money(m.total),
        fecha_desembolso: m.fecha_desembolso,
        nombre_nube: m.nombre_completo,
      });
    }
  }

  const numerosArch = new Set(archivo.map((a) => a.no));
  const soloNube = cloud
    .filter((c) => {
      const n = Number(String(c.codigo || '').replace(/^CC-/i, ''));
      return !numerosArch.has(n) && !matchedPrestamo.has(c.prestamo_id);
    })
    .map((c) => ({
      codigo: c.codigo,
      nombre: c.nombre_completo,
      cedula: c.cedula,
      cobrador: c.cobrador,
      saldo_nube: money(c.saldo),
    }));

  const resumen = {
    filas_archivo: archivo.length,
    activos_nube: cloud.length,
    matched: detalle.filter((d) => d.codigo).length,
    ok: detalle.filter((d) => d.ok).length,
    descuadre: aAplicar.length,
    no_en_nube: detalle.filter((d) => d.match === 'NO_EN_NUBE').length,
    solo_nube: soloNube.length,
    suma_arch: money(archivo.reduce((s, x) => s + x.saldo, 0)),
    suma_nube_activos: money(cloud.reduce((s, x) => s + Number(x.saldo), 0)),
  };

  const aplicados = [];

  if (APPLY && aAplicar.length) {
    const conn = await getConnection();
    try {
      for (const t of aAplicar) {
        try {
          await conn.beginTransaction();
          const nuevoSaldo = Math.max(0, t.saldo);
          const pagadoHist = money(Math.max(0, t.total - nuevoSaldo));
          const nuevoEstado = nuevoSaldo <= TOL ? 'Pagado' : 'Activo';

          await conn.execute(
            `UPDATE Prestamos SET saldo_pendiente = ?, estado = ?, is_synced = 1, updated_at = NOW() WHERE id = ?`,
            [nuevoSaldo, nuevoEstado, t.prestamo_id]
          );

          await conn.execute(
            `UPDATE Pagos SET deleted_at = NOW(), is_synced = 1, updated_at = NOW()
             WHERE prestamo_id = ? AND deleted_at IS NULL AND registrado_por_admin = 1`,
            [t.prestamo_id]
          );

          if (pagadoHist > TOL) {
            await conn.execute(
              `INSERT INTO Pagos (
                 id, prestamo_id, cobrador_id, monto_pagado, fecha_pago,
                 latitud, longitud, is_synced, registrado_por_admin, operador_id
               ) VALUES (?, ?, ?, ?, ?, 0, 0, 1, 1, ?)`,
              [
                uuidv4(),
                t.prestamo_id,
                t.cobrador_id,
                pagadoHist,
                `${fechaPagoISO(t.fecha_desembolso)} 12:00:00`,
                t.cobrador_id,
              ]
            );
          }

          await conn.commit();
          aplicados.push({
            codigo: t.codigo,
            nombre: t.nombre_nube,
            saldo_antes: t.saldo_nube,
            saldo_arch: t.saldo,
            saldo_despues: nuevoSaldo,
            pagado_hist: pagadoHist,
            estado: nuevoEstado,
            ok: true,
          });
        } catch (e) {
          try {
            await conn.rollback();
          } catch (_) {}
          aplicados.push({ codigo: t.codigo, error: e.message, ok: false });
        }
      }
    } finally {
      conn.release();
    }
    await bumpCarteraVersion(null, [...new Set(aAplicar.map((x) => x.cobrador_id).filter(Boolean))]);
  }

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet([resumen]), 'Resumen');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(detalle), 'Comparacion');
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(aAplicar.length ? aAplicar : [{ info: 'sin descuadres' }]),
    'A_corregir'
  );
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(soloNube.length ? soloNube : [{ info: 'ninguno' }]),
    'Solo_nube'
  );
  if (aplicados.length) {
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(aplicados), 'Aplicados');
  }
  XLSX.writeFile(wb, APPLY ? OUT_APL : OUT_CMP);

  console.log(
    JSON.stringify(
      {
        apply: APPLY,
        resumen,
        descuadres: aAplicar.map((x) => ({
          codigo: x.codigo,
          nombre: x.nombre_arch,
          arch: x.saldo,
          nube: x.saldo_nube,
        })),
        no_en_nube: detalle.filter((d) => d.match === 'NO_EN_NUBE').slice(0, 10),
        solo_nube: soloNube.slice(0, 10),
        aplicados,
        excel: APPLY ? OUT_APL : OUT_CMP,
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

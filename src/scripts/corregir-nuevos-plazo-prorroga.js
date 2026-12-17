/**
 * DEPRECATED (modelo flexible saldo + pagos):
 * Regeneraba Cuotas_Calendario al corregir plazos/prórrogas.
 * Conservar como histórico; no usar en el flujo operativo actual.
 *
 * Ajusta nuevos créditos:
 * - plazo_base = (tasa% / 10) * 4  → 10%→4, 15%→6, 20%→8, 25%→10, 30%→12
 * - semanas de más → Historial_Prorrogas
 * - tasa_interes_aplicada = tasa% (interés total del producto, no × meses)
 * - monto_total = desembolso * (1 + tasa%)
 * - saldo: saldo del archivo nuevos − cobros del form POSTERIORES al desembolso
 * - actualiza Excel "Nuevos Creditos Julio 2027 (1).xlsx"
 *
 * Uso: node src/scripts/corregir-nuevos-plazo-prorroga.js
 * Dry-run: DRY_RUN=1 node src/scripts/corregir-nuevos-plazo-prorroga.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const fs = require('fs');
const XLSX = require('xlsx');
const mysql = require('mysql2/promise');
const { v4: uuidv4 } = require('uuid');
const { generarAgendaDeCobro } = require('../utils/finanzasNube');
const { aplicarProrrogaEnNube, parseDiasCobro } = require('../utils/prorrogasNube');

const ROOT = path.join(__dirname, '../../..');
const NUEVOS = path.join(ROOT, 'Nuevos Creditos Julio 2027 (1).xlsx');
const COBROS = path.join(ROOT, 'Cobros formulario.xlsx');
const OUT_XLSX = path.join(ROOT, 'Nuevos Creditos Julio 2027 (1).xlsx');
const OUT_DL = path.join(
  process.env.USERPROFILE || '',
  'Downloads',
  'Nuevos Creditos Julio 2027 (1).xlsx'
);
const OUT_REPORTE = path.join(ROOT, 'Correccion_nuevos_plazo_prorroga.xlsx');
const DRY = String(process.env.DRY_RUN || '') === '1';

function num(v) {
  if (v === '' || v == null) return null;
  const n = Number(String(v).replace(/[C$\s,%]/gi, '').trim());
  return Number.isFinite(n) ? n : null;
}
function r2(v) {
  return Number(Number(v || 0).toFixed(2));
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
function serialToISO(n) {
  if (typeof n !== 'number') return null;
  const d = XLSX.SSF.parse_date_code(n);
  if (!d) return null;
  return `${d.y}-${String(d.m).padStart(2, '0')}-${String(d.d).padStart(2, '0')}`;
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
  if (typeof v === 'number') return serialToISO(v) || '';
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
function tasaPct(v) {
  const n = num(v);
  return n == null ? null : n;
}
/** Semanas de producto según % reflejado (10%≈1 mes=4 sem). */
function plazoBasePorTasa(tasaPercent) {
  return Math.round((Number(tasaPercent) / 10) * 4);
}

(async () => {
  if (!fs.existsSync(NUEVOS)) throw new Error('Falta ' + NUEVOS);

  const nwb = XLSX.readFile(NUEVOS, { cellDates: true });
  const sheetName = nwb.SheetNames[0];
  const rawRows = XLSX.utils.sheet_to_json(nwb.Sheets[sheetName], { defval: '', raw: false });

  const cobRaw = fs.existsSync(COBROS)
    ? XLSX.utils.sheet_to_json(
        XLSX.readFile(COBROS, { cellDates: true }).Sheets['Respuestas de formulario 1'],
        { defval: '', raw: true }
      )
    : [];
  /** @type {Map<string, {fecha:string,pago:number}[]>} */
  const cobrosByCode = new Map();
  for (const r of cobRaw) {
    const fecha = fechaISO(r.Timestamp);
    if (!fecha) continue;
    const code = codigoDe(r['ID del Cliente']);
    if (!code) continue;
    const pago = num(r['Pago: '] ?? r['Pago:']) || 0;
    if (pago <= 0) continue;
    if (!cobrosByCode.has(code)) cobrosByCode.set(code, []);
    cobrosByCode.get(code).push({ fecha, pago: r2(pago) });
  }

  const ajustes = [];
  const excelOut = [];

  for (const r of rawRows) {
    const code = codigoDe(pick(r, 'No', 'codigo_cliente'));
    if (!code) {
      excelOut.push(r);
      continue;
    }
    const tasa = tasaPct(pick(r, 'tasa_mensual'));
    const plazoArch = Math.floor(num(pick(r, 'plazo_semanas')) || 0);
    const desemb = num(pick(r, 'monto_desembolsado'));
    const saldoArch = num(pick(r, 'saldo_pendiente'));
    const fechaDes = fechaISO(pick(r, 'fecha_desembolso'));
    if (tasa == null || !desemb) {
      excelOut.push(r);
      continue;
    }

    const plazoBase = plazoBasePorTasa(tasa);
    const semanasProrroga = Math.max(0, plazoArch - plazoBase);
    const montoTotal = r2(desemb * (1 + tasa / 100));
    const cuotaBase = plazoBase > 0 ? r2(montoTotal / plazoBase) : 0;

    let saldo = saldoArch != null ? saldoArch : montoTotal;
    let cobrosPost = 0;
    for (const c of cobrosByCode.get(code) || []) {
      if (fechaDes && c.fecha <= fechaDes) continue;
      if (!fechaDes) continue;
      saldo = r2(Math.max(0, saldo - c.pago));
      cobrosPost = r2(cobrosPost + c.pago);
    }

    const rowOut = { ...r };
    // escribir plazo ajustado + columna prórroga
    const plazoKey =
      Object.keys(r).find((k) => String(k).trim().toLowerCase() === 'plazo_semanas') ||
      'plazo_semanas';
    rowOut[plazoKey] = String(plazoBase);
    rowOut.semanas_prorroga = semanasProrroga;
    rowOut.monto_total_correcto = montoTotal;
    rowOut.saldo_corregido_analisis = saldo;
    excelOut.push(rowOut);

    ajustes.push({
      codigo: code,
      nombre: txt(pick(r, 'nombre_completo')),
      tasa_pct: tasa,
      plazo_archivo: plazoArch,
      plazo_base: plazoBase,
      semanas_prorroga: semanasProrroga,
      monto_desembolsado: desemb,
      monto_total_correcto: montoTotal,
      saldo_archivo: saldoArch,
      cobros_post_desembolso: cobrosPost,
      saldo_corregido: saldo,
      cuota_semanal_base: cuotaBase,
      fecha_desembolso: fechaDes,
      tasa_interes_aplicada: r2(tasa / 100),
    });
  }

  // Guardar Excel ajustado
  const ws = XLSX.utils.json_to_sheet(excelOut);
  const wbOut = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wbOut, ws, sheetName);
  if (!DRY) {
    XLSX.writeFile(wbOut, OUT_XLSX);
    try {
      XLSX.writeFile(wbOut, OUT_DL);
    } catch (e) {
      console.warn('Downloads:', e.message);
    }
  }

  const conn = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: 4000,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    ssl: { rejectUnauthorized: true },
    multipleStatements: false,
  });

  const resultados = [];

  for (const a of ajustes) {
    const [prestamos] = await conn.query(
      `SELECT p.*, c.nombre_completo, c.cobrador_id
       FROM Prestamos p
       JOIN Clientes c ON c.id = p.cliente_id
       WHERE p.cliente_id = ? AND p.deleted_at IS NULL AND p.estado = 'Activo'
       LIMIT 1`,
      [a.codigo]
    );
    if (!prestamos.length) {
      resultados.push({ ...a, estado: 'NO_EN_NUBE' });
      continue;
    }
    const p = prestamos[0];
    const res = {
      ...a,
      prestamo_id: p.id,
      plazo_antes: Number(p.plazo_semanas),
      total_antes: Number(p.monto_total_pagar),
      saldo_antes: Number(p.saldo_pendiente),
      tasa_antes: Number(p.tasa_interes_aplicada),
      estado: DRY ? 'DRY_RUN' : 'OK',
    };

    if (DRY) {
      resultados.push(res);
      continue;
    }

    try {
      await conn.beginTransaction();

      // Soft-delete prórrogas previas de este lote (idempotencia)
      await conn.execute(
        `UPDATE Historial_Prorrogas SET deleted_at = NOW(), is_synced = 1
         WHERE prestamo_id = ? AND deleted_at IS NULL
           AND comentario LIKE 'Ajuste tasa/plazo nuevos julio%'`,
        [p.id]
      );

      // Soft-delete pagos históricos consolidados de carga (registrado_por_admin)
      await conn.execute(
        `UPDATE Pagos SET deleted_at = NOW(), is_synced = 1, updated_at = NOW()
         WHERE prestamo_id = ? AND deleted_at IS NULL AND registrado_por_admin = 1`,
        [p.id]
      );

      // Soft-delete cuotas actuales para regenerar
      await conn.execute(
        `UPDATE Cuotas_Calendario SET deleted_at = NOW(), is_synced = 1
         WHERE prestamo_id = ? AND deleted_at IS NULL`,
        [p.id]
      );

      await conn.execute(
        `UPDATE Prestamos SET
           plazo_semanas = ?,
           tasa_interes_aplicada = ?,
           monto_total_pagar = ?,
           cuota_semanal_base = ?,
           saldo_pendiente = ?,
           updated_at = NOW(),
           is_synced = 1
         WHERE id = ?`,
        [
          a.plazo_base,
          a.tasa_interes_aplicada,
          a.monto_total_correcto,
          a.cuota_semanal_base,
          a.saldo_corregido,
          p.id,
        ]
      );

      // Regenerar agenda base
      const dias = parseDiasCobro(p.dias_de_cobro);
      const fechaDes =
        a.fecha_desembolso ||
        (p.fecha_desembolso ? String(p.fecha_desembolso).slice(0, 10) : null);
      if (!fechaDes) throw new Error('Sin fecha_desembolso');
      const frecuencia = dias.length || 1;
      const cuotaDia = r2(a.cuota_semanal_base / frecuencia);
      const agenda = generarAgendaDeCobro(fechaDes, a.plazo_base, dias, cuotaDia);
      for (const c of agenda) {
        await conn.execute(
          `INSERT INTO Cuotas_Calendario
             (id, prestamo_id, fecha_programada, monto_programado, monto_pagado, estado, is_synced)
           VALUES (?, ?, ?, ?, 0, 'Programada', 1)`,
          [uuidv4(), p.id, c.fecha_programada, c.monto_programado]
        );
      }

      // Abono histórico consolidado si ya había avance
      const pagadoHist = r2(Math.max(0, a.monto_total_correcto - a.saldo_corregido));
      if (pagadoHist > 0.01) {
        await conn.execute(
          `INSERT INTO Pagos
             (id, prestamo_id, cobrador_id, monto_pagado, fecha_pago, latitud, longitud,
              is_synced, registrado_por_admin, operador_id)
           VALUES (?, ?, ?, ?, ?, 0, 0, 1, 1, ?)`,
          [
            uuidv4(),
            p.id,
            p.cobrador_id || null,
            pagadoHist,
            fechaDes,
            p.cobrador_id || null,
          ]
        );
      }

      await conn.commit();

      // Prórroga (usa su propia lógica; fuera de la tx anterior)
      if (a.semanas_prorroga > 0) {
        await aplicarProrrogaEnNube(conn, {
          prestamo_id: p.id,
          semanas_extra: a.semanas_prorroga,
          comentario: `Ajuste tasa/plazo nuevos julio: base ${a.plazo_base} sem (${a.tasa_pct}%), +${a.semanas_prorroga} prórroga`,
          operador_id: null,
        });
      }

      const [after] = await conn.query(
        `SELECT plazo_semanas, monto_total_pagar, saldo_pendiente, tasa_interes_aplicada, cuota_semanal_base
         FROM Prestamos WHERE id = ?`,
        [p.id]
      );
      res.plazo_despues = Number(after[0].plazo_semanas);
      res.total_despues = Number(after[0].monto_total_pagar);
      res.saldo_despues = Number(after[0].saldo_pendiente);
      res.tasa_despues = Number(after[0].tasa_interes_aplicada);
      res.estado = 'CORREGIDO';
    } catch (e) {
      try {
        await conn.rollback();
      } catch (_) {
        /* ignore */
      }
      res.estado = 'ERROR';
      res.error = e.message;
      console.error(a.codigo, e.message);
    }
    resultados.push(res);
  }

  await conn.end();

  const rep = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(rep, XLSX.utils.json_to_sheet(resultados), 'Correcciones');
  XLSX.utils.book_append_sheet(
    rep,
    XLSX.utils.json_to_sheet([
      {
        regla:
          'plazo_base = (tasa%/10)*4 → 10%=4, 15%=6, 20%=8, 25%=10, 30%=12. Exceso → prórroga.',
      },
      {
        regla:
          'tasa_interes_aplicada = tasa% del Excel (interés total del producto). monto_total = desembolso*(1+tasa%).',
      },
      {
        regla:
          'Saldo = saldo archivo nuevos − cobros del formulario con fecha > desembolso (no liquidación del día).',
      },
    ]),
    'Reglas'
  );
  XLSX.writeFile(rep, OUT_REPORTE);
  try {
    XLSX.writeFile(rep, path.join(process.env.USERPROFILE || '', 'Downloads', path.basename(OUT_REPORTE)));
  } catch (_) {
    /* ignore */
  }

  const ok = resultados.filter((r) => r.estado === 'CORREGIDO' || r.estado === 'DRY_RUN').length;
  const err = resultados.filter((r) => r.estado === 'ERROR').length;
  const sayra = resultados.find((r) => r.codigo === 'CC-118');
  console.log(
    JSON.stringify(
      {
        dry: DRY,
        total: resultados.length,
        ok,
        err,
        sayra,
        excel: OUT_XLSX,
        reporte: OUT_REPORTE,
      },
      null,
      2
    )
  );
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

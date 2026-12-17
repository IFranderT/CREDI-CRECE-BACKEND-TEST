/**
 * Compara saldos nube vs "Saldos Credicrece al 26072026.xlsx"
 * y enriquece el mismo Excel con: saldo al 16, cobros formulario, saldo esperado, semanas.
 *
 * Uso: node src/scripts/comparar-saldos-2607-vs-nube.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const path = require('path');
const fs = require('fs');
const XLSX = require('xlsx');
const mysql = require('mysql2/promise');
const { parseTasaMensualInput, calcularCuotaYDistribucion } = require('../utils/finanzasNube');

const ROOT = path.join(__dirname, '../../..');
const SALDOS = path.join(ROOT, 'Saldos Credicrece al 26072026.xlsx');
const CARGA16 = path.join(ROOT, 'CrediCrece_carga_masiva_desde_cartera_16072026.xlsx');
const CARGA27 = path.join(ROOT, 'CrediCrece_carga_masiva_corte_27072026.xlsx');
const FORM =
  process.env.FORM_PAGOS ||
  path.join(
    process.env.USERPROFILE || '',
    'Downloads',
    'CREDICRECE CONTROL DE PAGOS  (respuestas) (1).xlsx'
  );

const CORTE_16 = '2026-07-16';
const DESDE = '2026-07-17';
const HASTA = '2026-07-26'; // archivo de saldos al 26
const TOL = 2;

function num(v) {
  if (v === '' || v == null) return null;
  const n = Number(String(v).replace(/[C$\s,]/gi, '').trim());
  return Number.isFinite(n) ? n : null;
}

function r2(v) {
  return Number(Number(v || 0).toFixed(2));
}

function txt(v) {
  return String(v ?? '').trim();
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
  const m = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})/);
  if (m) {
    let y = Number(m[3]);
    if (y < 100) y += 2000;
    return `${y}-${String(m[1]).padStart(2, '0')}-${String(m[2]).padStart(2, '0')}`;
  }
  const d = new Date(s);
  if (!Number.isNaN(d.getTime())) return fechaISO(d);
  return '';
}

function pick(row, ...keys) {
  for (const k of keys) {
    if (row[k] != null && row[k] !== '') return row[k];
  }
  for (const [k, v] of Object.entries(row)) {
    const nk = String(k).trim().toLowerCase();
    for (const want of keys) {
      if (nk === String(want).trim().toLowerCase()) return v;
    }
  }
  return '';
}

function totalContrato(fila) {
  const monto = Number(fila.monto_desembolsado) || 0;
  const plazo = Math.floor(Number(fila.plazo_semanas) || 0);
  if (monto <= 0 || plazo <= 0) return null;
  try {
    const tipo = String(fila.tipo_frecuencia || 'SEMANAL').toUpperCase();
    const diasArr = String(tipo === 'DIAS_MES' ? fila.dias_mes || fila.dias_cobro : fila.dias_cobro || '')
      .split(/[,;|]/)
      .map((s) => s.trim())
      .filter(Boolean);
    const fin = calcularCuotaYDistribucion(
      monto,
      plazo,
      tipo === 'DIAS_MES' ? [1] : diasArr.length ? diasArr : ['LUNES'],
      parseTasaMensualInput(fila.tasa_mensual),
      {
        tipo_frecuencia: tipo,
        dias_mes:
          tipo === 'DIAS_MES'
            ? diasArr.map((d) => Number(d)).filter((n) => n >= 1 && n <= 31)
            : undefined,
      }
    );
    return { total: r2(fin.montoTotalPagar), cuota: r2(fin.cuotaPorDiaDeCobro) };
  } catch {
    return null;
  }
}

(async () => {
  if (!fs.existsSync(SALDOS)) throw new Error('No existe ' + SALDOS);
  if (!fs.existsSync(FORM)) throw new Error('No existe formulario: ' + FORM);

  const saldosWb = XLSX.readFile(SALDOS);
  const saldosRows = XLSX.utils.sheet_to_json(saldosWb.Sheets['Saldos Actuales'] || saldosWb.Sheets[saldosWb.SheetNames[0]], {
    defval: '',
    raw: false,
  });

  const carga16 = XLSX.utils.sheet_to_json(XLSX.readFile(CARGA16).Sheets.Cartera, { defval: '' });
  const carga27 = fs.existsSync(CARGA27)
    ? XLSX.utils.sheet_to_json(XLSX.readFile(CARGA27).Sheets.Cartera, { defval: '' })
    : [];
  const by16 = new Map(carga16.map((r) => [String(r.codigo_cliente).toUpperCase(), r]));
  const by27 = new Map(carga27.map((r) => [String(r.codigo_cliente).toUpperCase(), r]));

  // Form cobros 17–26
  const formWb = XLSX.readFile(FORM, { cellDates: true });
  const formRaw = XLSX.utils.sheet_to_json(formWb.Sheets['Respuestas de formulario 1'], {
    defval: '',
    raw: true,
  });
  /** @type {Map<string, {pagos:any[], sum:number, n:number, ultimo:string, detalle:string}>} */
  const cobrosByCode = new Map();
  let cobrosCount = 0;
  let cobrosMonto = 0;
  for (const r of formRaw) {
    const fecha = fechaISO(r.Timestamp);
    if (!fecha || fecha < DESDE || fecha > HASTA) continue;
    const code = codigoDe(r['ID del Cliente']);
    if (!code) continue;
    const pago = num(r['Pago: '] ?? r['Pago:']) || 0;
    if (pago <= 0) continue;
    cobrosCount += 1;
    cobrosMonto = r2(cobrosMonto + pago);
    if (!cobrosByCode.has(code)) {
      cobrosByCode.set(code, { pagos: [], sum: 0, n: 0, ultimo: '', detalle: [] });
    }
    const st = cobrosByCode.get(code);
    st.pagos.push({ fecha, pago: r2(pago), saldo_form: num(r['Saldo: '] ?? r['Saldo:']) });
    st.sum = r2(st.sum + pago);
    st.n += 1;
    st.ultimo = fecha;
    st.detalle.push(`${fecha}: C$${r2(pago)}`);
  }

  const conn = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: 4000,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    ssl: { rejectUnauthorized: true },
  });

  const [nube] = await conn.query(
    `SELECT c.id AS codigo, c.cedula, c.nombre_completo,
            p.saldo_pendiente, p.monto_desembolsado, p.plazo_semanas, p.tasa_interes_aplicada,
            p.dias_de_cobro, p.periodicidad, p.monto_total_pagar, p.cuota_semanal_base,
            p.fecha_desembolso,
            (SELECT ROUND(COALESCE(SUM(monto_pagado),0),2) FROM Pagos pg
             WHERE pg.prestamo_id = p.id AND pg.deleted_at IS NULL) AS pagado_hist,
            u.email AS cobrador_email
     FROM Clientes c
     JOIN Prestamos p ON p.cliente_id = c.id AND p.deleted_at IS NULL AND p.estado = 'Activo'
     LEFT JOIN Usuarios u ON u.id = c.cobrador_id
     WHERE c.deleted_at IS NULL`
  );
  const byNube = new Map(nube.map((r) => [String(r.codigo).toUpperCase(), r]));
  await conn.end();

  const comparacion = [];
  const diferencias = [];
  let ok = 0;
  let diffN = 0;

  for (const s of saldosRows) {
    const no = Number(pick(s, 'No', 'no'));
    const code = Number.isFinite(no) && no >= 1 ? `CC-${no}` : '';
    const saldoArchivo = num(pick(s, 'saldo_pendiente', ' saldo_pendiente '));
    const nombre = txt(pick(s, 'nombre_completo'));
    const cedula = txt(pick(s, 'cedula'));

    const n = byNube.get(code);
    const c16 = by16.get(code);
    const c27 = by27.get(code);
    const cob = cobrosByCode.get(code);

    const saldo16 = c16 ? num(c16.saldo_pendiente) : null;
    const sumCobros = cob ? cob.sum : 0;
    const nCobros = cob ? cob.n : 0;
    const saldoEsperado =
      saldo16 != null ? r2(Math.max(0, saldo16 - sumCobros)) : c27 ? num(c27.saldo_pendiente) : null;

    // Semanas cobradas estimadas: cobros del periodo / cuota visita, o por avance
    let semanasCobradas = '';
    let cuotaVisita = null;
    const baseFin = c27 || c16 || n;
    if (baseFin) {
      const fin =
        totalContrato({
          monto_desembolsado: baseFin.monto_desembolsado || n?.monto_desembolsado,
          plazo_semanas: baseFin.plazo_semanas || n?.plazo_semanas,
          tasa_mensual: baseFin.tasa_mensual ?? n?.tasa_interes_aplicada,
          tipo_frecuencia: baseFin.tipo_frecuencia || (n?.periodicidad === 'DIAS_MES' ? 'DIAS_MES' : 'SEMANAL'),
          dias_cobro:
            typeof baseFin.dias_cobro === 'string'
              ? baseFin.dias_cobro
              : Array.isArray(n?.dias_de_cobro)
                ? n.dias_de_cobro.join(',')
                : baseFin.dias_cobro || '',
          dias_mes: baseFin.dias_mes || '',
        }) || null;
      if (fin) {
        cuotaVisita = fin.cuota;
        if (cuotaVisita > 0 && sumCobros > 0) {
          semanasCobradas = r2(sumCobros / cuotaVisita);
        }
      }
    }
    // también semanas por avance vs plazo si hay total
    let semanasPagadasEst = '';
    if (n && Number(n.monto_total_pagar) > 0 && Number(n.plazo_semanas) > 0) {
      const pagado = Number(n.pagado_hist) || 0;
      semanasPagadasEst = Math.min(
        Number(n.plazo_semanas),
        Math.max(0, Math.floor((pagado / Number(n.monto_total_pagar)) * Number(n.plazo_semanas)))
      );
    }

    const saldoNube = n ? Number(n.saldo_pendiente) : null;
    const diffArchivoNube =
      saldoArchivo != null && saldoNube != null ? r2(saldoNube - saldoArchivo) : null;
    const diffEsperadoArchivo =
      saldoEsperado != null && saldoArchivo != null ? r2(saldoEsperado - saldoArchivo) : null;
    const diffEsperadoNube =
      saldoEsperado != null && saldoNube != null ? r2(saldoNube - saldoEsperado) : null;

    const hayDiff =
      (diffArchivoNube != null && Math.abs(diffArchivoNube) > TOL) ||
      (diffEsperadoArchivo != null && Math.abs(diffEsperadoArchivo) > TOL);

    const estado =
      !n && saldoArchivo != null && saldoArchivo <= TOL
        ? 'LIQUIDADO_O_NO_EN_NUBE'
        : !n
          ? 'NO_EN_NUBE'
          : Math.abs(diffArchivoNube || 0) <= TOL
            ? 'OK'
            : 'DIFERENCIA';

    if (estado === 'OK') ok += 1;
    if (estado === 'DIFERENCIA') diffN += 1;

    const row = {
      No: no || '',
      codigo_cliente: code,
      cedula,
      nombre_completo: nombre || n?.nombre_completo || '',
      saldo_archivo_26: saldoArchivo,
      saldo_nube: saldoNube,
      diferencia_nube_vs_archivo: diffArchivoNube,
      estado,
      saldo_al_16: saldo16,
      cobros_form_17_a_26: sumCobros,
      num_cobros_form: nCobros,
      detalle_cobros: cob ? cob.detalle.join(' | ') : '',
      saldo_esperado_16_menos_cobros: saldoEsperado,
      diferencia_esperado_vs_archivo: diffEsperadoArchivo,
      diferencia_nube_vs_esperado: diffEsperadoNube,
      cuota_visita_est: cuotaVisita,
      semanas_cobradas_periodo_est: semanasCobradas,
      semanas_pagadas_avance_nube: semanasPagadasEst,
      cobrador_nube: n?.cobrador_email || '',
      en_carga_27: c27 ? 'SI' : 'NO',
      pagado_historico_nube: n ? Number(n.pagado_hist) : '',
      total_contrato_nube: n ? Number(n.monto_total_pagar) : '',
    };
    comparacion.push(row);
    if (hayDiff || estado === 'DIFERENCIA' || estado === 'NO_EN_NUBE') {
      diferencias.push(row);
    }
  }

  // En nube pero no en archivo de saldos
  const codesArchivo = new Set(
    saldosRows
      .map((s) => {
        const no = Number(pick(s, 'No'));
        return Number.isFinite(no) ? `CC-${no}` : '';
      })
      .filter(Boolean)
  );
  const soloNube = [];
  for (const [code, n] of byNube) {
    if (codesArchivo.has(code)) continue;
    soloNube.push({
      codigo_cliente: code,
      cedula: n.cedula,
      nombre_completo: n.nombre_completo,
      saldo_nube: Number(n.saldo_pendiente),
      cobrador_nube: n.cobrador_email,
      nota: 'Está en nube (carga 27) pero no en archivo de saldos al 26',
    });
  }

  const resumen = [
    { metric: 'filas_archivo_saldos_26', valor: saldosRows.length },
    { metric: 'activos_nube', valor: nube.length },
    { metric: 'coinciden_OK_tol_2', valor: ok },
    { metric: 'con_diferencia_nube_vs_archivo', valor: diffN },
    { metric: 'solo_en_nube_no_en_archivo', valor: soloNube.length },
    { metric: 'cobros_form_17_26_count', valor: cobrosCount },
    { metric: 'cobros_form_17_26_monto', valor: cobrosMonto },
    { metric: 'formulario_usado', valor: path.basename(FORM) },
    { metric: 'carga16', valor: path.basename(CARGA16) },
    { metric: 'tolerancia_C$', valor: TOL },
  ];

  // Reescribir Excel
  const outWb = XLSX.utils.book_new();
  // Hoja original enriquecida: mantener saldos + columnas nuevas para TODOS
  XLSX.utils.book_append_sheet(outWb, XLSX.utils.json_to_sheet(comparacion), 'Saldos Actuales');
  XLSX.utils.book_append_sheet(outWb, XLSX.utils.json_to_sheet(diferencias), 'Diferencias');
  if (soloNube.length) {
    XLSX.utils.book_append_sheet(outWb, XLSX.utils.json_to_sheet(soloNube), 'Solo_en_nube');
  }
  XLSX.utils.book_append_sheet(outWb, XLSX.utils.json_to_sheet(resumen), 'Resumen');
  XLSX.utils.book_append_sheet(
    outWb,
    XLSX.utils.json_to_sheet([
      {
        nota: 'saldo_archivo_26 = columna del archivo Saldos Credicrece al 26072026',
      },
      { nota: 'saldo_nube = Prestamos.saldo_pendiente en TiDB hoy' },
      {
        nota: 'saldo_al_16 = saldo en CrediCrece_carga_masiva_desde_cartera_16072026 (antes de cobros 17+)',
      },
      {
        nota: 'cobros_form_17_a_26 = suma de pagos del formulario CREDICRECE CONTROL DE PAGOS entre 17 y 26 jul 2026',
      },
      {
        nota: 'saldo_esperado_16_menos_cobros = max(0, saldo_al_16 − cobros_form). Si no estaba en carga 16, se usa saldo carga 27 si existe.',
      },
      {
        nota: 'semanas_cobradas_periodo_est ≈ cobros_periodo / cuota_visita. semanas_pagadas_avance_nube = floor(pagado/total × plazo).',
      },
      { nota: `Tolerancia comparación: C$ ${TOL}` },
    ]),
    'Instrucciones'
  );

  XLSX.writeFile(outWb, SALDOS);
  const outDl = path.join(process.env.USERPROFILE || '', 'Downloads', path.basename(SALDOS));
  try {
    XLSX.writeFile(outWb, outDl);
  } catch (e) {
    console.warn('No se pudo copiar a Descargas:', e.message);
  }

  const topDiff = diferencias
    .filter((d) => d.estado === 'DIFERENCIA')
    .slice()
    .sort(
      (a, b) =>
        Math.abs(Number(b.diferencia_nube_vs_archivo) || 0) -
        Math.abs(Number(a.diferencia_nube_vs_archivo) || 0)
    )
    .slice(0, 15)
    .map((d) => ({
      code: d.codigo_cliente,
      nom: String(d.nombre_completo).slice(0, 35),
      archivo: d.saldo_archivo_26,
      nube: d.saldo_nube,
      diff: d.diferencia_nube_vs_archivo,
      s16: d.saldo_al_16,
      cobros: d.cobros_form_17_a_26,
      esperado: d.saldo_esperado_16_menos_cobros,
    }));

  console.log(
    JSON.stringify(
      {
        resumen,
        top_diferencias: topDiff,
        out: SALDOS,
        out_downloads: outDl,
      },
      null,
      2
    )
  );
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

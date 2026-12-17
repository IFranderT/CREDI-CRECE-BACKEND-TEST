/**
 * Inconsistencias SI se hubiera cargado SOLO carteraccreceoriginal
 * y luego aplicado cobros del formulario 17–26.
 *
 * NO compara con la nube actual.
 * "nube_simulada" = saldo_original − cobros(17..26)
 * Se cruza con el saldo que reportó el formulario.
 *
 * Uso: node src/scripts/inconsistencias-original-mas-form-17-26.js
 */
const path = require('path');
const XLSX = require('xlsx');

const ROOT = path.join(__dirname, '../../..');
const ORIGINAL = path.join(ROOT, 'carteraccreceoriginal.xlsx');
const COBROS = path.join(ROOT, 'Cobros formulario.xlsx');
const OUT = path.join(ROOT, 'Inconsistencias_si_carga_original_mas_cobros_17_26.xlsx');

const DESDE = '2026-07-17';
const HASTA = '2026-07-26';
const TOL = 2;
const DIAS = ['17', '18', '19', '20', '21', '22', '23', '24', '25', '26'];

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
function normName(s) {
  return txt(s)
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ');
}
function diaKey(fecha) {
  return String(parseInt(String(fecha).slice(8, 10), 10));
}

(async () => {
  // --- Original = estado inicial de la "nube simulada" ---
  const owb = XLSX.readFile(ORIGINAL, { cellDates: true });
  const orows = XLSX.utils.sheet_to_json(owb.Sheets[owb.SheetNames[0]], { defval: '', raw: true });
  const byOrig = new Map();
  const erroresOriginal = [];

  for (const r of orows) {
    const code = codigoDe(pick(r, 'No', 'codigo_cliente', 'codigo'));
    const nombre = txt(pick(r, 'nombre_completo'));
    const cedula = txt(pick(r, 'cedula'));
    if (!code) {
      erroresOriginal.push({
        tipo: 'ORIGINAL_SIN_CODIGO',
        nombre,
        cedula,
        detalle: 'Fila sin No válido',
      });
      continue;
    }
    const saldo = num(pick(r, ' saldo_pendiente ', 'saldo_pendiente', 'saldo'));
    const monto = num(pick(r, ' monto_desembolsado ', 'monto_desembolsado'));
    const pagadoHist = num(pick(r, ' monto_pagado_historico ', 'monto_pagado_historico'));
    const row = {
      codigo: code,
      cedula,
      nombre,
      monto,
      plazo: num(pick(r, 'plazo_semanas')),
      tasa: num(pick(r, 'tasa_mensual')),
      dias_cobro: txt(pick(r, 'dias_cobro')),
      fecha_desembolso: fechaISO(pick(r, 'fecha_desembolso')),
      saldo_al_cargar: saldo,
      pagado_historico: pagadoHist,
      cobrador: txt(pick(r, 'cobrador_email')),
      telefono: txt(pick(r, 'telefono')),
    };
    if (byOrig.has(code)) {
      erroresOriginal.push({
        tipo: 'ORIGINAL_CODIGO_DUPLICADO',
        codigo: code,
        nombre,
        detalle: 'Código repetido',
      });
    }
    if (!cedula) {
      erroresOriginal.push({ tipo: 'ORIGINAL_SIN_CEDULA', codigo: code, nombre, detalle: 'Sin cédula' });
    }
    if (saldo == null) {
      erroresOriginal.push({ tipo: 'ORIGINAL_SIN_SALDO', codigo: code, nombre, detalle: 'Saldo vacío' });
    }
    if (saldo != null && saldo < 0) {
      erroresOriginal.push({
        tipo: 'ORIGINAL_SALDO_NEGATIVO',
        codigo: code,
        nombre,
        detalle: `Saldo ${saldo}`,
      });
    }
    if (monto != null && monto <= 0) {
      erroresOriginal.push({
        tipo: 'ORIGINAL_MONTO_INVALIDO',
        codigo: code,
        nombre,
        detalle: `Monto ${monto}`,
      });
    }
    byOrig.set(code, row);
  }

  // --- Cobros form 17-26 ---
  const cob = XLSX.utils.sheet_to_json(
    XLSX.readFile(COBROS, { cellDates: true }).Sheets['Respuestas de formulario 1'],
    { defval: '', raw: true }
  );

  const cobrosRango = [];
  const erroresForm = [];
  const byCodeCobros = new Map();

  for (const r of cob) {
    const fecha = fechaISO(r.Timestamp);
    if (!fecha || fecha < DESDE || fecha > HASTA) continue;
    const rawId = r['ID del Cliente'];
    const code = codigoDe(rawId);
    const pago = num(r['Pago: '] ?? r['Pago:']);
    const saldoForm = num(r['Saldo: '] ?? r['Saldo:']);
    const nombre = txt(r['Nombre del Cliente']);
    const usuario = txt(r.Usuario);
    const entry = { fecha, codigo: code, id_raw: rawId, nombre, pago: pago || 0, saldo_form: saldoForm, usuario };

    if (!code) {
      erroresForm.push({
        tipo: 'FORM_ID_INVALIDO',
        fecha,
        nombre,
        id_raw: String(rawId ?? ''),
        pago,
        saldo_form: saldoForm,
        detalle: 'ID no convertible a CC-N',
      });
      continue;
    }
    if (!pago || pago <= 0) {
      erroresForm.push({
        tipo: 'FORM_PAGO_INVALIDO',
        fecha,
        codigo: code,
        nombre,
        pago,
        saldo_form: saldoForm,
        detalle: 'Pago vacío o ≤ 0',
      });
      continue;
    }
    if (saldoForm == null) {
      erroresForm.push({
        tipo: 'FORM_SIN_SALDO',
        fecha,
        codigo: code,
        nombre,
        pago,
        detalle: 'Saldo vacío en form',
      });
    }
    if (saldoForm != null && saldoForm < 0) {
      erroresForm.push({
        tipo: 'FORM_SALDO_NEGATIVO',
        fecha,
        codigo: code,
        nombre,
        pago,
        saldo_form: saldoForm,
        detalle: 'Saldo negativo',
      });
    }

    cobrosRango.push(entry);
    if (!byCodeCobros.has(code)) byCodeCobros.set(code, []);
    byCodeCobros.get(code).push(entry);
  }
  for (const [, list] of byCodeCobros) list.sort((a, b) => a.fecha.localeCompare(b.fecha));

  const cadena = [];
  const inconsistencias = [];
  const soloForm = [];
  const detalleCobrosSim = [];

  const todos = new Set([...byOrig.keys(), ...byCodeCobros.keys()]);

  for (const code of [...todos].sort((a, b) => parseInt(a.replace(/\D/g, ''), 10) - parseInt(b.replace(/\D/g, ''), 10))) {
    const orig = byOrig.get(code);
    const cobros = byCodeCobros.get(code) || [];

    const pagosPorDia = Object.fromEntries(DIAS.map((d) => [d, 0]));
    let totalCobros = 0;
    for (const c of cobros) {
      const k = diaKey(c.fecha);
      if (pagosPorDia[k] != null) pagosPorDia[k] = r2(pagosPorDia[k] + c.pago);
      totalCobros = r2(totalCobros + c.pago);
    }

    // Simulación: al cargar original, saldo = saldo_al_cargar; luego restar cada cobro
    let saldoSim = orig && orig.saldo_al_cargar != null ? r2(orig.saldo_al_cargar) : null;
    const roturas = [];
    const pasos = [];

    if (!orig && cobros.length) {
      soloForm.push({
        codigo: code,
        nombre: cobros[0].nombre,
        total_cobros: totalCobros,
        ultimo_saldo_form: cobros[cobros.length - 1].saldo_form,
        n_cobros: cobros.length,
        detalle: 'Cobro en form pero NO existiría en nube si solo se carga el original',
      });
      erroresForm.push({
        tipo: 'FORM_NO_EN_ORIGINAL',
        fecha: cobros[0].fecha,
        codigo: code,
        nombre: cobros[0].nombre,
        pago: totalCobros,
        saldo_form: cobros[cobros.length - 1].saldo_form,
        detalle: 'No estaría en la nube simulada (no está en original)',
      });
    }

    if (orig && cobros.length) {
      const nOrig = normName(orig.nombre);
      const nForm = normName(cobros[0].nombre);
      if (nForm && nOrig) {
        const w1 = nOrig.split(' ')[0];
        const w2 = nForm.split(' ')[0];
        if (w1 && w2 && w1 !== w2 && !nOrig.includes(w2) && !nForm.includes(w1)) {
          erroresForm.push({
            tipo: 'NOMBRE_FORM_VS_ORIGINAL',
            fecha: cobros[0].fecha,
            codigo: code,
            nombre: cobros[0].nombre,
            detalle: `Form "${cobros[0].nombre}" vs original "${orig.nombre}"`,
          });
        }
      }
    }

    for (let i = 0; i < cobros.length; i++) {
      const c = cobros[i];
      const saldoAntes = saldoSim;
      let saldoDespuesSim = null;
      if (saldoSim != null) {
        saldoDespuesSim = Math.max(0, r2(saldoSim - c.pago));
        // Si el pago supera saldo, marcar
        if (c.pago > saldoSim + TOL) {
          roturas.push({
            fecha: c.fecha,
            tipo: 'PAGO_SUPERA_SALDO_SIMULADO',
            detalle: `Saldo sim ${saldoSim}, pago ${c.pago}`,
          });
          erroresForm.push({
            tipo: 'PAGO_SUPERA_SALDO_SIMULADO',
            fecha: c.fecha,
            codigo: code,
            nombre: c.nombre || orig?.nombre,
            pago: c.pago,
            saldo_form: c.saldo_form,
            detalle: `En nube simulada saldo sería ${saldoSim}; pago ${c.pago} lo supera`,
          });
        }
        saldoSim = saldoDespuesSim;
      }

      // Cadena form vs form anterior
      if (i > 0 && cobros[i - 1].saldo_form != null && c.saldo_form != null) {
        const esp = r2(cobros[i - 1].saldo_form - c.pago);
        if (Math.abs(esp - c.saldo_form) > TOL) {
          roturas.push({
            fecha: c.fecha,
            tipo: 'CADENA_FORM_ROTA',
            detalle: `Form prev ${cobros[i - 1].saldo_form} − ${c.pago} = ${esp}, form ${c.saldo_form}`,
          });
          erroresForm.push({
            tipo: 'CADENA_FORM_ROTA',
            fecha: c.fecha,
            codigo: code,
            nombre: c.nombre || orig?.nombre,
            pago: c.pago,
            saldo_form: c.saldo_form,
            detalle: `Prev form ${cobros[i - 1].saldo_form} − ${c.pago} ≠ ${c.saldo_form}`,
          });
        }
      }

      // Form vs saldo simulado después del pago
      let matchSim = null;
      if (saldoDespuesSim != null && c.saldo_form != null) {
        matchSim = Math.abs(saldoDespuesSim - c.saldo_form) <= TOL;
        if (!matchSim) {
          roturas.push({
            fecha: c.fecha,
            tipo: 'FORM_VS_NUBE_SIMULADA',
            detalle: `Tras pago, nube sim ${saldoDespuesSim} vs form ${c.saldo_form}`,
          });
          erroresForm.push({
            tipo: 'FORM_VS_NUBE_SIMULADA',
            fecha: c.fecha,
            codigo: code,
            nombre: c.nombre || orig?.nombre,
            pago: c.pago,
            saldo_form: c.saldo_form,
            detalle: `Nube simulado ${saldoDespuesSim} ≠ form ${c.saldo_form} (antes sim ${saldoAntes})`,
          });
        }
      }

      // Primer cobro vs original
      if (i === 0 && orig && orig.saldo_al_cargar != null && c.saldo_form != null) {
        const esp = Math.max(0, r2(orig.saldo_al_cargar - c.pago));
        if (Math.abs(esp - c.saldo_form) > TOL) {
          // ya cubierto por FORM_VS_NUBE_SIMULADA generalmente
        }
      }

      pasos.push({
        fecha: c.fecha,
        pago: c.pago,
        saldo_antes_sim: saldoAntes,
        saldo_despues_sim: saldoDespuesSim,
        saldo_form: c.saldo_form,
        match_form_vs_sim: matchSim,
        usuario: c.usuario,
      });

      detalleCobrosSim.push({
        codigo: code,
        nombre: orig?.nombre || c.nombre,
        fecha: c.fecha,
        pago: c.pago,
        saldo_antes_nube_sim: saldoAntes,
        saldo_despues_nube_sim: saldoDespuesSim,
        saldo_form: c.saldo_form,
        diff_form_vs_sim:
          saldoDespuesSim != null && c.saldo_form != null ? r2(c.saldo_form - saldoDespuesSim) : null,
        cuadra: matchSim == null ? '' : matchSim ? 'SI' : 'NO',
        usuario: c.usuario,
      });
    }

    // Múltiples cobros mismo día
    const byDay = new Map();
    for (const c of cobros) {
      if (!byDay.has(c.fecha)) byDay.set(c.fecha, []);
      byDay.get(c.fecha).push(c);
    }
    for (const [fecha, arr] of byDay) {
      if (arr.length > 1) {
        erroresForm.push({
          tipo: 'FORM_MULTIPLES_COBROS_MISMO_DIA',
          fecha,
          codigo: code,
          nombre: arr[0].nombre || orig?.nombre,
          pago: arr.reduce((s, x) => s + x.pago, 0),
          saldo_form: arr[arr.length - 1].saldo_form,
          detalle: `${arr.length} cobros: ${arr.map((x) => x.pago).join('+')}`,
        });
      }
    }

    const saldoNubeSimFinal =
      orig && orig.saldo_al_cargar != null ? Math.max(0, r2(orig.saldo_al_cargar - totalCobros)) : null;
    const ultimoForm = cobros.length ? cobros[cobros.length - 1].saldo_form : null;
    const estadoSim =
      saldoNubeSimFinal == null ? '' : saldoNubeSimFinal <= TOL ? 'Pagado' : 'Activo';

    const flags = [];
    if (!orig && cobros.length) flags.push('NO_EXISTIRIA_EN_NUBE');
    if (orig && !cobros.length) flags.push('SIN_COBROS_17_26');
    if (
      saldoNubeSimFinal != null &&
      ultimoForm != null &&
      Math.abs(saldoNubeSimFinal - ultimoForm) > TOL
    ) {
      flags.push('SALDO_FINAL_FORM_VS_SIM');
    }
    if (roturas.some((x) => x.tipo === 'CADENA_FORM_ROTA')) flags.push('CADENA_FORM_ROTA');
    if (roturas.some((x) => x.tipo === 'FORM_VS_NUBE_SIMULADA')) flags.push('COBRO_NO_CUADRA_CON_SIM');
    if (roturas.some((x) => x.tipo === 'PAGO_SUPERA_SALDO_SIMULADO')) flags.push('PAGO_SUPERA_SALDO');
    if (orig && totalCobros > (orig.saldo_al_cargar || 0) + TOL) flags.push('COBROS_SUPERAN_ORIGINAL');

    const row = {
      codigo: code,
      nombre: orig?.nombre || cobros[0]?.nombre || '',
      cedula: orig?.cedula || '',
      en_original: orig ? 'SI' : 'NO',
      saldo_al_cargar_original: orig?.saldo_al_cargar ?? '',
      fecha_desembolso: orig?.fecha_desembolso || '',
      monto: orig?.monto ?? '',
      ...Object.fromEntries(DIAS.map((d) => [`pago_${d}`, pagosPorDia[d] || ''])),
      total_cobros_17_26: totalCobros || '',
      saldo_nube_simulada_al_26: saldoNubeSimFinal ?? '',
      estado_nube_simulada: estadoSim,
      saldo_form_ultimo: ultimoForm ?? '',
      diff_form_vs_nube_sim:
        saldoNubeSimFinal != null && ultimoForm != null ? r2(ultimoForm - saldoNubeSimFinal) : '',
      flags: flags.join('|'),
      detalle_roturas: roturas.map((x) => `${x.fecha} ${x.tipo}: ${x.detalle}`).join(' || '),
    };
    cadena.push(row);

    const esInconsistente = flags.some((f) =>
      [
        'NO_EXISTIRIA_EN_NUBE',
        'SALDO_FINAL_FORM_VS_SIM',
        'CADENA_FORM_ROTA',
        'COBRO_NO_CUADRA_CON_SIM',
        'PAGO_SUPERA_SALDO',
        'COBROS_SUPERAN_ORIGINAL',
      ].includes(f)
    );
    if (esInconsistente) inconsistencias.push(row);
  }

  const conDiffFinal = inconsistencias.filter(
    (r) => r.diff_form_vs_nube_sim !== '' && Math.abs(Number(r.diff_form_vs_nube_sim)) > TOL
  );
  const tiposErr = erroresForm.reduce((a, e) => {
    a[e.tipo] = (a[e.tipo] || 0) + 1;
    return a;
  }, {});

  const resumen = [
    { metrica: 'escenario', valor: 'Cargar SOLO carteraccreceoriginal + aplicar cobros form 17-26' },
    { metrica: 'comparacion', valor: 'Nube simulada vs formulario (NO nube actual)' },
    { metrica: 'formula', valor: 'saldo_nube_sim = saldo_original - sum(cobros 17..26)' },
    { metrica: 'clientes_en_original', valor: byOrig.size },
    { metrica: 'cobros_17_26', valor: cobrosRango.length },
    { metrica: 'clientes_con_cobro', valor: byCodeCobros.size },
    { metrica: 'inconsistencias', valor: inconsistencias.length },
    { metrica: 'diff_saldo_final_form_vs_sim', valor: conDiffFinal.length },
    { metrica: 'solo_form_no_estarian_en_nube', valor: soloForm.length },
    { metrica: 'errores_form_detalle', valor: erroresForm.length },
    { metrica: 'errores_original', valor: erroresOriginal.length },
    { metrica: 'tolerancia', valor: TOL },
    ...Object.entries(tiposErr).map(([k, v]) => ({ metrica: `err_${k}`, valor: v })),
  ];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(resumen), 'Resumen');
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(
      inconsistencias.length
        ? inconsistencias.map((r) => ({
            codigo: r.codigo,
            nombre: r.nombre,
            saldo_al_cargar: r.saldo_al_cargar_original,
            total_cobros_17_26: r.total_cobros_17_26,
            saldo_nube_simulada_al_26: r.saldo_nube_simulada_al_26,
            estado_simulado: r.estado_nube_simulada,
            saldo_form_ultimo: r.saldo_form_ultimo,
            diff_form_vs_sim: r.diff_form_vs_nube_sim,
            flags: r.flags,
            detalle: r.detalle_roturas,
          }))
        : [{ ok: 1 }]
    ),
    'Inconsistencias'
  );
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(cadena), 'Nube_simulada_completa');
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(
      conDiffFinal.length
        ? [...conDiffFinal].sort(
            (a, b) => Math.abs(Number(b.diff_form_vs_nube_sim)) - Math.abs(Number(a.diff_form_vs_nube_sim))
          )
        : [{ ok: 1 }]
    ),
    'Form_vs_Nube_simulada'
  );
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(
      detalleCobrosSim.filter((d) => d.cuadra === 'NO').length
        ? detalleCobrosSim.filter((d) => d.cuadra === 'NO')
        : [{ ok: 1 }]
    ),
    'Cobros_que_no_cuadran'
  );
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(detalleCobrosSim.length ? detalleCobrosSim : [{ ok: 1 }]),
    'Detalle_cada_cobro'
  );
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(erroresForm.length ? erroresForm : [{ ok: 1 }]),
    'Errores_datos'
  );
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(erroresOriginal.length ? erroresOriginal : [{ ok: 1 }]),
    'Errores_original'
  );
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(soloForm.length ? soloForm : [{ ok: 1 }]),
    'No_estarian_en_nube'
  );

  // Clientes original que quedarían Pagado / Activo
  const simulados = cadena.filter((r) => r.en_original === 'SI');
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(
      simulados.map((r) => ({
        codigo: r.codigo,
        nombre: r.nombre,
        saldo_al_cargar: r.saldo_al_cargar_original,
        cobros_17_26: r.total_cobros_17_26 || 0,
        saldo_final_simulado: r.saldo_nube_simulada_al_26,
        estado_simulado: r.estado_nube_simulada,
      }))
    ),
    'Como_quedaria_nube'
  );

  XLSX.writeFile(wb, OUT);
  try {
    XLSX.writeFile(wb, path.join(process.env.USERPROFILE || '', 'Downloads', path.basename(OUT)));
  } catch (_) {}

  console.log(
    JSON.stringify(
      {
        out: OUT,
        resumen: Object.fromEntries(resumen.slice(0, 12).map((r) => [r.metrica, r.valor])),
        tipos_error: tiposErr,
        top_diff: conDiffFinal.slice(0, 12).map((r) => ({
          codigo: r.codigo,
          nombre: r.nombre,
          al_cargar: r.saldo_al_cargar_original,
          cobros: r.total_cobros_17_26,
          nube_sim: r.saldo_nube_simulada_al_26,
          form: r.saldo_form_ultimo,
          diff: r.diff_form_vs_nube_sim,
          flags: r.flags,
        })),
      },
      null,
      2
    )
  );
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

/**
 * Excel consolidado de inconsistencias post carga inicial:
 * - Errores de saldo (form vs cálculo)
 * - Cobros que no correspondían al día (días habituales + recuperación post-feriado 20/7)
 * - Cobros post-liquidación, form con saldo antes del pago, liquidados con saldo en form, etc.
 *
 * Uso: node src/scripts/exportar-inconsistencias-completas-2407.js
 */
const path = require('path');
const fs = require('fs');
const XLSX = require('xlsx');
const {
  incluyeDiaEnFecha,
  debeIncluirEnAgenda,
  esRecuperacionPostFeriado,
  diaCobroDeFecha,
} = require('../utils/diasCobro');

const ROOT = path.join(__dirname, '../../..');
const COBROS_FILE = path.join(ROOT, 'todos los cobros.xlsx');
const CARGA_INICIAL = path.join(ROOT, 'CrediCrece_carga_masiva_desde_cartera_16072026.xlsx');
const CARGA_CORTE = path.join(ROOT, 'CrediCrece_carga_masiva_corte_24072026.xlsx');
const FUENTE = path.join(ROOT, 'Cartera_cedicrece_16072026_DIAS_Y_REVISION_TASA.xlsx');
const OUT = path.join(ROOT, 'Inconsistencias_completas_corte_24072026.xlsx');
const OUT_DL = path.join(
  process.env.USERPROFILE || '',
  'Downloads',
  'Inconsistencias_completas_corte_24072026.xlsx'
);

const CORTE = '2026-07-16';
const HASTA = '2026-07-23';
const FERIADO = '2026-07-20';
const FERIADOS = new Set([FERIADO]);
const TOL = 2;

function serialToISO(n) {
  if (typeof n !== 'number') return null;
  const d = XLSX.SSF.parse_date_code(n);
  if (!d) return null;
  return `${d.y}-${String(d.m).padStart(2, '0')}-${String(d.d).padStart(2, '0')}`;
}

function num(v) {
  if (v === '' || v == null) return null;
  const n = Number(String(v).replace(/,/g, '').trim());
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

function parseDias(raw) {
  const s = txt(raw);
  if (!s) return [];
  try {
    const j = JSON.parse(s);
    if (Array.isArray(j)) return j.map((x) => String(x).trim().toUpperCase());
  } catch {
    /* csv */
  }
  return s
    .split(/[,;|]/)
    .map((x) =>
      x
        .trim()
        .toUpperCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
    )
    .filter(Boolean);
}

function prestamoFromRow(row) {
  let tipo = String(row.tipo_frecuencia || '').toUpperCase();
  const rawMes = txt(row.dias_mes);
  const rawCobro = txt(row.dias_cobro);
  const cand = rawMes || rawCobro;
  const partes = parseDias(cand);
  const todosNumericos =
    partes.length > 0 && partes.every((p) => /^\d{1,2}$/.test(String(p)) && Number(p) >= 1 && Number(p) <= 31);
  if (!tipo) {
    tipo = todosNumericos || rawMes ? 'DIAS_MES' : 'SEMANAL';
  }
  if (todosNumericos) tipo = 'DIAS_MES';
  const dias = tipo === 'DIAS_MES' ? parseDias(rawMes || rawCobro) : parseDias(rawCobro || rawMes);
  return {
    dias_de_cobro: dias,
    periodicidad: tipo === 'DIAS_MES' ? 'DIAS_MES' : 'SEMANAL',
    fecha_desembolso: txt(row.fecha_desembolso) || null,
    tipo_frecuencia: tipo,
  };
}

function motivoDia(fecha, prestamo) {
  const diaSem = diaCobroDeFecha(fecha);
  if (!prestamo || !prestamo.dias_de_cobro?.length) {
    return { ok: false, motivo: 'SIN_DIAS_COBRO', detalle: `Sin días de cobro en cartera. Día: ${diaSem}` };
  }
  if (FERIADOS.has(fecha)) {
    return {
      ok: false,
      motivo: 'COBRO_EN_FERIADO',
      detalle: `${fecha} es feriado en sistema; no debía cobrarse (salvo cuota exacta ese día)`,
    };
  }
  const habitual = incluyeDiaEnFecha(fecha, prestamo.dias_de_cobro, prestamo.periodicidad);
  if (habitual) {
    return {
      ok: true,
      motivo: 'DIA_HABITUAL',
      detalle: `Día habitual (${diaSem}). Frecuencia: ${prestamo.dias_de_cobro.join(',')}`,
    };
  }
  if (esRecuperacionPostFeriado(fecha, prestamo, FERIADOS)) {
    return {
      ok: true,
      motivo: 'RECUPERACION_POST_FERIADO',
      detalle: `Válido: cobraba el feriado ${FERIADO} y ${fecha} es el día hábil siguiente`,
    };
  }
  // debeIncluirEnAgenda sin cuota → mismo resultado que habitual/post-feriado
  const agenda = debeIncluirEnAgenda(fecha, prestamo, {
    feriadosSet: FERIADOS,
    tieneCuotaHoy: false,
    tieneCuotaVencida: true, // asumimos vencido posible para recuperación
  });
  if (agenda) {
    return { ok: true, motivo: 'AGENDA_OK', detalle: `Incluible en agenda del ${fecha}` };
  }
  return {
    ok: false,
    motivo: 'FUERA_DE_DIA',
    detalle: `No tocaba el ${fecha} (${diaSem}). Días: ${prestamo.dias_de_cobro.join(',') || '(vacío)'}. Feriado ${FERIADO} no lo justifica.`,
  };
}

function main() {
  const cobrosWb = XLSX.readFile(COBROS_FILE);
  const cobrosRaw = XLSX.utils.sheet_to_json(cobrosWb.Sheets['Respuestas de formulario 1'], {
    defval: '',
    raw: true,
  });

  const cargaIni = XLSX.utils.sheet_to_json(XLSX.readFile(CARGA_INICIAL).Sheets.Cartera, {
    defval: '',
  });
  const cargaCorteWb = XLSX.readFile(CARGA_CORTE);
  const cargaCorte = XLSX.utils.sheet_to_json(cargaCorteWb.Sheets.Cartera, { defval: '' });
  const incCorte = XLSX.utils
    .sheet_to_json(cargaCorteWb.Sheets.Inconsistencias || {}, { defval: '' })
    .filter((r) => r.tipo && r.tipo !== 'RESUMEN');
  const excluidos = XLSX.utils.sheet_to_json(cargaCorteWb.Sheets.Excluidos || {}, { defval: '' });
  const cobrosAplicados = XLSX.utils.sheet_to_json(
    cargaCorteWb.Sheets.Cobros_aplicados_17_23 || {},
    { defval: '' }
  );

  const fuenteWb = XLSX.readFile(FUENTE);
  const fuente = XLSX.utils.sheet_to_json(fuenteWb.Sheets.Cartera, { defval: '' });
  const cancelados = XLSX.utils.sheet_to_json(fuenteWb.Sheets.Cancelados || {}, { defval: '' });
  const pagos1718 = XLSX.utils.sheet_to_json(fuenteWb.Sheets.Pagos_aplicados_17_18 || {}, {
    defval: '',
  });

  // Índice clientes: preferir carga inicial (días) + fuente + cancelados
  const byCode = new Map();
  for (const r of cargaIni) {
    const code = txt(r.codigo_cliente).toUpperCase();
    if (code) byCode.set(code, { ...r, _origen: 'carga_inicial' });
  }
  for (const r of fuente) {
    const code = codigoDe(r.No);
    if (!code) continue;
    if (!byCode.has(code)) {
      byCode.set(code, {
        codigo_cliente: code,
        nombre_completo: r.nombre_completo,
        dias_cobro: r.dias_cobro,
        dias_mes: r.dias_mes,
        tipo_frecuencia: r.tipo_frecuencia || 'SEMANAL',
        fecha_desembolso: r.fecha_desembolso,
        saldo_pendiente: r.saldo_antes_17_18 || r.saldo_pendiente,
        cobrador_email: r.cobrador_email,
        _origen: 'fuente',
      });
    } else {
      const cur = byCode.get(code);
      if (!txt(cur.dias_cobro) && txt(r.dias_cobro)) cur.dias_cobro = r.dias_cobro;
      if (!txt(cur.tipo_frecuencia) && txt(r.tipo_frecuencia)) cur.tipo_frecuencia = r.tipo_frecuencia;
      if (!txt(cur.dias_mes) && txt(r.dias_mes)) cur.dias_mes = r.dias_mes;
    }
  }
  // Para cancelados, copiar días desde fuente si faltan
  for (const r of fuente) {
    const code = codigoDe(r.No);
    const cur = code && byCode.get(code);
    if (!cur) continue;
    if (!txt(cur.dias_cobro) && txt(r.dias_cobro)) cur.dias_cobro = r.dias_cobro;
    if (!txt(cur.dias_mes) && txt(r.dias_mes)) cur.dias_mes = r.dias_mes;
    if (!txt(cur.tipo_frecuencia) && txt(r.tipo_frecuencia)) cur.tipo_frecuencia = r.tipo_frecuencia;
  }
  for (const r of cancelados) {
    const code = codigoDe(r.No);
    if (!code) continue;
    const f = fuente.find((x) => Number(x.No) === Number(r.No));
    if (!byCode.has(code)) {
      byCode.set(code, {
        codigo_cliente: code,
        nombre_completo: r.nombre_completo,
        dias_cobro: f?.dias_cobro || '',
        dias_mes: f?.dias_mes || '',
        tipo_frecuencia: f?.tipo_frecuencia || 'SEMANAL',
        fecha_desembolso: f?.fecha_desembolso || '',
        _origen: 'cancelado',
        _liquidado_previo: true,
        _fecha_cancelacion: txt(r.fecha_cancelacion),
      });
    } else {
      byCode.get(code)._liquidado_previo = true;
      byCode.get(code)._fecha_cancelacion = txt(r.fecha_cancelacion);
    }
  }

  // Saldos base (antes de cobros 17-23) para revalidar cadena
  const saldoBase = new Map();
  for (const [code, row] of byCode) {
    const no = parseInt(code.replace(/^CC-/, ''), 10);
    const p = pagos1718.find((x) => Number(x.No) === no);
    if (p && num(p.saldo_antes) != null) saldoBase.set(code, r2(num(p.saldo_antes)));
    else if (num(row.saldo_pendiente) != null) {
      // carga inicial ya tenía 17-18 aplicados → si hay pago 17-18 en fuente usar antes
      const f = fuente.find((x) => Number(x.No) === no);
      if (f && num(f.saldo_antes_17_18) != null) saldoBase.set(code, r2(num(f.saldo_antes_17_18)));
      else saldoBase.set(code, r2(num(row.saldo_pendiente)));
    }
  }
  // Cancelados_17_18 saldo_antes
  const canc1718 = XLSX.utils.sheet_to_json(fuenteWb.Sheets.Cancelados_17_18 || {}, { defval: '' });
  for (const r of canc1718) {
    const code = codigoDe(r.No);
    if (code && num(r.saldo_antes) != null) saldoBase.set(code, r2(num(r.saldo_antes)));
  }

  // Parse cobros
  const cobros = [];
  for (const r of cobrosRaw) {
    const fecha = serialToISO(r.Timestamp);
    if (!fecha || fecha <= CORTE || fecha > HASTA) continue;
    cobros.push({
      fecha,
      codigo: codigoDe(r['ID del Cliente']),
      id_raw: r['ID del Cliente'],
      nombre: txt(r['Nombre del Cliente']),
      pago: r2(num(r['Pago: '] ?? r['Pago:']) || 0),
      saldo_form: num(r['Saldo: '] ?? r['Saldo:']) == null ? null : r2(num(r['Saldo: '] ?? r['Saldo:'])),
      usuario: txt(r.Usuario),
      obs: txt(r.Observaciones),
    });
  }
  cobros.sort((a, b) => a.fecha.localeCompare(b.fecha) || String(a.codigo).localeCompare(String(b.codigo)));

  /** @type {any[]} */
  const todas = [];
  let seq = 0;
  const push = (row) => {
    seq += 1;
    todas.push({
      n: seq,
      categoria: row.categoria,
      tipo: row.tipo,
      severidad: row.severidad || 'media',
      fecha: row.fecha || '',
      codigo_cliente: row.codigo_cliente || '',
      nombre: row.nombre || '',
      pago: row.pago ?? '',
      saldo_form: row.saldo_form ?? '',
      valor_esperado: row.valor_esperado ?? '',
      diferencia: row.diferencia ?? '',
      dias_cobro: row.dias_cobro || '',
      dia_semana: row.dia_semana || '',
      usuario: row.usuario || '',
      detalle: row.detalle || '',
    });
  };

  // Estado saldo corrido
  const saldoNow = new Map(saldoBase);
  const liquidadoEn = new Map(); // code -> fecha liquidación calc

  for (const c of cobros) {
    const cli = c.codigo ? byCode.get(c.codigo) : null;
    const prestamo = cli ? prestamoFromRow(cli) : null;
    const diaSem = diaCobroDeFecha(c.fecha);

    if (!c.codigo) {
      push({
        categoria: 'DATOS',
        tipo: 'SIN_CODIGO',
        severidad: 'alta',
        fecha: c.fecha,
        nombre: c.nombre,
        pago: c.pago,
        saldo_form: c.saldo_form,
        usuario: c.usuario,
        dia_semana: diaSem,
        detalle: `ID formulario: ${c.id_raw}`,
      });
      continue;
    }

    if (!cli) {
      push({
        categoria: 'DATOS',
        tipo: 'CLIENTE_NO_EN_CARTERA',
        severidad: 'alta',
        fecha: c.fecha,
        codigo_cliente: c.codigo,
        nombre: c.nombre,
        pago: c.pago,
        saldo_form: c.saldo_form,
        usuario: c.usuario,
        dia_semana: diaSem,
        detalle: 'No está en carga inicial ni fuente/cancelados',
      });
    }

    // --- Día de cobro ---
    if (prestamo) {
      const md = motivoDia(c.fecha, prestamo);
      if (!md.ok) {
        const liquida =
          (c.saldo_form != null && c.saldo_form <= TOL) ||
          (saldoNow.has(c.codigo) && saldoNow.get(c.codigo) - c.pago <= TOL);
        push({
          categoria: 'DIA_COBRO',
          tipo: liquida ? 'LIQUIDACION_FUERA_DE_DIA' : md.motivo,
          severidad: liquida ? 'baja' : md.motivo === 'COBRO_EN_FERIADO' ? 'alta' : 'media',
          fecha: c.fecha,
          codigo_cliente: c.codigo,
          nombre: c.nombre || cli?.nombre_completo,
          pago: c.pago,
          saldo_form: c.saldo_form,
          dias_cobro: prestamo.dias_de_cobro.join(', '),
          dia_semana: diaSem,
          usuario: c.usuario,
          detalle: liquida
            ? `${md.detalle} · Parece liquidación/cancelación (saldo form ${c.saldo_form}); puede ser intencional.`
            : md.detalle,
        });
      } else if (md.motivo === 'RECUPERACION_POST_FERIADO') {
        // Informativo: cobro válido por feriado (no es error; va a hoja aparte como nota)
        push({
          categoria: 'DIA_COBRO_OK_FERIADO',
          tipo: 'RECUPERACION_POST_FERIADO_OK',
          severidad: 'info',
          fecha: c.fecha,
          codigo_cliente: c.codigo,
          nombre: c.nombre || cli?.nombre_completo,
          pago: c.pago,
          saldo_form: c.saldo_form,
          dias_cobro: prestamo.dias_de_cobro.join(', '),
          dia_semana: diaSem,
          usuario: c.usuario,
          detalle: md.detalle,
        });
      }
    } else if (cli && !prestamo?.dias_de_cobro?.length) {
      push({
        categoria: 'DIA_COBRO',
        tipo: 'SIN_DIAS_COBRO',
        severidad: 'media',
        fecha: c.fecha,
        codigo_cliente: c.codigo,
        nombre: c.nombre,
        pago: c.pago,
        dia_semana: diaSem,
        usuario: c.usuario,
        detalle: 'Cliente en cartera sin días de cobro definidos; no se pudo validar el día',
      });
    }

    // --- Saldo ---
    const antes = saldoNow.has(c.codigo) ? saldoNow.get(c.codigo) : null;
    if (antes != null) {
      const esperado = r2(Math.max(0, antes - c.pago));
      const yaLiq = liquidadoEn.has(c.codigo) || (cli && cli._liquidado_previo && antes <= TOL);

      if (antes <= TOL && c.pago > TOL) {
        push({
          categoria: 'SALDO',
          tipo: 'COBRO_POST_LIQUIDACION',
          severidad: 'alta',
          fecha: c.fecha,
          codigo_cliente: c.codigo,
          nombre: c.nombre || cli?.nombre_completo,
          pago: c.pago,
          saldo_form: c.saldo_form,
          valor_esperado: 0,
          diferencia: c.pago,
          usuario: c.usuario,
          dia_semana: diaSem,
          detalle: `Ya liquidado${liquidadoEn.has(c.codigo) ? ` el ${liquidadoEn.get(c.codigo)}` : ' (carga previa)'}; form saldo ${c.saldo_form}`,
        });
      } else if (c.saldo_form != null) {
        const diff = r2(c.saldo_form - esperado);
        if (Math.abs(diff) > TOL) {
          const pareceAntes =
            Math.abs(c.saldo_form - antes) <= TOL || Math.abs(diff - c.pago) <= TOL;
          if (!(antes <= TOL && c.pago > TOL)) {
            push({
              categoria: 'SALDO',
              tipo: pareceAntes ? 'SALDO_FORM_ANTES_DE_PAGO' : 'SALDO_NO_CUADRA',
              severidad: pareceAntes ? 'baja' : Math.abs(diff) >= 500 ? 'alta' : 'media',
              fecha: c.fecha,
              codigo_cliente: c.codigo,
              nombre: c.nombre || cli?.nombre_completo,
              pago: c.pago,
              saldo_form: c.saldo_form,
              valor_esperado: esperado,
              diferencia: diff,
              usuario: c.usuario,
              dia_semana: diaSem,
              detalle: pareceAntes
                ? `Form anotó saldo ANTES del cobro (C$ ${c.saldo_form}); tras pago debía ser C$ ${esperado}`
                : `Antes C$ ${antes} − pago C$ ${c.pago} = C$ ${esperado}, form dice C$ ${c.saldo_form}`,
            });
          }
        }
      } else {
        push({
          categoria: 'SALDO',
          tipo: 'SIN_SALDO_FORM',
          severidad: 'baja',
          fecha: c.fecha,
          codigo_cliente: c.codigo,
          nombre: c.nombre,
          pago: c.pago,
          valor_esperado: esperado,
          usuario: c.usuario,
          dia_semana: diaSem,
          detalle: 'Formulario sin columna saldo',
        });
      }

      if (c.pago > antes + TOL && antes > TOL) {
        push({
          categoria: 'SALDO',
          tipo: 'PAGO_MAYOR_QUE_SALDO',
          severidad: 'alta',
          fecha: c.fecha,
          codigo_cliente: c.codigo,
          nombre: c.nombre || cli?.nombre_completo,
          pago: c.pago,
          saldo_form: c.saldo_form,
          valor_esperado: antes,
          diferencia: r2(c.pago - antes),
          usuario: c.usuario,
          dia_semana: diaSem,
          detalle: `Pago C$ ${c.pago} > saldo pendiente C$ ${antes}`,
        });
      }

      const nuevo = esperado;
      saldoNow.set(c.codigo, nuevo);
      if (nuevo <= TOL) {
        liquidadoEn.set(c.codigo, c.fecha);
        saldoNow.set(c.codigo, 0);
      }
    } else {
      push({
        categoria: 'SALDO',
        tipo: 'SIN_SALDO_BASE',
        severidad: 'media',
        fecha: c.fecha,
        codigo_cliente: c.codigo,
        nombre: c.nombre,
        pago: c.pago,
        saldo_form: c.saldo_form,
        usuario: c.usuario,
        dia_semana: diaSem,
        detalle: 'No hay saldo base para validar la cadena',
      });
      if (c.saldo_form != null) saldoNow.set(c.codigo, c.saldo_form);
    }
  }

  // Liquidados calc pero form quedó con saldo
  for (const [code, fechaLiq] of liquidadoEn) {
    const last = [...cobros].reverse().find((c) => c.codigo === code);
    if (last && last.saldo_form != null && last.saldo_form > TOL) {
      // evitar duplicar si ya hay COBRO_POST
      const ya = todas.some(
        (t) => t.codigo_cliente === code && t.tipo === 'LIQUIDADO_PERO_FORM_CON_SALDO'
      );
      if (!ya) {
        push({
          categoria: 'SALDO',
          tipo: 'LIQUIDADO_PERO_FORM_CON_SALDO',
          severidad: 'alta',
          fecha: last.fecha,
          codigo_cliente: code,
          nombre: last.nombre || byCode.get(code)?.nombre_completo,
          pago: last.pago,
          saldo_form: last.saldo_form,
          valor_esperado: 0,
          diferencia: last.saldo_form,
          detalle: `Liquidado el ${fechaLiq} según pagos, pero último saldo form = C$ ${last.saldo_form} (¿crédito nuevo?)`,
        });
      }
    }
  }

  // Incorporar hallazgos de la hoja Inconsistencias del corte (si faltan)
  for (const i of incCorte) {
    const exists = todas.some(
      (t) =>
        t.tipo === i.tipo &&
        t.codigo_cliente === txt(i.codigo_cliente) &&
        String(t.fecha) === String(i.fecha || '') &&
        Number(t.pago || 0) === Number(i.pago || 0)
    );
    if (exists) continue;
    push({
      categoria: i.tipo?.includes('DIA') ? 'DIA_COBRO' : 'SALDO',
      tipo: i.tipo,
      severidad: 'media',
      fecha: i.fecha,
      codigo_cliente: i.codigo_cliente,
      nombre: i.nombre,
      pago: i.pago,
      saldo_form: i.valor_formulario,
      valor_esperado: i.valor_esperado,
      diferencia: i.diferencia,
      detalle: i.detalle,
    });
  }

  // --- Hojas ---
  const errores = todas.filter((t) => t.severidad !== 'info');
  const infoFeriado = todas.filter((t) => t.tipo === 'RECUPERACION_POST_FERIADO_OK');
  const porCat = {};
  const porTipo = {};
  for (const t of errores) {
    porCat[t.categoria] = (porCat[t.categoria] || 0) + 1;
    porTipo[t.tipo] = (porTipo[t.tipo] || 0) + 1;
  }

  const hoja = (rows) =>
    rows.length
      ? XLSX.utils.json_to_sheet(rows)
      : XLSX.utils.aoa_to_sheet([['(sin registros)']]);

  const wb = XLSX.utils.book_new();

  const resumen = [
    {
      concepto: 'archivo_cobros',
      valor: path.basename(COBROS_FILE),
    },
    { concepto: 'periodo', valor: `${CORTE} (corte) → cobros ${HASTA} inclusive` },
    { concepto: 'feriado_sistema', valor: FERIADO },
    { concepto: 'regla_feriado', valor: 'Quien cobraba el 20 puede cobrarse el 21 (recuperación post-feriado) si tenía cuota vencida / día lunes' },
    { concepto: 'total_cobros_form', valor: cobros.length },
    { concepto: 'monto_cobros', valor: r2(cobros.reduce((s, c) => s + c.pago, 0)) },
    { concepto: 'total_inconsistencias_error', valor: errores.length },
    { concepto: 'cobros_ok_por_post_feriado', valor: infoFeriado.length },
    { concepto: 'activos_carga_corte', valor: cargaCorte.length },
    { concepto: 'liquidados_excluidos', valor: excluidos.length },
    ...Object.entries(porCat).map(([k, v]) => ({ concepto: `cat_${k}`, valor: v })),
    ...Object.entries(porTipo).map(([k, v]) => ({ concepto: `tipo_${k}`, valor: v })),
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(resumen), '0_Resumen');

  XLSX.utils.book_append_sheet(
    wb,
    hoja(
      errores.map((e) => ({
        n: e.n,
        categoria: e.categoria,
        tipo: e.tipo,
        severidad: e.severidad,
        fecha: e.fecha,
        dia_semana: e.dia_semana,
        codigo_cliente: e.codigo_cliente,
        nombre: e.nombre,
        pago: e.pago,
        saldo_form: e.saldo_form,
        valor_esperado: e.valor_esperado,
        diferencia: e.diferencia,
        dias_cobro: e.dias_cobro,
        usuario: e.usuario,
        detalle: e.detalle,
      }))
    ),
    '1_Todas_errores'
  );

  XLSX.utils.book_append_sheet(
    wb,
    hoja(errores.filter((e) => e.categoria === 'SALDO')),
    '2_Errores_saldo'
  );

  XLSX.utils.book_append_sheet(
    wb,
    hoja(errores.filter((e) => e.categoria === 'DIA_COBRO')),
    '3_Cobro_fuera_de_dia'
  );

  XLSX.utils.book_append_sheet(
    wb,
    hoja(infoFeriado),
    '4_OK_post_feriado_21'
  );

  XLSX.utils.book_append_sheet(
    wb,
    hoja(
      errores.filter((e) =>
        ['COBRO_POST_LIQUIDACION', 'LIQUIDADO_PERO_FORM_CON_SALDO'].includes(e.tipo)
      )
    ),
    '5_Post_liquidacion'
  );

  XLSX.utils.book_append_sheet(
    wb,
    hoja(errores.filter((e) => e.categoria === 'DATOS')),
    '6_Datos_faltantes'
  );

  XLSX.utils.book_append_sheet(
    wb,
    hoja(
      excluidos.map((e) => ({
        codigo_cliente: e.codigo_cliente,
        nombre: e.nombre,
        monto_pagado_periodo: e.monto_pagado_periodo,
        fecha_cancelacion: e.fecha_cancelacion,
        motivo: e.motivo,
      }))
    ),
    '7_Liquidados_periodo'
  );

  // Detalle cobros con flag día
  const detalleCobros = cobros.map((c) => {
    const cli = c.codigo ? byCode.get(c.codigo) : null;
    const prestamo = cli ? prestamoFromRow(cli) : null;
    const md = prestamo
      ? motivoDia(c.fecha, prestamo)
      : { ok: false, motivo: 'SIN_CLIENTE', detalle: 'Sin datos de frecuencia' };
    return {
      fecha: c.fecha,
      dia_semana: diaCobroDeFecha(c.fecha),
      codigo_cliente: c.codigo,
      nombre: c.nombre,
      pago: c.pago,
      saldo_form: c.saldo_form,
      usuario: c.usuario,
      dias_cobro: prestamo?.dias_de_cobro?.join(', ') || '',
      tocaba_ese_dia: md.ok ? 'SI' : 'NO',
      motivo_dia: md.motivo,
      detalle_dia: md.detalle,
      feriado_20: c.fecha === '2026-07-21' && md.motivo === 'RECUPERACION_POST_FERIADO' ? 'SI' : '',
    };
  });
  XLSX.utils.book_append_sheet(wb, hoja(detalleCobros), '8_Todos_cobros_vs_dia');

  const instr = [
    {
      hoja: '1_Todas_errores',
      nota: 'Todos los errores (sin filas informativas). Severidad: alta / media / baja.',
    },
    {
      hoja: '2_Errores_saldo',
      nota: 'SALDO_NO_CUADRA, SALDO_FORM_ANTES_DE_PAGO, PAGO_MAYOR_QUE_SALDO, etc.',
    },
    {
      hoja: '3_Cobro_fuera_de_dia',
      nota: `Cobros cuyo día no era habitual ni recuperación post-feriado (${FERIADO}→21).`,
    },
    {
      hoja: '4_OK_post_feriado_21',
      nota: 'NO son errores: cobros del 21 válidos porque el cliente cobraba el lunes feriado.',
    },
    {
      hoja: '5_Post_liquidacion',
      nota: 'Clientes ya en 0 que siguen apareciendo en el form con saldo/pago.',
    },
    {
      hoja: '8_Todos_cobros_vs_dia',
      nota: 'Los 196 cobros con bandera tocaba_ese_dia SI/NO.',
    },
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(instr), 'Instrucciones');

  XLSX.writeFile(wb, OUT);
  try {
    XLSX.writeFile(wb, OUT_DL);
  } catch (e) {
    console.warn('Descargas:', e.message);
  }

  const fuera = errores.filter((e) => e.categoria === 'DIA_COBRO');
  const saldo = errores.filter((e) => e.categoria === 'SALDO');
  console.log(
    JSON.stringify(
      {
        out: OUT,
        cobros: cobros.length,
        errores: errores.length,
        por_categoria: porCat,
        por_tipo: porTipo,
        fuera_de_dia: fuera.length,
        errores_saldo: saldo.length,
        ok_post_feriado: infoFeriado.length,
        top_fuera: fuera.slice(0, 12).map((e) => ({
          f: e.fecha,
          c: e.codigo_cliente,
          pago: e.pago,
          dias: e.dias_cobro,
          tipo: e.tipo,
        })),
      },
      null,
      2
    )
  );
}

main();

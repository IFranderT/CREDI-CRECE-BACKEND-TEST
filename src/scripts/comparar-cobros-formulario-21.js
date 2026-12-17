/**
 * Comparación formulario 21-7-26 vs ruta del 21 (lógica actual del sistema).
 *
 * Tocaba el 21 si:
 *  A) tiene cuota con fecha_programada = 21, o
 *  B) día habitual incluye martes, o
 *  C) RECUPERACIÓN POST-FERIADO: cobraba el lunes 20 (feriado) y tiene cuota vencida
 *     (fecha < 21) — sin mover fechas (regla desplegada OTA 1.0.179).
 *
 * Uso: node src/scripts/comparar-cobros-formulario-21.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const XLSX = require('xlsx');
const path = require('path');
const fs = require('fs');
const mysql = require('mysql2/promise');
const { incluyeDiaEnFecha, montoVisitaHoy, esCuotaDiaDesembolso } = require('../utils/diasCobro');
const {
  seleccionarCuotaAgenda,
  montoCobroDelDia,
  pendienteCuota,
} = require('../utils/cuotasCalendario');

const FECHA = '2026-07-21';
const FERIADO = '2026-07-20';
const TOL_MONTO = 2; // C$ tolerancia pago vs cuota
const FILE_IN = path.join(__dirname, '../../../21-7-26.xlsx');
const ORIG_CARTERA = path.join(__dirname, '../../../carteraccreceoriginal.xlsx');
const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
const OUT = path.join(
  __dirname,
  `../../../Comparacion_cobros_21-07-2026_post_feriado_${stamp}.xlsx`
);
const OUT_STABLE = path.join(
  __dirname,
  '../../../Comparacion_cobros_21-07-2026_post_feriado.xlsx'
);
const OUT_DL = path.join(
  process.env.USERPROFILE || '',
  'Downloads',
  'Comparacion_cobros_21-07-2026_post_feriado.xlsx'
);

const DIAS = ['DOMINGO', 'LUNES', 'MARTES', 'MIERCOLES', 'JUEVES', 'VIERNES', 'SABADO'];

function serialToISO(n) {
  if (typeof n !== 'number') return null;
  const d = XLSX.SSF.parse_date_code(n);
  if (!d) return null;
  return `${d.y}-${String(d.m).padStart(2, '0')}-${String(d.d).padStart(2, '0')}`;
}

function fechaISO(valor) {
  if (valor == null || valor === '') return null;
  if (valor instanceof Date && !Number.isNaN(valor.getTime())) {
    const y = valor.getUTCFullYear();
    const m = String(valor.getUTCMonth() + 1).padStart(2, '0');
    const d = String(valor.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  const m = String(valor).match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : null;
}

function num(v) {
  if (v === '' || v == null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function pick(row, ...keys) {
  for (const k of keys) {
    if (row[k] !== undefined && row[k] !== null && String(row[k]).trim() !== '') return row[k];
    for (const rk of Object.keys(row)) {
      if (rk.trim() === k && String(row[rk]).trim() !== '') return row[rk];
    }
  }
  return '';
}

function txtDias(dias) {
  if (dias == null) return '';
  if (typeof dias === 'string') {
    try {
      return txtDias(JSON.parse(dias));
    } catch {
      return dias;
    }
  }
  if (Array.isArray(dias)) return dias.join(', ');
  return String(dias);
}

function clasificarDiaHabitual(dias, periodicidad) {
  const raw =
    typeof dias === 'string'
      ? (() => {
          try {
            return JSON.parse(dias);
          } catch {
            return dias;
          }
        })()
      : dias;
  if (Array.isArray(raw) && raw.length && raw.every((x) => typeof x === 'number' || /^\d+$/.test(String(x)))) {
    return `DIAS_MES: ${raw.join(',')}`;
  }
  return txtDias(raw) || periodicidad || '';
}

function diaSemanaISO(fecha) {
  if (!fecha) return '';
  const [y, m, d] = fecha.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return DIAS[dt.getUTCDay()];
}

function safeWrite(wb, targets) {
  const written = [];
  for (const target of targets) {
    try {
      XLSX.writeFile(wb, target);
      console.log('OK', target);
      written.push(target);
    } catch (e) {
      console.warn('FAIL', target, e.code || e.message);
    }
  }
  if (!written.length) throw new Error('No se pudo escribir el Excel (¿archivo abierto?)');
  return written;
}

/** Pone debia_segun_sistema justo a la derecha de pago_cobrado. */
function filasConPagoAlLado(rows) {
  return (rows || []).map((row) => {
    const r = { ...row };
    const debia =
      r.debia_segun_sistema != null && r.debia_segun_sistema !== ''
        ? r.debia_segun_sistema
        : r.monto_esperado_sistema != null
          ? r.monto_esperado_sistema
          : '';
    delete r.debia_segun_sistema;
    delete r.monto_esperado_sistema;
    const out = {};
    let inserted = false;
    for (const [k, v] of Object.entries(r)) {
      out[k] = v;
      if (k === 'pago_cobrado') {
        out.debia_segun_sistema = debia;
        inserted = true;
      }
    }
    if (!inserted && (debia !== '' || Object.prototype.hasOwnProperty.call(row, 'pago_cobrado'))) {
      // si no hay pago_cobrado, igual exponer el campo al final
      out.debia_segun_sistema = debia;
    }
    return out;
  });
}

/** Motivo de inclusión en ruta del 21 (lógica sistema actual). */
function motivoRuta21(cli, tieneCuota21, tieneVencida) {
  if (tieneCuota21) {
    const habitual = incluyeDiaEnFecha(FECHA, cli.dias_de_cobro, cli.periodicidad);
    return habitual ? 'CUOTA_21_MARTES' : 'CUOTA_21_MOVIDA_FERIADO';
  }
  if (incluyeDiaEnFecha(FECHA, cli.dias_de_cobro, cli.periodicidad)) {
    return 'MARTES_HABITUAL_SIN_CUOTA_EXACTA';
  }
  if (
    tieneVencida &&
    incluyeDiaEnFecha(FERIADO, cli.dias_de_cobro, cli.periodicidad)
  ) {
    return 'RECUPERACION_POST_FERIADO';
  }
  return null;
}

/**
 * Compara pago del formulario con la cuota/visita que el sistema cobraria el 21.
 * saldo_antes_est = saldo_form + pago (si el form reporta saldo despues del cobro).
 */
function evaluarPagoVsCuota(cli, cuotasPrestamo, pago, saldoFormulario) {
  const visita = montoVisitaHoy(cli.cuota_semanal_base, cli.dias_de_cobro);
  const cuota = seleccionarCuotaAgenda(
    cuotasPrestamo || [],
    cli,
    FECHA,
    esCuotaDiaDesembolso,
    montoVisitaHoy
  );
  const esperado = Number(
    Number(montoCobroDelDia(cuota, cli, montoVisitaHoy) || 0).toFixed(2)
  );
  const pendCuota = cuota ? pendienteCuota(cuota) : null;
  const progCuota = cuota ? Number(cuota.monto_programado || 0) : null;
  const fechaCuota = cuota ? fechaISO(cuota.fecha_programada) : '';
  const estadoCuota = cuota?.estado || '';
  const pagoN = Number(Number(pago || 0).toFixed(2));
  const saldoForm =
    saldoFormulario == null || saldoFormulario === ''
      ? null
      : Number(Number(saldoFormulario).toFixed(2));
  const saldoAntesEst =
    saldoForm != null ? Number((saldoForm + pagoN).toFixed(2)) : null;
  const saldoNube = Number(cli.saldo_pendiente || 0);
  const diff = Number((pagoN - esperado).toFixed(2));

  let resultado = 'SIN_ESPERADO';
  let detalle_monto = '';
  if (esperado <= 0.01 && pagoN <= 0.01) {
    resultado = 'SIN_MONTO';
    detalle_monto = 'Sin cuota/visita esperada ni pago';
  } else if (
    saldoForm != null &&
    saldoForm <= TOL_MONTO &&
    saldoAntesEst != null &&
    Math.abs(pagoN - saldoAntesEst) <= TOL_MONTO &&
    pagoN > esperado + TOL_MONTO
  ) {
    // Solo liquidación si dejó saldo ~0 y el pago es mayor a 1 cuota (cerró el crédito)
    resultado = 'LIQUIDACION';
    detalle_monto = `Liquidación: pago C$ ${pagoN} ≈ saldo antes C$ ${saldoAntesEst} (saldo form ~0)`;
  } else if (Math.abs(diff) <= TOL_MONTO) {
    resultado = 'CUADRA_CUOTA';
    detalle_monto = `Pago cuadra con cuota/visita del día (C$ ${esperado})`;
  } else if (pagoN + TOL_MONTO < esperado) {
    resultado = 'PARCIAL';
    detalle_monto = `Pago menor a cuota (faltan C$ ${Number((esperado - pagoN).toFixed(2))})`;
  } else if (pagoN > esperado + TOL_MONTO) {
    let acum = 0;
    let nCubiertas = 0;
    for (const c of (cuotasPrestamo || []).filter((x) =>
      ['Programada', 'Parcial'].includes(x.estado)
    )) {
      const p = pendienteCuota(c);
      if (p <= 0) continue;
      acum = Number((acum + p).toFixed(2));
      nCubiertas += 1;
      if (acum + TOL_MONTO >= pagoN) break;
    }
    if (nCubiertas > 1 && Math.abs(acum - pagoN) <= TOL_MONTO) {
      resultado = 'VARIAS_CUOTAS';
      detalle_monto = `Pago cubre ${nCubiertas} cuotas (FIFO C$ ${acum})`;
    } else if (
      saldoForm != null &&
      saldoForm <= TOL_MONTO &&
      saldoAntesEst != null &&
      pagoN + TOL_MONTO >= saldoAntesEst
    ) {
      resultado = 'LIQUIDACION';
      detalle_monto = `Liquidación: pago ≥ saldo antes (C$ ${saldoAntesEst})`;
    } else {
      resultado = 'MAYOR_QUE_CUOTA';
      detalle_monto = `Pago mayor a 1 cuota (+C$ ${Number((pagoN - esperado).toFixed(2))})`;
    }
  }

  const pct =
    esperado > 0.01 ? Number(((100 * pagoN) / esperado).toFixed(1)) : null;

  return {
    monto_visita_teorica: visita,
    monto_esperado_sistema: esperado,
    diferencia_pago_vs_esperado: diff,
    pct_pago_sobre_cuota: pct,
    pago_corresponde_cuota: resultado === 'CUADRA_CUOTA' ? 'SI' : 'NO',
    resultado_monto: resultado,
    detalle_monto,
    cuota_agenda_fecha: fechaCuota,
    cuota_agenda_estado: estadoCuota,
    cuota_agenda_programado: progCuota,
    cuota_agenda_pendiente: pendCuota,
    saldo_antes_estimado: saldoAntesEst,
    saldo_nube_actual: saldoNube,
  };
}

(async () => {
  if (!fs.existsSync(FILE_IN)) throw new Error(`No está el formulario: ${FILE_IN}`);

  const wbIn = XLSX.readFile(FILE_IN);
  const sheet =
    wbIn.Sheets['Respuestas de formulario 1'] || wbIn.Sheets[wbIn.SheetNames[0]];
  const raw = XLSX.utils.sheet_to_json(sheet, { defval: '', raw: true });

  const formRows = [];
  let fila = 0;
  for (const r of raw) {
    fila += 1;
    const ts = serialToISO(r.Timestamp);
    if (ts && ts !== FECHA) continue;
    const idNum = num(r['ID del Cliente'] ?? r['ID del cliente']);
    formRows.push({
      fila_formulario: fila,
      id_formulario: idNum,
      codigo: idNum != null ? `CC-${idNum}` : '',
      nombre_formulario: String(r['Nombre del Cliente'] || '').trim(),
      pago: num(r['Pago: '] ?? r['Pago:']) || 0,
      saldo_formulario:
        r['Saldo: '] === '' || r['Saldo:'] === '' ? null : num(r['Saldo: '] ?? r['Saldo:']),
      usuario_formulario: String(r.Usuario || '').trim(),
      observaciones: String(r.Observaciones || '').trim(),
    });
  }

  const origByNo = new Map();
  if (fs.existsSync(ORIG_CARTERA)) {
    const owb = XLSX.readFile(ORIG_CARTERA);
    const orows = XLSX.utils.sheet_to_json(
      owb.Sheets['Cartera Credicrece'] || owb.Sheets[owb.SheetNames[0]],
      { defval: '' }
    );
    for (const r of orows) {
      const n = Number(pick(r, 'No'));
      if (!Number.isFinite(n)) continue;
      origByNo.set(n, {
        no: n,
        nombre: String(pick(r, 'nombre_completo') || '').trim(),
        obs: String(pick(r, 'Observaciones') || '').trim(),
      });
    }
  }

  const conn = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: 4000,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    ssl: { rejectUnauthorized: true },
  });

  const [clientes] = await conn.query(
    `SELECT c.id, c.nombre_completo,
            u.email AS cobrador_email, u.nombre_completo AS cobrador_nombre,
            p.id AS prestamo_id, p.dias_de_cobro, p.periodicidad, p.saldo_pendiente,
            p.cuota_semanal_base, p.fecha_desembolso
     FROM Clientes c
     LEFT JOIN Usuarios u ON u.id = c.cobrador_id
     LEFT JOIN Prestamos p ON p.cliente_id = c.id AND LOWER(p.estado)='activo' AND p.deleted_at IS NULL
     WHERE c.deleted_at IS NULL`
  );
  const cliById = new Map(clientes.map((c) => [c.id, c]));
  const maxCC = clientes.reduce((m, c) => {
    const n = parseInt(String(c.id).replace(/^CC-/i, ''), 10);
    return Number.isFinite(n) ? Math.max(m, n) : m;
  }, 0);

  const [allIds] = await conn.query(`SELECT id, nombre_completo, deleted_at FROM Clientes`);
  const anyById = new Map(allIds.map((c) => [c.id, c]));

  // Todas las cuotas pendientes (para comparar pago vs cuota agenda)
  const [cuotasPend] = await conn.query(
    `SELECT cc.id, cc.prestamo_id, cc.fecha_programada, cc.monto_programado, cc.monto_pagado, cc.estado
     FROM Cuotas_Calendario cc
     JOIN Prestamos p ON p.id = cc.prestamo_id AND LOWER(p.estado)='activo' AND p.deleted_at IS NULL
     WHERE cc.deleted_at IS NULL AND cc.estado IN ('Programada','Parcial')
     ORDER BY cc.prestamo_id, cc.fecha_programada ASC, cc.id ASC`
  );
  const cuotasByPrestamo = new Map();
  for (const cc of cuotasPend) {
    if (!cuotasByPrestamo.has(cc.prestamo_id)) cuotasByPrestamo.set(cc.prestamo_id, []);
    cuotasByPrestamo.get(cc.prestamo_id).push(cc);
  }

  // Cuotas exactas del 21
  const [turno] = await conn.query(
    `SELECT cc.id AS cuota_id, cc.estado AS estado_cuota, cc.monto_programado, cc.monto_pagado,
            c.id AS cliente_id, c.nombre_completo,
            p.dias_de_cobro, p.periodicidad, p.saldo_pendiente,
            u.email AS cobrador_email, u.nombre_completo AS cobrador_nombre
     FROM Cuotas_Calendario cc
     JOIN Prestamos p ON p.id = cc.prestamo_id AND LOWER(p.estado)='activo'
     JOIN Clientes c ON c.id = p.cliente_id AND c.deleted_at IS NULL
     LEFT JOIN Usuarios u ON u.id = c.cobrador_id
     WHERE cc.deleted_at IS NULL AND cc.fecha_programada = ?`,
    [FECHA]
  );

  const cuota21ByCli = new Map();
  for (const t of turno) {
    const prog = Number(t.monto_programado || 0);
    const pag = Number(t.monto_pagado || 0);
    cuota21ByCli.set(t.cliente_id, {
      ...t,
      monto_programado: prog,
      monto_pagado_cuota: pag,
      pendiente_cuota: Math.max(0, Number((prog - pag).toFixed(2))),
      saldo_nube: Number(t.saldo_pendiente || 0),
      dias_txt: clasificarDiaHabitual(t.dias_de_cobro, t.periodicidad),
    });
  }

  // Vencidos: pendiente con fecha < 21
  const [vencRows] = await conn.query(
    `SELECT c.id AS cliente_id,
            MIN(cc.fecha_programada) AS min_vencida,
            COUNT(*) AS n_vencidas,
            SUM(GREATEST(0, cc.monto_programado - COALESCE(cc.monto_pagado,0))) AS monto_vencido
     FROM Clientes c
     JOIN Prestamos p ON p.cliente_id = c.id AND LOWER(p.estado)='activo' AND p.deleted_at IS NULL
     JOIN Cuotas_Calendario cc ON cc.prestamo_id = p.id AND cc.deleted_at IS NULL
       AND cc.estado IN ('Programada','Parcial')
       AND cc.fecha_programada < ?
     GROUP BY c.id`,
    [FECHA]
  );
  const vencByCli = new Map(
    vencRows.map((r) => [
      r.cliente_id,
      {
        min_vencida: fechaISO(r.min_vencida),
        n_vencidas: Number(r.n_vencidas || 0),
        monto_vencido: Number(Number(r.monto_vencido || 0).toFixed(2)),
      },
    ])
  );

  const [proxRows] = await conn.query(
    `SELECT c.id AS cliente_id, MIN(cc.fecha_programada) AS prox_fecha
     FROM Clientes c
     JOIN Prestamos p ON p.cliente_id = c.id AND LOWER(p.estado)='activo' AND p.deleted_at IS NULL
     JOIN Cuotas_Calendario cc ON cc.prestamo_id = p.id AND cc.deleted_at IS NULL
       AND cc.estado IN ('Programada','Parcial')
     GROUP BY c.id`
  );
  const proxByCli = new Map(proxRows.map((r) => [r.cliente_id, fechaISO(r.prox_fecha)]));

  // Universo ruta 21 (todos los activos que tocaban)
  const ruta21 = new Map();
  for (const c of clientes) {
    if (!c.prestamo_id) continue;
    const tieneCuota21 = cuota21ByCli.has(c.id);
    const venc = vencByCli.get(c.id);
    const tieneVencida = !!(venc && venc.n_vencidas > 0);
    const motivo = motivoRuta21(c, tieneCuota21, tieneVencida);
    if (!motivo) continue;
    const t = cuota21ByCli.get(c.id);
    ruta21.set(c.id, {
      cliente_id: c.id,
      nombre_completo: c.nombre_completo,
      cobrador: c.cobrador_nombre || c.cobrador_email || '',
      dias_txt: clasificarDiaHabitual(c.dias_de_cobro, c.periodicidad),
      saldo_nube: Number(c.saldo_pendiente || 0),
      motivo_ruta: motivo,
      tiene_cuota_21: tieneCuota21 ? 'SI' : 'NO',
      tiene_vencida: tieneVencida ? 'SI' : 'NO',
      min_vencida: venc?.min_vencida || '',
      n_vencidas: venc?.n_vencidas || 0,
      monto_vencido: venc?.monto_vencido || 0,
      estado_cuota_nube: t?.estado_cuota || '',
      monto_programado_nube: t?.monto_programado ?? null,
      pendiente_cuota_nube: t?.pendiente_cuota ?? (venc?.monto_vencido || null),
      proxima_cuota: proxByCli.get(c.id) || '',
    });
  }

  const hoja1_noExisten = [];
  const hoja2_tocabanCumplidos = [];
  const hoja3_tocabanNoCumplidos = [];
  const hoja4_noTocabanCobrados = [];
  const hoja5_saldos = [];
  const hoja6_pagoVsCuota = [];

  const usadosRuta = new Set();
  const formByCodigo = new Map();

  for (const f of formRows) {
    const cod = f.codigo;
    const idNum = f.id_formulario;
    const cli = cod ? cliById.get(cod) : null;
    const anyCli = cod ? anyById.get(cod) : null;
    const ruta = cod ? ruta21.get(cod) : null;
    const orig = idNum != null ? origByNo.get(idNum) : null;

    if (!cod) {
      hoja1_noExisten.push({
        codigo: '',
        id_formulario: '',
        nombre_formulario: f.nombre_formulario,
        pago_cobrado: f.pago,
        usuario: f.usuario_formulario,
        tipo: 'SIN_CODIGO',
        posible_nuevo: '',
        detalle: 'Formulario sin ID del Cliente',
        observaciones: f.observaciones,
      });
      continue;
    }
    if (!cli && !anyCli) {
      let tipo;
      let posible_nuevo;
      let detalle;
      if (idNum != null && idNum > maxCC) {
        tipo = 'NO_EXISTE_POSIBLE_NUEVO';
        posible_nuevo = 'SI';
        detalle = `No está en nube. Máximo actual CC-${maxCC}.`;
      } else if (orig) {
        tipo = 'NO_EXISTE_ESTABA_EN_ORIGINAL';
        posible_nuevo = 'NO';
        detalle = `No está en nube; sí en original (No ${idNum}: ${orig.nombre}). Excluido/cancelado al importar.`;
      } else {
        tipo = 'NO_EXISTE';
        posible_nuevo = 'REVISAR';
        detalle = `${cod} no existe en nube ni en cartera original.`;
      }
      hoja1_noExisten.push({
        codigo: cod,
        id_formulario: idNum,
        nombre_formulario: f.nombre_formulario,
        nombre_referencia: orig?.nombre || '',
        pago_cobrado: f.pago,
        saldo_formulario: f.saldo_formulario,
        usuario: f.usuario_formulario,
        tipo,
        posible_nuevo,
        max_cc_nube: maxCC,
        en_cartera_original: orig ? `SI (No ${orig.no})` : 'NO',
        detalle,
        observaciones: f.observaciones,
      });
      continue;
    }
    if (!cli && anyCli) {
      hoja1_noExisten.push({
        codigo: cod,
        id_formulario: idNum,
        nombre_formulario: f.nombre_formulario,
        nombre_nube: anyCli.nombre_completo,
        pago_cobrado: f.pago,
        usuario: f.usuario_formulario,
        tipo: 'ELIMINADO_O_INACTIVO',
        posible_nuevo: 'NO',
        detalle: 'Existe en BD pero eliminado/inactivo',
        observaciones: f.observaciones,
      });
      continue;
    }
    if (!cli.prestamo_id) {
      hoja1_noExisten.push({
        codigo: cod,
        id_formulario: idNum,
        nombre_formulario: f.nombre_formulario,
        nombre_nube: cli.nombre_completo,
        pago_cobrado: f.pago,
        usuario: f.usuario_formulario,
        tipo: 'SIN_PRESTAMO_ACTIVO',
        posible_nuevo: 'NO',
        detalle: 'Cliente en nube sin préstamo activo',
        observaciones: f.observaciones,
      });
      continue;
    }

    formByCodigo.set(cod, f);
    const nombre_nube = cli.nombre_completo;
    const cobrador = cli.cobrador_nombre || cli.cobrador_email || '';
    const dia_habitual = clasificarDiaHabitual(cli.dias_de_cobro, cli.periodicidad);
    const saldo_nube = Number(cli.saldo_pendiente || 0);
    const cuotasP = cuotasByPrestamo.get(cli.prestamo_id) || [];
    const evalMonto = evaluarPagoVsCuota(cli, cuotasP, f.pago, f.saldo_formulario);

    const base = {
      codigo: cod,
      nombre_formulario: f.nombre_formulario,
      nombre_nube,
      pago_cobrado: f.pago,
      debia_segun_sistema: evalMonto.monto_esperado_sistema,
      saldo_formulario: f.saldo_formulario,
      saldo_nube,
      cobrador_nube: cobrador,
      dia_habitual_cliente: dia_habitual,
      usuario_formulario: f.usuario_formulario,
      observaciones: f.observaciones,
      diferencia_pago_vs_esperado: evalMonto.diferencia_pago_vs_esperado,
      pct_pago_sobre_cuota: evalMonto.pct_pago_sobre_cuota,
      pago_corresponde_cuota: evalMonto.pago_corresponde_cuota,
      resultado_monto: evalMonto.resultado_monto,
      detalle_monto: evalMonto.detalle_monto,
      cuota_agenda_fecha: evalMonto.cuota_agenda_fecha,
      cuota_agenda_estado: evalMonto.cuota_agenda_estado,
      cuota_agenda_programado: evalMonto.cuota_agenda_programado,
      cuota_agenda_pendiente: evalMonto.cuota_agenda_pendiente,
      monto_visita_teorica: evalMonto.monto_visita_teorica,
      saldo_antes_estimado: evalMonto.saldo_antes_estimado,
    };

    hoja6_pagoVsCuota.push({
      codigo: cod,
      nombre_nube,
      tocaba_ruta_21: ruta ? 'SI' : 'NO',
      motivo_ruta: ruta?.motivo_ruta || 'NO_TOCABA',
      pago_cobrado: f.pago,
      debia_segun_sistema: evalMonto.monto_esperado_sistema,
      diferencia_pago_vs_esperado: evalMonto.diferencia_pago_vs_esperado,
      pct_pago_sobre_cuota: evalMonto.pct_pago_sobre_cuota,
      pago_corresponde_cuota: evalMonto.pago_corresponde_cuota,
      resultado_monto: evalMonto.resultado_monto,
      detalle_monto: evalMonto.detalle_monto,
      cuota_agenda_fecha: evalMonto.cuota_agenda_fecha,
      cuota_agenda_estado: evalMonto.cuota_agenda_estado,
      cuota_agenda_programado: evalMonto.cuota_agenda_programado,
      cuota_agenda_pendiente: evalMonto.cuota_agenda_pendiente,
      monto_visita_teorica: evalMonto.monto_visita_teorica,
      saldo_antes_estimado: evalMonto.saldo_antes_estimado,
      saldo_formulario: f.saldo_formulario,
      saldo_nube,
      dia_habitual_cliente: dia_habitual,
      cobrador_nube: cobrador,
      usuario_formulario: f.usuario_formulario,
    });

    if (ruta) {
      usadosRuta.add(cod);
      const esPost = ruta.motivo_ruta === 'RECUPERACION_POST_FERIADO';
      hoja2_tocabanCumplidos.push({
        ...base,
        cumplimiento: 'CUMPLIDO',
        tocaba_ruta_21: 'SI',
        motivo_ruta: ruta.motivo_ruta,
        es_recuperacion_post_feriado: esPost ? 'SI' : 'NO',
        tiene_cuota_21: ruta.tiene_cuota_21,
        tiene_vencida: ruta.tiene_vencida,
        min_vencida: ruta.min_vencida,
        estado_cuota_nube: ruta.estado_cuota_nube,
        monto_programado_nube: ruta.monto_programado_nube,
        pendiente_cuota_nube: ruta.pendiente_cuota_nube,
        detalle:
          esPost
            ? `Tocaba por recuperación post-feriado (${FERIADO}→${FECHA}, vencido desde ${ruta.min_vencida}) y se cobró`
            : `Tocaba (${ruta.motivo_ruta}) y se cobró en formulario`,
      });
    } else {
      const tocabaFeriadoPorDia = incluyeDiaEnFecha(FERIADO, cli.dias_de_cobro, cli.periodicidad);
      const hab21 = incluyeDiaEnFecha(FECHA, cli.dias_de_cobro, cli.periodicidad);
      const venc = vencByCli.get(cod);
      let subcategoria = 'NO_TOCABA';
      let detalle = `No tocaba el 21. Día habitual: ${dia_habitual || '(vacío)'}; se cobró de todos modos`;
      if (tocabaFeriadoPorDia && !(venc && venc.n_vencidas > 0)) {
        subcategoria = 'LUNES_FERIADO_SIN_VENCIDO';
        detalle =
          `Cobra ${diaSemanaISO(FERIADO)} (feriado), pero sin cuota vencida ni cuota el 21 → con la regla nueva NO entra en ruta. Se cobró igual.`;
      } else if (hab21) {
        subcategoria = 'MARTES_SIN_RUTA_INESPERADO';
        detalle = 'Incluye martes pero no entró en ruta (revisar).';
      }
      hoja4_noTocabanCobrados.push({
        ...base,
        tocaba_ruta_21: 'NO',
        subcategoria,
        feriado_origen: tocabaFeriadoPorDia ? FERIADO : '',
        proxima_cuota_nube: proxByCli.get(cod) || '',
        proxima_cuota_dia: proxByCli.get(cod) ? diaSemanaISO(proxByCli.get(cod)) : '',
        tiene_vencida: venc && venc.n_vencidas > 0 ? 'SI' : 'NO',
        min_vencida: venc?.min_vencida || '',
        incluye_lunes_feriado: tocabaFeriadoPorDia ? 'SI' : 'NO',
        incluye_martes: hab21 ? 'SI' : 'NO',
        detalle,
      });
    }

  // 5) Saldos inconsistentes — también al lado de pago
  if (f.saldo_formulario != null) {
      const suma = Number((f.saldo_formulario + f.pago).toFixed(2));
      const diff = Number((suma - saldo_nube).toFixed(2));
      if (Math.abs(diff) >= 2) {
        hoja5_saldos.push({
          codigo: cod,
          nombre_formulario: f.nombre_formulario,
          nombre_nube,
          pago_cobrado: f.pago,
          debia_segun_sistema: evalMonto.monto_esperado_sistema,
          saldo_formulario: f.saldo_formulario,
          saldo_form_mas_pago: suma,
          saldo_nube,
          diferencia: diff,
          tocaba_ruta_21: ruta ? 'SI' : 'NO',
          motivo_ruta: ruta?.motivo_ruta || '',
          resultado_monto: evalMonto.resultado_monto,
          cobrador_nube: cobrador,
          usuario_formulario: f.usuario_formulario,
          detalle:
            'No cuadra: (saldo form + pago) debería ≈ saldo nube si el cobro aún no está en el sistema',
        });
      }
    }
  }

  for (const [cod, ruta] of ruta21) {
    if (usadosRuta.has(cod)) continue;
    const esPost = ruta.motivo_ruta === 'RECUPERACION_POST_FERIADO';
    const cli = cliById.get(cod);
    const cuotasP = cli ? cuotasByPrestamo.get(cli.prestamo_id) || [] : [];
    const evalEsp = cli
      ? evaluarPagoVsCuota(cli, cuotasP, 0, null)
      : { monto_esperado_sistema: ruta.pendiente_cuota_nube };
    hoja3_tocabanNoCumplidos.push({
      codigo: cod,
      nombre_nube: ruta.nombre_completo,
      pago_cobrado: 0,
      debia_segun_sistema: evalEsp.monto_esperado_sistema,
      cumplimiento: 'NO_CUMPLIDO',
      tocaba_ruta_21: 'SI',
      motivo_ruta: ruta.motivo_ruta,
      es_recuperacion_post_feriado: esPost ? 'SI' : 'NO',
      tiene_cuota_21: ruta.tiene_cuota_21,
      tiene_vencida: ruta.tiene_vencida,
      min_vencida: ruta.min_vencida,
      n_vencidas: ruta.n_vencidas,
      monto_vencido: ruta.monto_vencido,
      dia_habitual_cliente: ruta.dias_txt,
      estado_cuota_nube: ruta.estado_cuota_nube,
      monto_programado_nube: ruta.monto_programado_nube,
      pendiente_cuota_nube: ruta.pendiente_cuota_nube,
      cuota_agenda_fecha: evalEsp.cuota_agenda_fecha || '',
      cuota_agenda_pendiente: evalEsp.cuota_agenda_pendiente ?? null,
      saldo_nube: ruta.saldo_nube,
      cobrador_nube: ruta.cobrador,
      detalle: esPost
        ? `Tocaba por recuperación post-feriado y NO aparece en el formulario`
        : `Tocaba (${ruta.motivo_ruta}) y NO aparece en el formulario`,
    });
  }

  hoja2_tocabanCumplidos.sort((a, b) => String(a.codigo).localeCompare(String(b.codigo)));
  hoja3_tocabanNoCumplidos.sort((a, b) => String(a.codigo).localeCompare(String(b.codigo)));
  hoja4_noTocabanCobrados.sort((a, b) => Number(b.pago_cobrado) - Number(a.pago_cobrado));
  hoja5_saldos.sort((a, b) => Math.abs(b.diferencia) - Math.abs(a.diferencia));
  hoja6_pagoVsCuota.sort((a, b) => {
    const ord = { CUADRA_CUOTA: 0, PARCIAL: 1, VARIAS_CUOTAS: 2, LIQUIDACION: 3, MAYOR_QUE_CUOTA: 4 };
    return (ord[a.resultado_monto] ?? 9) - (ord[b.resultado_monto] ?? 9) || String(a.codigo).localeCompare(String(b.codigo));
  });

  const sum = (rows, key = 'pago_cobrado') =>
    Math.round(rows.reduce((s, r) => s + (Number(r[key]) || 0), 0) * 100) / 100;
  const countMotivo = (rows, motivo) => rows.filter((r) => r.motivo_ruta === motivo).length;
  const countResultado = (rows, res) => rows.filter((r) => r.resultado_monto === res).length;

  const n2 = hoja2_tocabanCumplidos.length;
  const n3 = hoja3_tocabanNoCumplidos.length;
  const n4 = hoja4_noTocabanCobrados.length;
  const nPost2 = hoja2_tocabanCumplidos.filter((r) => r.es_recuperacion_post_feriado === 'SI').length;
  const nPost3 = hoja3_tocabanNoCumplidos.filter((r) => r.es_recuperacion_post_feriado === 'SI').length;
  const nCuadra = countResultado(hoja6_pagoVsCuota, 'CUADRA_CUOTA');
  const nParcial = countResultado(hoja6_pagoVsCuota, 'PARCIAL');
  const nVarias = countResultado(hoja6_pagoVsCuota, 'VARIAS_CUOTAS');
  const nLiq = countResultado(hoja6_pagoVsCuota, 'LIQUIDACION');
  const nMayor = countResultado(hoja6_pagoVsCuota, 'MAYOR_QUE_CUOTA');

  const resumen = [
    {
      concepto: 'Regla aplicada',
      valor:
        'Ruta 21 = cuota el 21 OR martes habitual OR (lunes feriado + cuota vencida). Sin mover fechas.',
    },
    { concepto: 'Fecha analizada', valor: FECHA },
    { concepto: 'Feriado origen', valor: FERIADO },
    { concepto: 'Filas formulario (día)', valor: formRows.length },
    { concepto: 'Clientes en ruta teórica 21', valor: ruta21.size },
    { concepto: '1) Códigos no existen / inválidos', valor: hoja1_noExisten.length },
    { concepto: '2) Tocaban y cumplidos', valor: n2 },
    { concepto: '2) Suma cobrada cumplidos', valor: sum(hoja2_tocabanCumplidos) },
    { concepto: '2) De ellos recuperación post-feriado', valor: nPost2 },
    { concepto: '3) Tocaban y NO cumplidos', valor: n3 },
    {
      concepto: '3) Pendiente programado/vencido no cumplidos',
      valor: sum(hoja3_tocabanNoCumplidos, 'pendiente_cuota_nube'),
    },
    { concepto: '3) De ellos recuperación post-feriado', valor: nPost3 },
    { concepto: '4) No tocaban y sí cobrados', valor: n4 },
    { concepto: '4) Suma cobrada fuera de ruta', valor: sum(hoja4_noTocabanCobrados) },
    {
      concepto: '5) Saldos inconsistentes',
      valor: hoja5_saldos.filter((r) => r.codigo).length,
    },
    {
      concepto: 'Ruta: CUOTA_21_MARTES',
      valor: [...ruta21.values()].filter((r) => r.motivo_ruta === 'CUOTA_21_MARTES').length,
    },
    {
      concepto: 'Ruta: CUOTA_21_MOVIDA_FERIADO',
      valor: [...ruta21.values()].filter((r) => r.motivo_ruta === 'CUOTA_21_MOVIDA_FERIADO').length,
    },
    {
      concepto: 'Ruta: MARTES_HABITUAL_SIN_CUOTA_EXACTA',
      valor: [...ruta21.values()].filter((r) => r.motivo_ruta === 'MARTES_HABITUAL_SIN_CUOTA_EXACTA')
        .length,
    },
    {
      concepto: 'Ruta: RECUPERACION_POST_FERIADO',
      valor: [...ruta21.values()].filter((r) => r.motivo_ruta === 'RECUPERACION_POST_FERIADO').length,
    },
    {
      concepto: 'Cumplidos por motivo CUOTA_21_MARTES',
      valor: countMotivo(hoja2_tocabanCumplidos, 'CUOTA_21_MARTES'),
    },
    {
      concepto: 'Cumplidos por motivo CUOTA_21_MOVIDA_FERIADO',
      valor: countMotivo(hoja2_tocabanCumplidos, 'CUOTA_21_MOVIDA_FERIADO'),
    },
    {
      concepto: 'Cumplidos por motivo MARTES_HABITUAL_SIN_CUOTA_EXACTA',
      valor: countMotivo(hoja2_tocabanCumplidos, 'MARTES_HABITUAL_SIN_CUOTA_EXACTA'),
    },
    {
      concepto: 'Cumplidos por motivo RECUPERACION_POST_FERIADO',
      valor: countMotivo(hoja2_tocabanCumplidos, 'RECUPERACION_POST_FERIADO'),
    },
    {
      concepto: '6) Pagos que CUADRAN con cuota/visita',
      valor: nCuadra,
    },
    { concepto: '6) Pagos PARCIALES', valor: nParcial },
    { concepto: '6) Pagos VARIAS_CUOTAS', valor: nVarias },
    { concepto: '6) Pagos LIQUIDACION', valor: nLiq },
    { concepto: '6) Pagos MAYOR_QUE_CUOTA', valor: nMayor },
    {
      concepto: '6) % cuadre exacto (sobre form en nube)',
      valor: hoja6_pagoVsCuota.length
        ? `${((100 * nCuadra) / hoja6_pagoVsCuota.length).toFixed(1)}%`
        : '0%',
    },
  ];

  hoja1_noExisten.unshift({
    codigo: 'RESUMEN',
    tipo: 'INFO',
    detalle: `${Math.max(0, hoja1_noExisten.length)} código(s) que no existen / inválidos. Max CC nube=${maxCC}.`,
    pago_cobrado: sum(hoja1_noExisten),
    posible_nuevo: '',
    max_cc_nube: maxCC,
  });

  hoja2_tocabanCumplidos.unshift({
    codigo: 'RESUMEN',
    cumplimiento: 'INFO',
    detalle: `${n2} tocaban y se cumplieron. Suma: ${sum(hoja2_tocabanCumplidos)}. Post-feriado: ${nPost2}. Cuadran cuota: ${
      hoja2_tocabanCumplidos.filter((r) => r.resultado_monto === 'CUADRA_CUOTA').length
    }.`,
    pago_cobrado: sum(hoja2_tocabanCumplidos),
    tocaba_ruta_21: 'SI',
  });

  hoja3_tocabanNoCumplidos.unshift({
    codigo: 'RESUMEN',
    cumplimiento: 'INFO',
    detalle: `${n3} tocaban y NO se cumplieron. Pendiente: ${sum(
      hoja3_tocabanNoCumplidos,
      'pendiente_cuota_nube'
    )}. Post-feriado faltantes: ${nPost3}.`,
    pago_cobrado: 0,
    pendiente_cuota_nube: sum(hoja3_tocabanNoCumplidos, 'pendiente_cuota_nube'),
    tocaba_ruta_21: 'SI',
  });

  hoja4_noTocabanCobrados.unshift({
    codigo: 'RESUMEN',
    detalle: `${n4} no tocaban en ruta 21 y sí se cobraron. Suma: ${sum(hoja4_noTocabanCobrados)}. Cuadran cuota: ${
      hoja4_noTocabanCobrados.filter((r) => r.resultado_monto === 'CUADRA_CUOTA').length
    }.`,
    pago_cobrado: sum(hoja4_noTocabanCobrados),
    tocaba_ruta_21: 'NO',
    subcategoria: 'INFO',
  });

  hoja6_pagoVsCuota.unshift({
    codigo: 'RESUMEN',
    detalle_monto: `De ${hoja6_pagoVsCuota.length} cobros en nube: CUADRA=${nCuadra}, PARCIAL=${nParcial}, VARIAS=${nVarias}, LIQ=${nLiq}, MAYOR=${nMayor}. Tol ±C$ ${TOL_MONTO}.`,
    pago_cobrado: sum(hoja6_pagoVsCuota),
    debia_segun_sistema: '',
    resultado_monto: 'INFO',
    pago_corresponde_cuota: '',
  });

  if (!hoja5_saldos.length) {
    hoja5_saldos.push({
      codigo: '',
      detalle: 'No hay inconsistencias de saldo (|saldo_form+pago - saldo_nube| < 2).',
      diferencia: 0,
    });
  } else {
    hoja5_saldos.unshift({
      codigo: 'RESUMEN',
      detalle: `${hoja5_saldos.length} inconsistencia(s) de saldo.`,
      diferencia: '',
    });
  }

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(resumen), '0_Resumen');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(hoja1_noExisten), '1_No_existen_nube');
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(filasConPagoAlLado(hoja2_tocabanCumplidos)),
    '2_Tocaban_cumplidos'
  );
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(filasConPagoAlLado(hoja3_tocabanNoCumplidos)),
    '3_Tocaban_NO_cumplidos'
  );
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(filasConPagoAlLado(hoja4_noTocabanCobrados)),
    '4_No_tocaban_cobrados'
  );
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(filasConPagoAlLado(hoja5_saldos)),
    '5_Saldos_inconsistentes'
  );
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(filasConPagoAlLado(hoja6_pagoVsCuota)),
    '6_Pago_vs_cuota'
  );

  const written = safeWrite(wb, [OUT, OUT_STABLE, OUT_DL]);

  console.log(
    JSON.stringify(
      {
        written,
        conteos: {
          form_filas: formRows.length,
          ruta_teorica_21: ruta21.size,
          no_existen: hoja1_noExisten.filter((r) => r.codigo !== 'RESUMEN').length,
          tocaban_cumplidos: n2,
          suma_cumplidos: sum(hoja2_tocabanCumplidos.filter((r) => r.codigo !== 'RESUMEN')),
          post_feriado_cumplidos: nPost2,
          tocaban_no_cumplidos: n3,
          post_feriado_no_cumplidos: nPost3,
          no_tocaban_cobrados: n4,
          suma_no_tocaban: sum(hoja4_noTocabanCobrados.filter((r) => r.codigo !== 'RESUMEN')),
          saldos_inconsistentes: hoja5_saldos.filter((r) => r.codigo && r.codigo !== 'RESUMEN').length,
          pago_vs_cuota: {
            evaluados: hoja6_pagoVsCuota.filter((r) => r.codigo !== 'RESUMEN').length,
            CUADRA_CUOTA: nCuadra,
            PARCIAL: nParcial,
            VARIAS_CUOTAS: nVarias,
            LIQUIDACION: nLiq,
            MAYOR_QUE_CUOTA: nMayor,
          },
          ruta_por_motivo: {
            CUOTA_21_MARTES: [...ruta21.values()].filter((r) => r.motivo_ruta === 'CUOTA_21_MARTES')
              .length,
            CUOTA_21_MOVIDA_FERIADO: [...ruta21.values()].filter(
              (r) => r.motivo_ruta === 'CUOTA_21_MOVIDA_FERIADO'
            ).length,
            MARTES_HABITUAL_SIN_CUOTA_EXACTA: [...ruta21.values()].filter(
              (r) => r.motivo_ruta === 'MARTES_HABITUAL_SIN_CUOTA_EXACTA'
            ).length,
            RECUPERACION_POST_FERIADO: [...ruta21.values()].filter(
              (r) => r.motivo_ruta === 'RECUPERACION_POST_FERIADO'
            ).length,
          },
        },
      },
      null,
      2
    )
  );

  await conn.end();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

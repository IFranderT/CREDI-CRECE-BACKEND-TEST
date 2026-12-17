/**
 * Genera CSV de 200 clientes para carga masiva.
 * ~20 vencidos (plazo cumplido con saldo), resto al día.
 *
 * Uso: node src/scripts/generar-carga-200-demo.js
 * Salida: backend/output/carga_masiva_200.csv
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env.nuevo') });
const fs = require('fs');
const path = require('path');
const XLSX = require('xlsx');
const { query, pool } = require('../config/db');
const { hoyISO } = require('../utils/zonaHoraria');
const {
  calcularCuotaYDistribucion,
  fechaVencimientoCredito,
} = require('../utils/finanzasNube');

const HOY = hoyISO();
const TOTAL = 200;
const VENCIDOS = 18;

const NOMBRES = [
  ['Maria', 'Elena', 'Lopez', 'Ruiz'],
  ['Juan', 'Carlos', 'Perez', 'Garcia'],
  ['Ana', 'Solis', 'Beatriz', 'Martinez'],
  ['Pedro', 'Antonio', 'Rivas', 'Castillo'],
  ['Luz', 'Marina', 'Flores', 'Herrera'],
  ['Oscar', 'Daniel', 'Mejia', 'Torres'],
  ['Rosa', 'Isabel', 'Vargas', 'Jimenez'],
  ['Felix', 'Eduardo', 'Mendoza', 'Ortega'],
  ['Carmen', 'Lucia', 'Zelaya', 'Chavez'],
  ['Jose', 'Luis', 'Baltodano', 'Suarez'],
  ['Patricia', 'Alejandra', 'Corea', 'Navarro'],
  ['Miguel', 'Angel', 'Jarquin', 'Pineda'],
  ['Sandra', 'Patricia', 'Urbina', 'Ramos'],
  ['Francisco', 'Javier', 'Tellez', 'Morales'],
  ['Glenda', 'Marisol', 'Blandon', 'Cruz'],
  ['Walter', 'Jose', 'Guido', 'Espinoza'],
  ['Yolanda', 'Cristina', 'Duarte', 'Reyes'],
  ['Marvin', 'Antonio', 'Gutierrez', 'Silva'],
  ['Xiomara', 'Josefina', 'Centeno', 'Aguilar'],
  ['Boris', 'Ivan', 'Montenegro', 'Delgado'],
];

const BARRIOS = [
  'Barrio Central, Esteli',
  'Reparto San Jose, Esteli',
  'Comarca El Jicaral, Esteli',
  'Colonia 15 de Septiembre',
  'Barrio Oscar Danilo Rosales',
  'Reparto La Sultana',
  'Colonia San Martin',
  'Barrio La Trinidad',
];

const ACTIVIDADES = ['Pulperia', 'Venta de ropa', 'Comida', 'Ferreteria', 'Taxi', 'Agricultura', 'Costura'];

const DIAS_OPCIONES = [
  'LUNES,MIERCOLES,VIERNES',
  'MARTES,JUEVES,SABADO',
  'LUNES,MARTES,VIERNES',
];

function addDays(iso, days) {
  const d = new Date(`${iso}T12:00:00`);
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

function cedulaNic(i) {
  const base = String(1000000000000 + i).slice(0, 13);
  const letras = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  return `${base}${letras[i % letras.length]}`;
}

function nombreCompleto(p) {
  return [p[0], p[1], p[2], p[3]].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
}

function escCsv(v) {
  if (v == null || v === '') return '';
  const s = String(v);
  return s.includes(',') || s.includes('"') ? `"${s.replace(/"/g, '""')}"` : s;
}

const NOMBRES_POOL = (() => {
  const PRIMEROS = [
    'Maria', 'Jose', 'Ana', 'Carlos', 'Lucia', 'Pedro', 'Rosa', 'Oscar', 'Carmen', 'Luis',
    'Patricia', 'Miguel', 'Sandra', 'Francisco', 'Glenda', 'Walter', 'Yolanda', 'Marvin', 'Xiomara', 'Boris',
    'Norma', 'Ricardo', 'Silvia', 'Ernesto', 'Adela', 'Hector', 'Olga', 'Sergio', 'Irma', 'Alfredo',
    'Edgar', 'Paula', 'Gilberto', 'Moises', 'Teresa', 'Abel', 'Danilo', 'Elmer', 'Noel', 'Karla',
    'Domingo', 'Flor', 'Cesar', 'Darwin', 'Efrain', 'Israel', 'Maximo', 'Wilmer', 'Samuel', 'Ulises',
  ];
  const SEGUNDOS = [
    'Elena', 'Alberto', 'Beatriz', 'Daniel', 'Marina', 'Antonio', 'Isabel', 'Javier', 'Marisol', 'Josefina',
    'Alejandra', 'Angel', 'Cristina', 'Eduardo', 'Reyna', 'Raul', 'Victor', 'Griselda', 'Yadira', 'Marlen',
    'Susana', 'Araceli', 'Mercedes', 'Ligia', 'Vanessa', 'Evelyn', 'Gloria', 'Ingrid', 'Julissa', 'Maribel',
  ];
  const APELLIDOS1 = [
    'Lopez', 'Garcia', 'Martinez', 'Rivas', 'Mejia', 'Torres', 'Zelaya', 'Baltodano', 'Corea', 'Jarquin',
    'Urbina', 'Tellez', 'Blandon', 'Guido', 'Duarte', 'Gutierrez', 'Centeno', 'Montenegro', 'Flores', 'Herrera',
    'Castillo', 'Navarro', 'Chavez', 'Morales', 'Ortega', 'Pineda', 'Ramos', 'Cruz', 'Reyes', 'Silva',
  ];
  const APELLIDOS2 = [
    'Ruiz', 'Herrera', 'Castillo', 'Navarro', 'Chavez', 'Morales', 'Ortega', 'Pineda', 'Ramos', 'Cruz',
    'Reyes', 'Silva', 'Aguilar', 'Delgado', 'Vargas', 'Jimenez', 'Mendoza', 'Suarez', 'Espinoza', 'Perez',
    'Rodriguez', 'Gonzalez', 'Ramirez', 'Sanchez', 'Diaz', 'Romero', 'Alvarez', 'Medina', 'Cordero', 'Benavides',
  ];
  const pool = [];
  const seen = new Set();
  for (let i = 0; pool.length < TOTAL; i += 1) {
    const a = i % PRIMEROS.length;
    const b = Math.floor(i / PRIMEROS.length) % SEGUNDOS.length;
    const c =
      Math.floor(i / (PRIMEROS.length * SEGUNDOS.length)) % APELLIDOS1.length;
    const d =
      Math.floor(i / (PRIMEROS.length * SEGUNDOS.length * APELLIDOS1.length)) %
      APELLIDOS2.length;
    const p = [PRIMEROS[a], SEGUNDOS[b], APELLIDOS1[c], APELLIDOS2[d]];
    const nc = nombreCompleto(p);
    if (seen.has(nc)) continue;
    seen.add(nc);
    pool.push(p);
  }
  for (let i = pool.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool;
})();

function filaCliente(i, cobradorEmail, perfil) {
  const p = NOMBRES_POOL[i] || NOMBRES[i % NOMBRES.length];
  const idx = i + 1;
  const monto = [3000, 4000, 5000, 6000, 8000, 10000, 12000, 15000][i % 8];
  const plazo = perfil.vencido ? [12, 14, 16, 18][i % 4] : [16, 20, 24, 28, 32][i % 5];
  const dias = DIAS_OPCIONES[i % DIAS_OPCIONES.length];
  const diasArr = dias.split(',');
  const fin = calcularCuotaYDistribucion(monto, plazo, diasArr, 0.1);
  const total = fin.montoTotalPagar;

  let fecha_desembolso;
  let saldo_pendiente;

  if (perfil.vencido) {
    fecha_desembolso = addDays(HOY, -(plazo * 7 + 21 + (i % 14)));
    const pctRestante = 0.42 + (i % 5) * 0.06;
    saldo_pendiente = Number((total * pctRestante).toFixed(2));
  } else {
    fecha_desembolso = addDays(HOY, -(14 + (i % 50)));
    const pctRestante = 0.55 + (i % 8) * 0.04;
    saldo_pendiente = Number((total * Math.min(0.92, pctRestante)).toFixed(2));
    let venc = fechaVencimientoCredito(fecha_desembolso, plazo, diasArr);
    let guard = 0;
    while (venc && venc < HOY && guard < 80) {
      fecha_desembolso = addDays(fecha_desembolso, 7);
      venc = fechaVencimientoCredito(fecha_desembolso, plazo, diasArr);
      guard += 1;
    }
  }

  const monto_pagado_historico = Number((total - saldo_pendiente).toFixed(2));
  const fecha_ultimo_abono = addDays(HOY, -(3 + (i % 12)));
  const venc = fechaVencimientoCredito(fecha_desembolso, plazo, diasArr);

  return {
    cedula: cedulaNic(1000 + idx),
    primer_nombre: p[0],
    primer_apellido: p[2],
    segundo_nombre: p[1] !== p[0] ? p[1] : '',
    segundo_apellido: p[3] !== p[2] ? p[3] : '',
    nombre_completo: nombreCompleto(p),
    telefono: `8888${String(1000 + idx).slice(-4)}`,
    direccion: BARRIOS[i % BARRIOS.length],
    actividad_economica: ACTIVIDADES[i % ACTIVIDADES.length],
    cobrador_email: cobradorEmail,
    monto_desembolsado: monto,
    plazo_semanas: plazo,
    tasa_mensual: 10,
    dias_cobro: dias,
    fecha_desembolso,
    saldo_pendiente,
    monto_pagado_historico,
    fecha_ultimo_abono,
    semanas_pagadas: '',
    latitud: (13.09 + (i % 20) * 0.001).toFixed(4),
    longitud: (-86.35 - (i % 15) * 0.001).toFixed(4),
    orden_visita: (i % 25) + 1,
    _vencido: venc && venc < HOY,
    _fecha_vencimiento: venc,
  };
}

async function main() {
  let cobradores = await query(
    `SELECT u.id, u.email, u.nombre_completo FROM Usuarios u
     JOIN Roles r ON u.rol_id = r.id WHERE r.nombre = 'COBRADOR' AND u.activo = 1 AND u.deleted_at IS NULL`
  );
  if (!cobradores.length) {
    cobradores = [{ email: 'cobrador1@nica.com', nombre_completo: 'Cobrador 1' }];
    console.warn('⚠️  Sin cobradores en BD — use emails reales antes de importar.');
  }

  const columnas = [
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

  const filas = [];
  for (let i = 0; i < TOTAL; i += 1) {
    const cob = cobradores[i % cobradores.length].email;
    const vencido = i < VENCIDOS;
    filas.push(filaCliente(i, cob, { vencido }));
  }

  const vencidosCount = filas.filter((f) => f._vencido).length;
  const lines = [columnas.join(',')];
  for (const f of filas) {
    lines.push(columnas.map((c) => escCsv(f[c])).join(','));
  }

  const outDir = path.join(__dirname, '../../output');
  fs.mkdirSync(outDir, { recursive: true });
  const csvName = `carga_masiva_200_${HOY}.csv`;
  const xlsxName = `CrediCrece_carga_masiva_FINAL_${HOY}.xlsx`;
  const outPath = path.join(outDir, csvName);
  const rootCsv = path.join(__dirname, '../../../', csvName);
  const rootXlsx = path.join(__dirname, '../../../', xlsxName);
  const outXlsx = path.join(outDir, xlsxName);
  fs.writeFileSync(outPath, `\uFEFF${lines.join('\r\n')}`, 'utf8');
  fs.writeFileSync(rootCsv, `\uFEFF${lines.join('\r\n')}`, 'utf8');

  const filasExcel = filas.map((f) => {
    const row = {};
    for (const c of columnas) row[c] = f[c] ?? '';
    return row;
  });
  const INSTRUCCIONES_COLUMNAS = [
    {
      columna: 'cedula',
      obligatorio: 'SÍ',
      formato: '14 caracteres: 13 dígitos + 1 letra mayúscula (ej. 0011208760015A). Sin guiones.',
      logica: 'Identificador único del cliente. Si ya existe con préstamo Activo, la fila se rechaza. Se normaliza automáticamente (quita guiones y espacios).',
    },
    {
      columna: 'primer_nombre',
      obligatorio: 'Condicional',
      formato: 'Texto libre.',
      logica: 'Obligatorio si no hay nombre_completo. Junto con primer_apellido forma el nombre si nombre_completo está vacío.',
    },
    {
      columna: 'primer_apellido',
      obligatorio: 'Condicional',
      formato: 'Texto libre.',
      logica: 'Igual que primer_nombre. Puede dejarse vacío si nombre_completo está completo.',
    },
    {
      columna: 'segundo_nombre',
      obligatorio: 'NO',
      formato: 'Texto libre.',
      logica: 'Opcional. Mejora el nombre en recibos y ruta.',
    },
    {
      columna: 'segundo_apellido',
      obligatorio: 'NO',
      formato: 'Texto libre.',
      logica: 'Opcional.',
    },
    {
      columna: 'nombre_completo',
      obligatorio: 'Condicional',
      formato: 'Texto libre.',
      logica: 'Obligatorio si faltan primer_nombre y primer_apellido. Es el nombre que ve el cobrador en la ruta.',
    },
    {
      columna: 'telefono',
      obligatorio: 'NO',
      formato: 'Ej. 88881234',
      logica: 'Solo informativo. No afecta cuotas ni saldo.',
    },
    {
      columna: 'direccion',
      obligatorio: 'NO',
      formato: 'Texto libre. Si tiene comas, el CSV la encierra entre comillas.',
      logica: 'Ubicación del cliente en ruta y ficha.',
    },
    {
      columna: 'actividad_economica',
      obligatorio: 'NO',
      formato: 'Ej. Pulperia, Comida, Taxi',
      logica: 'Solo informativo.',
    },
    {
      columna: 'cobrador_email',
      obligatorio: 'SÍ',
      formato: 'Email exacto del cobrador (ver hoja Cobradores).',
      logica: 'Debe coincidir con un usuario COBRADOR activo en la app. Asigna al cliente a la ruta de ese cobrador. NO use cobrador1 ni EJEMPLO@borrar.com.',
    },
    {
      columna: 'monto_desembolsado',
      obligatorio: 'SÍ',
      formato: 'Número positivo en córdobas (ej. 5000). Sin C$ ni comas.',
      logica: 'Capital original del préstamo. Base para calcular interés y cuotas. Alias aceptados: monto, capital.',
    },
    {
      columna: 'plazo_semanas',
      obligatorio: 'SÍ',
      formato: 'Entero 1–520 (ej. 16 = 16 semanas).',
      logica: 'Duración del plan. Define cuántas semanas de agenda se generan. Alias: plazo.',
    },
    {
      columna: 'tasa_mensual',
      obligatorio: 'NO (defecto 10)',
      formato: '10 o 10% = 10% por mes.',
      logica: 'Tasa de interés mensual. El sistema calcula: tasa_aplicada = tasa_mensual × (plazo_semanas ÷ 4). Ej. 16 semanas = 4 meses → 10% × 4 = 40% sobre el capital.',
    },
    {
      columna: 'dias_cobro',
      obligatorio: 'NO (defecto LUNES)',
      formato: 'LUNES,MIERCOLES,VIERNES o abreviado L,M,V',
      logica: 'Días de la semana en que el cobrador visita. Cada día genera una cuota en la agenda. Más días = cuota por visita más baja. Alias: dias_de_cobro, dias.',
    },
    {
      columna: 'fecha_desembolso',
      obligatorio: 'SÍ',
      formato: 'YYYY-MM-DD (ej. 2025-11-15). Acepta serial de Excel.',
      logica: 'Fecha de inicio del crédito. Desde aquí se arma el calendario de cuotas (se salta el día del desembolso). Puede ser pasada. Alias: fecha_inicio.',
    },
    {
      columna: 'saldo_pendiente',
      obligatorio: 'SÍ (fuente principal)',
      formato: 'Número en córdobas (ej. 4200.50).',
      logica: 'Lo que el cliente DEBE HOY. Es la verdad del saldo. Debe cumplir: saldo_pendiente + monto_pagado_historico ≈ monto_total_pagar (±C$0.02). Alias: saldo.',
    },
    {
      columna: 'monto_pagado_historico',
      obligatorio: 'Recomendado',
      formato: 'Número en córdobas.',
      logica: 'Total abonado ANTES de usar la app. Si lo pone, el sistema registra un Pago histórico y marca cuotas como Pagada/Parcial en orden FIFO (las más antiguas primero). Fórmula: monto_total_pagar − saldo_pendiente. Si vacío, se calcula solo.',
    },
    {
      columna: 'fecha_ultimo_abono',
      obligatorio: 'NO',
      formato: 'YYYY-MM-DD',
      logica: 'Fecha del pago histórico en tabla Pagos. Si vacía, usa fecha_desembolso. Alias: fecha_ultimo_pago, ultimo_abono.',
    },
    {
      columna: 'semanas_pagadas',
      obligatorio: 'NO — dejar vacío',
      formato: 'Entero o vacío.',
      logica: 'SOLO REFERENCIA para validar. El importador NO marca cuotas por este campo. Use saldo_pendiente + monto_pagado_historico. Si no cuadra con el saldo, verá advertencia.',
    },
    {
      columna: 'latitud',
      obligatorio: 'NO',
      formato: 'Decimal (ej. 13.0917)',
      logica: 'Coordenada GPS para mapa de ruta. Vacío = sin pin.',
    },
    {
      columna: 'longitud',
      obligatorio: 'NO',
      formato: 'Decimal (ej. -86.3542)',
      logica: 'Coordenada GPS. Vacío = sin pin.',
    },
    {
      columna: 'orden_visita',
      obligatorio: 'NO',
      formato: 'Entero 1, 2, 3…',
      logica: 'Orden en la ruta del cobrador. Si vacío, se asigna automáticamente al final. Alias: orden_ruta.',
    },
  ];

  const LOGICA_CUOTAS = [
    {
      tema: '1. Qué NO va en el CSV',
      detalle:
        'No importe cuotas una por una. El sistema GENERA automáticamente todas las visitas en Cuotas_Calendario a partir de monto, plazo, tasa, días de cobro y fecha_desembolso.',
    },
    {
      tema: '2. Cálculo del total a pagar',
      detalle:
        'monto_total = capital + capital × (tasa_mensual/100 × plazo_semanas/4). Ej: C$5000, 16 sem, 10%/mes → interés 40% → total C$7000.',
    },
    {
      tema: '3. Cuota semanal y por visita',
      detalle:
        'cuota_semanal = monto_total ÷ plazo_semanas. cuota_por_visita = cuota_semanal ÷ cantidad_días_cobro. Ej: C$7000/16 = C$437.50/semana; L-M-V → C$145.83 por visita.',
    },
    {
      tema: '4. Generación de agenda',
      detalle:
        'Por cada semana del plazo, crea una fila por cada día de cobro (L, M, V…). NO crea visita el día del desembolso. Todas empiezan estado Programada, monto_pagado=0.',
    },
    {
      tema: '5. Aplicación del pago histórico',
      detalle:
        'Si monto_pagado_historico > 0: inserta 1 Pago y aplica FIFO sobre cuotas Programada/Parcial (más antiguas primero). Cuota completa → Pagada; parcial → Parcial con saldo restante en esa visita.',
    },
    {
      tema: '6. Cuota del día en la ruta',
      detalle:
        'En cobro diario, el sistema elige la cuota más antigua con fecha_programada ≤ hoy y saldo pendiente. Ignora residuos fantasma menores a C$1.',
    },
    {
      tema: '7. Préstamo VENCIDO (badge en app)',
      detalle:
        'NO hay columna vencido. Un crédito está vencido cuando: fecha de la ÚLTIMA visita del calendario < HOY y saldo_pendiente > 0. Para cargar vencidos: ponga fecha_desembolso suficientemente atrás y saldo > 0.',
    },
    {
      tema: '8. Ejemplo vencido en este archivo',
      detalle:
        `Las primeras ${VENCIDOS} filas son vencidas de prueba: desembolso hace más de plazo×7 días, con saldo ~42–66% del total. El resto está al día (fecha ajustada para no vencer).`,
    },
    {
      tema: '9. Regla de cuadre obligatorio',
      detalle:
        'saldo_pendiente + monto_pagado_historico debe igualar monto_total_pagar (tolerancia C$0.02). Si no cuadra, la validación marca error antes de importar.',
    },
    {
      tema: '10. Después de importar',
      detalle:
        'Cierre la app y sincronice. En Admin → Integridad puede auditar saldos. Script servidor: auditar-cuotas-cartera.js para detectar residuos parciales.',
    },
  ];

  const PASO_A_PASO = [
    { paso: 1, accion: 'Limpiar cartera (opcional)', detalle: 'CONFIRM_LIMPIAR_CARTERA=yes node limpiar-cartera-pre-carga.js — borra clientes/préstamos, conserva cobradores.' },
    { paso: 2, accion: 'Revisar hoja Cobradores', detalle: 'Use emails exactos de esa hoja en cobrador_email. Cada fila = 1 préstamo activo por cliente.' },
    { paso: 3, accion: 'Validar antes de importar', detalle: 'Admin → Carga masiva → elegir este Excel/CSV → Validar. Corrija errores de cuadre o cédula.' },
    { paso: 4, accion: 'Importar cartera', detalle: 'Máx. 500 filas por lote. Este archivo tiene 200. No marque optimizar rutas si ya tiene orden_visita.' },
    { paso: 5, accion: 'Importar garantías (opcional)', detalle: 'Segundo paso con plantilla de garantías si aplica.' },
    { paso: 6, accion: 'Verificar en ruta', detalle: 'Cobrador sincroniza. Revise montos de visita, badge Vencido y que no aparezcan residuos de centavos.' },
  ];

  const nombresUnicos = new Set(filas.map((f) => f.nombre_completo)).size;

  const RESUMEN = [
    { metrica: 'Fecha de corte', valor: HOY },
    { metrica: 'Total filas cartera', valor: TOTAL },
    { metrica: 'Préstamos vencidos (prueba)', valor: vencidosCount },
    { metrica: 'Préstamos al día', valor: TOTAL - vencidosCount },
    { metrica: 'Nombres únicos', valor: nombresUnicos },
    { metrica: 'Columnas cartera', valor: columnas.length },
    { metrica: 'Archivo CSV', valor: csvName },
    { metrica: 'Versión lógica cuotas', valor: 'FIFO + sin residuos < C$1 (jun-2026)' },
  ];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(filasExcel, { header: columnas }), 'Cartera');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(INSTRUCCIONES_COLUMNAS), 'Instrucciones');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(LOGICA_CUOTAS), 'Logica_Cuotas');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(PASO_A_PASO), 'Paso_a_Paso');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(RESUMEN), 'Resumen');
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(
      cobradores.map((c) => ({
        cobrador_email: c.email,
        cobrador_id: c.id || '',
        nombre: c.nombre_completo,
      }))
    ),
    'Cobradores'
  );
  XLSX.writeFile(wb, outXlsx);
  fs.copyFileSync(outXlsx, rootXlsx);

  console.log(`\n📋 Carga masiva generada — fecha corte: ${HOY}`);
  console.log(`   Filas: ${TOTAL} | Nombres únicos: ${nombresUnicos} (${vencidosCount} vencidos)`);
  console.log(`   CSV:   ${outPath}`);
  console.log(`   CSV:   ${rootCsv}`);
  console.log(`   Excel: ${outXlsx}`);
  console.log(`   Excel: ${rootXlsx}\n`);
  console.log('Vencidos (primeros):');
  filas
    .filter((f) => f._vencido)
    .slice(0, 8)
    .forEach((f) => {
      console.log(`  · ${f.nombre_completo} — vence ${f._fecha_vencimiento} — saldo C$ ${f.saldo_pendiente}`);
    });
  console.log('\nCobradores usados:');
  cobradores.forEach((c) => console.log(`  · ${c.nombre_completo} <${c.email}>`));

  await pool.end();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

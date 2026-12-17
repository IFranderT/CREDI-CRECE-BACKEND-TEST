/**
 * Sincroniza variables de .env.nuevo → proyecto Vercel (solo entorno auxiliar delveraz).
 * Producción oficial: cuenta ccrece → https://ccrece.vercel.app (configurar env en panel Vercel ccrece).
 * Uso: node src/scripts/sync-vercel-env.js
 */
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const envFile = path.join(__dirname, '../../.env.nuevo');
const keys = [
  'DB_HOST',
  'DB_PORT',
  'DB_USER',
  'DB_PASSWORD',
  'DB_NAME',
  'DB_SSL',
  'JWT_SECRET',
  'LICENSE_ADMIN_EMAIL',
  'LICENSE_SECRET',
  'RESEND_API_KEY',
  'RESEND_FROM',
  'PORT',
  'API_HOST',
];

function parseEnv(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const map = {};
  for (const line of raw.split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const i = t.indexOf('=');
    if (i < 1) continue;
    map[t.slice(0, i).trim()] = t.slice(i + 1).trim();
  }
  return map;
}

const env = parseEnv(envFile);
const backendDir = path.join(__dirname, '../..');

for (const key of keys) {
  const val = env[key];
  if (val == null || val === '') {
    console.warn(`Omitido (vacío): ${key}`);
    continue;
  }
  try {
    execSync(`npx vercel env rm ${key} production --yes`, {
      cwd: backendDir,
      stdio: 'pipe',
    });
  } catch {
    /* no existía */
  }
  execSync(`npx vercel env add ${key} production`, {
    cwd: backendDir,
    input: val,
    stdio: ['pipe', 'inherit', 'inherit'],
  });
  console.log(`OK ${key}`);
}

console.log('\nListo. Ejecute: npx vercel --prod --yes');

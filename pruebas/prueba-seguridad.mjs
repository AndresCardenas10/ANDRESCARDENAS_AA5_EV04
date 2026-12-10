// Pruebas automaticas de los controles de seguridad de la API del SGB.
// Evidencia GA11 (ajuste tecnico): antes estos controles existian pero no tenian prueba.
// Uso (con la API encendida):  npm run test:seguridad
//   Variable opcional: API_URL (por defecto http://localhost:3000)
import { spawn, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

const API = process.env.API_URL || 'http://localhost:3000';
const RAIZ = fileURLToPath(new URL('..', import.meta.url));
const resultados = [];
let n = 0;

async function caso(nombre, funcion) {
  n += 1;
  try {
    await funcion();
    resultados.push({ n, nombre, ok: true });
    console.log(`  OK   SEG-${String(n).padStart(2, '0')}  ${nombre}`);
  } catch (error) {
    resultados.push({ n, nombre, ok: false });
    console.log(`  FALLA SEG-${String(n).padStart(2, '0')}  ${nombre}\n         ${error.message}`);
  }
}
function exigir(condicion, mensaje) { if (!condicion) throw new Error(mensaje); }
const login = (correo, contrasena) => fetch(`${API}/api/auth/login`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ correo, contrasena }),
});
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

console.log(`Pruebas de seguridad de la API en ${API}\n`);

await caso('Cabeceras de seguridad presentes y sin X-Powered-By', async () => {
  const r = await fetch(`${API}/api/salud`);
  exigir(r.headers.get('x-content-type-options') === 'nosniff', 'falta X-Content-Type-Options: nosniff');
  exigir(r.headers.get('x-frame-options') === 'DENY', 'falta X-Frame-Options: DENY');
  exigir(r.headers.get('referrer-policy') === 'same-origin', 'falta Referrer-Policy');
  exigir((r.headers.get('strict-transport-security') || '').includes('max-age='), 'falta Strict-Transport-Security');
  exigir(r.headers.get('x-powered-by') === null, 'se revela X-Powered-By');
});

await caso('Las respuestas de autenticacion no se guardan en cache (no-store)', async () => {
  const r = await login('cliente@demo.com', 'Demo1234');
  exigir(r.status === 200, `el inicio de sesion valido devolvio ${r.status}`);
  exigir(r.headers.get('cache-control') === 'no-store', 'falta Cache-Control: no-store');
});

await caso('Correo inexistente y contrasena incorrecta dan el mismo mensaje (no revela cuentas)', async () => {
  const a = await login(`noexiste.${Date.now()}@demo.com`, 'Cualquiera1');
  const b = await login('admin@demo.com', 'ContrasenaMala1');
  const ja = await a.json(); const jb = await b.json();
  exigir(a.status === 401 && b.status === 401, `estados ${a.status} y ${b.status}`);
  exigir(ja.mensaje === jb.mensaje, 'los mensajes son distintos');
});

await caso('Bloqueo temporal tras 5 intentos fallidos (RNF04): el sexto devuelve 429', async () => {
  const correo = `bloqueo.${Date.now()}@demo.com`;
  const estados = [];
  for (let i = 0; i < 6; i += 1) estados.push((await login(correo, 'Mala12345')).status);
  exigir(estados.slice(0, 5).every((e) => e === 401), `los cinco primeros fueron ${estados.slice(0, 5)}`);
  exigir(estados[5] === 429, `el sexto intento devolvio ${estados[5]}`);
});

await caso('Una ruta protegida sin token o con token falso devuelve 401', async () => {
  const sin = await fetch(`${API}/api/auth/perfil`);
  const falso = await fetch(`${API}/api/auth/perfil`, { headers: { Authorization: 'Bearer token.falso.123' } });
  exigir(sin.status === 401, `sin token: ${sin.status}`);
  exigir(falso.status === 401, `token falso: ${falso.status}`);
});

await caso('Una ruta inexistente responde 404 en JSON, sin trazas internas', async () => {
  const r = await fetch(`${API}/api/ruta-que-no-existe`);
  const texto = await r.text();
  exigir(r.status === 404, `estado ${r.status}`);
  exigir(!/node_modules|\sat\s.+\(|stack/i.test(texto), 'la respuesta expone detalles internos');
});

await caso('Un JSON mal formado devuelve 400 y un cuerpo mayor a 100 KB devuelve 413', async () => {
  const malo = await fetch(`${API}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"correo": ' });
  exigir(malo.status === 400, `JSON malo: ${malo.status}`);
  const grande = await fetch(`${API}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ correo: 'a@b.co', contrasena: 'x'.repeat(150000) }),
  });
  exigir(grande.status === 413, `cuerpo grande: ${grande.status}`);
});

await caso('El modo desarrollo queda apagado por defecto cuando falta la variable', async () => {
  const entorno = { ...process.env }; delete entorno.MODO_DESARROLLO;
  const modulo = pathToFileURL(`${RAIZ}src/config/entorno.js`).href;
  const salida = spawnSync(process.execPath, ['--input-type=module', '-e', `import('${modulo}').then(m => console.log(String(m.MODO_DESARROLLO)))`], { cwd: tmpdir(), env: entorno, encoding: 'utf8' });
  exigir(salida.stdout.trim() === 'false', `MODO_DESARROLLO por defecto = ${salida.stdout.trim() || salida.stderr.trim()}`);
});

await caso('Con MODO_DESARROLLO=false la recuperacion de contrasena no entrega el codigo', async () => {
  const puerto = 3900 + Math.floor(Math.random() * 90);
  const servidor = spawn(process.execPath, ['server.js'], { cwd: RAIZ, env: { ...process.env, PORT: String(puerto), MODO_DESARROLLO: 'false' }, stdio: 'ignore' });
  try {
    let listo = false;
    for (let i = 0; i < 30 && !listo; i += 1) {
      await esperar(300);
      listo = await fetch(`http://localhost:${puerto}/api/salud`).then((r) => r.ok).catch(() => false);
    }
    exigir(listo, 'la segunda instancia de la API no inicio');
    const r = await fetch(`http://localhost:${puerto}/api/auth/recuperar`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ correo: 'cliente@demo.com' }) });
    const json = await r.json();
    exigir(r.status === 200, `estado ${r.status}`);
    exigir(!json.datos, 'la respuesta incluye datos (codigo de recuperacion)');
  } finally {
    servidor.kill();
  }
});

const aprobadas = resultados.filter((x) => x.ok).length;
console.log(`\nResumen: ${aprobadas} de ${resultados.length} pruebas de seguridad aprobadas`);
process.exit(aprobadas === resultados.length ? 0 : 1);

// Prueba de RF06: cancelacion automatica de citas no confirmadas.
// Uso (con la API encendida):  node pruebas/prueba-rf06.mjs
// Que hace: 1) agenda dos citas como cliente, 2) adelanta el vencimiento de una,
//           3) ejecuta la tarea automatica, 4) muestra el antes y el despues.
import 'dotenv/config';
import pool from '../src/config/database.js';
import { ejecutarCancelacion } from '../src/jobs/cancelar-citas-expiradas.js';

const API = process.env.API_URL || `http://localhost:${process.env.PORT || 3000}`;

async function api(ruta, opciones = {}) {
  const r = await fetch(API + ruta, { ...opciones, headers: { 'Content-Type': 'application/json', ...(opciones.headers || {}) } });
  return r.json();
}
const pad = (n) => String(n).padStart(2, '0');
function proximoDiaHabil(dias) {            // una fecha futura que no sea domingo
  const d = new Date(); d.setDate(d.getDate() + dias);
  if (d.getDay() === 0) d.setDate(d.getDate() + 1);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
const ver = async (ids, titulo) => {
  const [filas] = await pool.query('SELECT id_cita, estado, expira_en FROM cita WHERE id_cita IN (?)', [ids]);
  console.log(titulo); console.table(filas);
};

const sesionCliente = await api('/api/auth/login', { method: 'POST', body: JSON.stringify({ correo: 'cliente@demo.com', contrasena: 'Demo1234' }) });
const sesionBarbero = await api('/api/auth/login', { method: 'POST', body: JSON.stringify({ correo: 'barbero@demo.com', contrasena: 'Demo1234' }) });
const token = sesionCliente.datos.token;
const idBarbero = sesionBarbero.datos.usuario.id;
const servicios = await api('/api/servicios');
const idServicio = servicios.datos[0].id;

// Fecha lejana aleatoria para no chocar con citas de otras pruebas
const fecha = proximoDiaHabil(40 + Math.floor(Math.random() * 100));
const agendar = (hora) => api('/api/citas', { method: 'POST', headers: { Authorization: `Bearer ${token}` },
  body: JSON.stringify({ idBarbero, idServicio, fechaHora: `${fecha}T${hora}` }) });
const a = await agendar('10:00'), b = await agendar('11:00');
if (!a.datos || !b.datos) { console.error('No se pudo agendar:', a, b); process.exit(1); }
const idVencida = a.datos.id, idVigente = b.datos.id;
await ver([idVencida, idVigente], '1) Dos citas recien agendadas (pendientes, con plazo de 60 minutos):');

const [[antes]] = await pool.query('SELECT COUNT(*) AS n FROM notificacion');
await pool.query("UPDATE cita SET expira_en = DATE_SUB(NOW(), INTERVAL 1 MINUTE) WHERE id_cita = ?", [idVencida]);
await ver([idVencida, idVigente], `2) Se adelanto el vencimiento de la cita ${idVencida} (simula que paso 1 hora):`);

await ejecutarCancelacion();                // la misma funcion que corre cada minuto
await ver([idVencida, idVigente], '3) Despues de ejecutar la tarea automatica:');

const [[despues]] = await pool.query('SELECT COUNT(*) AS n FROM notificacion');
console.log(`Notificaciones nuevas: ${despues.n - antes.n} (se esperan 3: cliente, barbero y administrador)`);
const ok = despues.n - antes.n === 3;
const [[v]] = await pool.query('SELECT estado FROM cita WHERE id_cita=?', [idVencida]);
const [[w]] = await pool.query('SELECT estado FROM cita WHERE id_cita=?', [idVigente]);
console.log(v.estado === 'cancelada' && w.estado === 'pendiente' && ok ? 'RESULTADO: APROBADO' : 'RESULTADO: REVISAR');
await pool.end();

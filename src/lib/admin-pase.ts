import { createHmac, timingSafeEqual } from 'node:crypto';

export const cookiePase = 'admin_pase';
export const duracionPase = 12 * 60 * 60;

export function firmarPase(vence: number, clave: string) {
  const firma = createHmac('sha256', clave).update('gestion-a-registros:' + vence).digest('base64url');
  return vence + '.' + firma;
}

export function paseAutorizado(token?: string) {
  const clave = process.env.ADMIN_PASSWORD;
  if (!clave || !token) return false;
  const vence = Number(token.split('.')[0]);
  if (!Number.isSafeInteger(vence) || vence <= Date.now()) return false;
  const esperado = Buffer.from(firmarPase(vence, clave));
  const recibido = Buffer.from(token);
  return esperado.length === recibido.length && timingSafeEqual(esperado, recibido);
}

type AltaPase = { id: string; created_at: string; updated_at: string };

function firmaRecibo(datos: string) {
  return createHmac('sha256', process.env.ADMIN_PASSWORD!).update('deshacer-pase:' + datos).digest();
}

// El recibo solo incluye las versiones que la base devolvió después de insertar.
export function emitirRecibo(filas: AltaPase[]) {
  const datos = Buffer.from(JSON.stringify(filas.map(({ id, created_at, updated_at }) =>
    ({ id, created_at, updated_at })))).toString('base64url');
  return datos + '.' + firmaRecibo(datos).toString('base64url');
}

export function leerRecibo(recibo: unknown): AltaPase[] | null {
  if (typeof recibo !== 'string' || recibo.length > 12000) return null;
  const partes = recibo.split('.');
  if (partes.length !== 2) return null;
  const firma = Buffer.from(partes[1], 'base64url');
  const esperada = firmaRecibo(partes[0]);
  if (firma.length !== esperada.length || !timingSafeEqual(firma, esperada)) return null;
  const filas: AltaPase[] = JSON.parse(Buffer.from(partes[0], 'base64url').toString());
  return filas.every(r => r.id && r.created_at && r.updated_at) ? filas : null;
}

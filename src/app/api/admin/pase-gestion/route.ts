import { createHash } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { cookiePase, emitirRecibo, leerRecibo, paseAutorizado } from '@/lib/admin-pase';
import { cuilDeGestion, patronCuil, TAMANO_LOTE } from '@/lib/pase-gestion';
import { supabase } from '@/lib/supabase';
import { registroSchema } from '@/types';

const esquema = registroSchema.omit({ id: true, created_at: true, updated_at: true });
const duplicado = () => NextResponse.json({ error: 'Este CUIL ya está en Registros.' }, { status: 409 });

export async function POST(req: NextRequest) {
  if (!paseAutorizado(req.cookies.get(cookiePase)?.value)) {
    return NextResponse.json({ error: 'Volvé a iniciar sesión como administrador para pasar registros.' }, { status: 401 });
  }
  const body = await req.json().catch(() => null);
  if (Array.isArray(body?.lote)) return guardarLote(body.lote);
  const cuil = typeof body?.cuil === 'string' && cuilDeGestion(body.cuil);
  if (!cuil) return NextResponse.json({ error: 'CUIL inválido.' }, { status: 400 });

  const consulta = await supabase.from('registros').select('id')
    .filter('cuil', 'match', patronCuil(cuil)).limit(1);
  if (consulta.error) {
    return NextResponse.json({ error: 'No se pudo comprobar el CUIL. Volvé a intentar.' }, { status: 503 });
  }
  if (consulta.data.length) return duplicado();
  if (body.comprobar === true) return NextResponse.json({ disponible: true });
  const datos = esquema.safeParse(body);
  if (!datos.success || !datos.data.estado.trim() || !datos.data.nombre.trim()) {
    return NextResponse.json({ error: 'Revisá los datos, el nombre y el estado.' }, { status: 400 });
  }

  const { data, error } = await supabase.from('registros')
    .insert({ ...datos.data, id: idPase(cuil), cuil }).select().single();
  if (error?.code === '23505') return duplicado();
  if (error) return NextResponse.json({ error: 'No se pudo guardar el registro.' }, { status: 500 });
  return NextResponse.json(data, { status: 201 });
}

// El pase individual y el masivo comparten la misma clave para evitar altas simultáneas.
function idPase(cuil: string) {
  const hash = createHash('sha256').update('pase-gestion:' + cuil).digest('hex');
  return [hash.slice(0, 8), hash.slice(8, 12), '8' + hash.slice(13, 16),
    'a' + hash.slice(17, 20), hash.slice(20, 32)].join('-');
}

async function guardarLote(lote: unknown[]) {
  const datos = esquema.array().min(1).max(TAMANO_LOTE).safeParse(lote);
  if (!datos.success) return NextResponse.json({ error: 'Lote inválido.' }, { status: 400 });
  const porCuil = new Map<string, typeof datos.data[number]>();
  for (const r of datos.data) {
    const cuil = cuilDeGestion(r.cuil);
    if (!cuil || !r.nombre.trim() || !r.analista.trim() || !r.estado.trim() ||
        (r.estado === 'score bajo' && r.puntaje >= 550)) {
      return NextResponse.json({ error: 'Revisá los datos y el estado de destino.' }, { status: 400 });
    }
    if (!porCuil.has(cuil)) porCuil.set(cuil, { ...r, cuil });
  }
  const patron = [...porCuil.keys()].map(patronCuil).join('|');
  const consulta = await supabase.from('registros').select('cuil', { count: 'exact' })
    .filter('cuil', 'match', patron);
  if (consulta.error || consulta.count !== consulta.data.length) {
    return NextResponse.json({ error: 'No se pudieron comprobar todos los CUIL.' }, { status: 503 });
  }
  for (const r of consulta.data) porCuil.delete(r.cuil.replace(/\D/g, ''));
  const nuevos = [...porCuil.values()].map(r => ({ ...r, id: idPase(r.cuil) }));
  if (!nuevos.length) return NextResponse.json({ creados: 0, sinAuditoria: 0 });

  const { data, error } = await supabase.from('registros')
    .upsert(nuevos, { onConflict: 'id', ignoreDuplicates: true, defaultToNull: false })
    .select('id,nombre,cuil,analista,estado,monto,created_at,updated_at');
  if (error) return NextResponse.json({ error: 'No se pudo guardar el lote.' }, { status: 500 });
  if (!data.length) return NextResponse.json({ creados: 0, sinAuditoria: 0 });
  const auditoria = await supabase.from('auditoria').insert(data.map(r => ({
    id_registro: r.id, nombre: r.nombre, cuil: r.cuil, analista: r.analista,
    fecha_hora: r.created_at, id_analista: 'admin', accion: 'Creación', campo_modificado: 'Nuevo registro',
    valor_nuevo: [r.nombre, r.estado, '$' + r.monto].join(' | '),
  })));
  return NextResponse.json({ creados: data.length, sinAuditoria: auditoria.error ? data.length : 0, recibo: emitirRecibo(data) });
}

export async function DELETE(req: NextRequest) {
  if (!paseAutorizado(req.cookies.get(cookiePase)?.value)) {
    return NextResponse.json({ error: 'Volvé a iniciar sesión como administrador.' }, { status: 401 });
  }
  const body = await req.json().catch(() => null);
  const filas = leerRecibo(body?.recibo);
  if (!filas?.length) return NextResponse.json({ error: 'El comprobante del pase no es válido.' }, { status: 400 });

  const ids = filas.map(r => r.id);
  const vinculos = await Promise.all(['bitacora_notas', 'recordatorios'].map(tabla =>
    supabase.from(tabla).select('registro_id', { count: 'exact' }).in('registro_id', ids)));
  const protegidos = new Set<string>();
  for (const consulta of vinculos) {
    if (consulta.error || consulta.data.length !== consulta.count) {
      return NextResponse.json({ error: 'No se pudieron verificar las notas y los recordatorios.' }, { status: 503 });
    }
    for (const fila of consulta.data) protegidos.add(fila.registro_id);
  }
  // Comparar ambas fechas en el propio DELETE. Un mismo CUIL puede volver a
  // ingresarse con el mismo UUID después de haber deshecho un pase anterior.
  const condiciones = filas.filter(r => !protegidos.has(r.id)).map(r =>
    'and(id.eq.' + r.id + ',created_at.eq.' + r.created_at + ',updated_at.eq.' + r.updated_at + ')');
  if (!condiciones.length) return NextResponse.json({ revertidos: 0, omitidos: filas.length, sinAuditoria: 0 });
  const { data, error } = await supabase.from('registros').delete()
    .or(condiciones.join(',')).select('id,nombre,cuil,analista,created_at');
  if (error) return NextResponse.json({ error: 'No se pudo deshacer el lote.' }, { status: 500 });
  let sinAuditoria = 0;
  if (data.length) {
    const auditoria = await supabase.from('auditoria').insert(data.map(r => ({
      id_registro: r.id, nombre: r.nombre, cuil: r.cuil, analista: r.analista,
      id_analista: 'admin', accion: 'Eliminación', campo_modificado: 'Pase masivo revertido',
      valor_anterior: r.created_at,
    })));
    if (auditoria.error) sinAuditoria = data.length;
  }
  return NextResponse.json({ revertidos: data.length, omitidos: filas.length - data.length, sinAuditoria });
}

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { cookiePase, paseAutorizado } from '@/lib/admin-pase';
import { ESTADOS, LIMITE_SCORE_BAJO, LOTE_ESTADOS } from '@/lib/estado-score';
import { supabase } from '@/lib/supabase';

const estado = z.string().refine(valor => ESTADOS.includes(valor));
const cambio = z.object({
  origen: estado,
  destino: estado,
  filas: z.array(z.object({
    id: z.string().uuid(),
    updated_at: z.string().datetime({ offset: true }),
  })).min(1).max(LOTE_ESTADOS),
});

export async function POST(req: NextRequest) {
  if (!paseAutorizado(req.cookies.get(cookiePase)?.value)) {
    return NextResponse.json({ error: 'Volvé a iniciar sesión como administrador.' }, { status: 401 });
  }
  const input = cambio.safeParse(await req.json().catch(() => null));
  if (!input.success || input.data.origen === input.data.destino) {
    return NextResponse.json({ error: 'Revisá los estados y la selección.' }, { status: 400 });
  }
  const { origen, destino, filas } = input.data;
  // Comprobar la versión de cada fila en la misma operación que modifica el estado.
  const versiones = filas.map(r => 'and(id.eq.' + r.id + ',updated_at.eq.' + r.updated_at + ')');
  let query = supabase.from('registros').update({ estado: destino })
    .eq('estado', origen).or(versiones.join(','));
  if (destino === 'score bajo') query = query.gte('puntaje', 0).lt('puntaje', LIMITE_SCORE_BAJO);
  const { data, error } = await query.select('id,nombre,cuil,analista,updated_at');
  if (error) return NextResponse.json({ error: 'No se pudo aplicar el cambio de estado.' }, { status: 500 });
  let sinAuditoria = 0;
  if (data.length) {
    const auditoria = await supabase.from('auditoria').insert(data.map(r => ({
      id_registro: r.id, nombre: r.nombre, cuil: r.cuil, analista: r.analista,
      accion: 'Modificación', campo_modificado: 'Estado', valor_anterior: origen,
      valor_nuevo: destino, id_analista: 'admin', fecha_hora: r.updated_at,
    })));
    if (auditoria.error) sinAuditoria = data.length;
  }
  return NextResponse.json({
    actualizados: data.map(r => ({ id: r.id, updated_at: r.updated_at })), sinAuditoria,
  });
}

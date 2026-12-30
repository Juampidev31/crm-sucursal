import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import type { FilaScore } from '@/lib/estado-score';
import { revisarCuiles } from '@/lib/pase-gestion';
import { supabase } from '@/lib/supabase';
import { fetchAllRows } from '@/lib/supabase-paginate';
import { displayAnalista, formatDate, formatearCuil, STATUS_LABEL } from '@/lib/utils';
import styles from './RevisionDuplicadosScore.module.css';

type Coincidencia = FilaScore & { cuil: string | null };
type Props = {
  elegidas: FilaScore[];
  desde: string;
  hasta: string;
  cancelar: () => void;
  confirmar: (ids: Set<string>) => void;
};

async function consultar(versiones: Map<string, string | null>, signal: AbortSignal) {
  let total: number | null = null;
  const { rows, error, cancelled } = await fetchAllRows<Coincidencia>(async (desde, hasta) => {
    const pagina = await supabase.from('registros')
      .select('id,cuil,nombre,estado,analista,fecha,puntaje,updated_at', desde === 0 ? { count: 'exact' } : undefined)
      .order('id').range(desde, hasta).abortSignal(signal);
    if (desde === 0) total = pagina.count;
    return pagina;
  }, { isCancelled: () => signal.aborted });
  if (cancelled || error || rows.length !== total || new Set(rows.map(r => r.id)).size !== total) {
    throw new Error('No se pudo verificar la lista completa. Volvé a intentar antes de confirmar.');
  }
  const vigentes = rows.filter(r => versiones.has(r.id) && versiones.get(r.id) === r.updated_at);
  if (vigentes.length !== versiones.size) {
    throw new Error('Cambió la selección en Registros. Volvé a los filtros y repetí la búsqueda.');
  }
  return revisarCuiles(rows, new Set(versiones.keys()));
}

export default function RevisionDuplicadosScore({ elegidas, desde, hasta, cancelar, confirmar }: Props) {
  const dialogo = useRef<HTMLDialogElement>(null);
  const [versiones] = useState(() => new Map(elegidas.map(r => [r.id, r.updated_at])));
  const [incluidos, setIncluidos] = useState(() => new Set(versiones.keys()));
  const [revision, setRevision] = useState<Awaited<ReturnType<typeof consultar>>>();
  const [error, setError] = useState('');
  useEffect(() => {
    const dialog = dialogo.current!;
    dialog.showModal();
    const controller = new AbortController();
    consultar(versiones, controller.signal)
      .then(datos => { if (!controller.signal.aborted) setRevision(datos); })
      .catch(e => { if (!controller.signal.aborted) setError(e.message || 'No se pudieron revisar los CUIL.'); });
    return () => { controller.abort(); dialog.close(); };
  }, [versiones]);

  function cambiar(filas: Coincidencia[], incluir: boolean) {
    const copia = new Set(incluidos);
    for (const fila of filas) {
      if (!versiones.has(fila.id)) continue;
      if (incluir) copia.add(fila.id);
      else copia.delete(fila.id);
    }
    setIncluidos(copia);
  }

  function detalle(fila: Coincidencia) {
    const editable = versiones.has(fila.id);
    return <li key={fila.id}>
      <label>
        <input type="checkbox" disabled={!editable} checked={incluidos.has(fila.id)}
          onChange={e => cambiar([fila], e.target.checked)} />
        <span>
          <strong>{fila.nombre || 'Sin nombre'}</strong>
          <small>{displayAnalista(fila.analista) || 'Sin analista'} · {fila.fecha ? formatDate(fila.fecha) : 'Sin fecha'} · Score {fila.puntaje ?? '—'}</small>
        </span>
      </label>
      <span>{STATUS_LABEL[fila.estado] || fila.estado || 'Sin estado'}
        <small>{!editable ? 'Fuera de la selección' : incluidos.has(fila.id) ? 'Cambiar a ' + hasta : 'Sin cambio'}</small>
      </span>
    </li>;
  }

  return (
    <dialog ref={dialogo} className={'modal-overlay ' + styles.fondo} aria-labelledby="titulo-duplicados"
      onCancel={e => { e.preventDefault(); cancelar(); }}>
      <div className={'modal-content ' + styles.panel}>
        <header className="modal-header">
          <div>
            <h3 id="titulo-duplicados">Revisión de duplicados por CUIL</h3>
            <p>{desde} → {hasta} · {versiones.size} registros seleccionados</p>
          </div>
          <button className="btn-icon" aria-label="Cerrar" onClick={cancelar}><X size={18} /></button>
        </header>
        <div className={'modal-body ' + styles.cuerpo}>
          {error ? <p role="alert">{error}</p> : !revision ? <p role="status">Buscando coincidencias en todos los registros…</p> : <>
            {revision.repetidos.length ? <>
              <div className={styles.resumen}>
                {[...revision.cantidades].reverse().map(([n, cantidad]) => <strong key={n}>
                  {cantidad} CUIL con {n} registros
                </strong>)}
              </div>
              <p>Solo cambiarán las filas marcadas. Las demás coincidencias se muestran para comparar.</p>
              <div className={styles.acciones}>
                <button className="btn-secondary" onClick={() => cambiar(revision.repetidos.flatMap(g => g.filas), false)}>Excluir todos los repetidos</button>
                <button className="btn-secondary" onClick={() => setIncluidos(new Set(versiones.keys()))}>Restablecer selección</button>
              </div>
              {revision.repetidos.map(grupo => <section key={grupo.cuil} className={styles.grupo}>
                <h4>{formatearCuil(grupo.cuil)} · {grupo.filas.length} registros</h4>
                <ul>{grupo.filas.map(detalle)}</ul>
              </section>)}
            </> : <p>No se encontraron CUIL repetidos entre los que se pudieron verificar.</p>}
            {!!revision.sinCuil.length && <section className={styles.grupo}>
              <h4>Sin CUIL válido ({revision.sinCuil.length}) · No se pudieron verificar</h4>
              <ul>{revision.sinCuil.map(detalle)}</ul>
            </section>}
          </>}
        </div>
        <footer className="modal-footer">
          <span aria-live="polite">{incluidos.size} de {versiones.size} para cambiar</span>
          <button className="btn-secondary" onClick={cancelar}>Cancelar</button>
          <button className="btn-primary" disabled={!revision || !incluidos.size} onClick={() => confirmar(incluidos)}>
            Confirmar cambio ({incluidos.size})
          </button>
        </footer>
      </div>
    </dialog>
  );
}

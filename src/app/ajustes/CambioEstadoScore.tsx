import { useState } from 'react';
import { useRegistros } from '@/features/registros/RegistrosProvider';
import { LOTE_ESTADOS, motivoExclusion, type FilaScore } from '@/lib/estado-score';
import { formatDate, STATUS_LABEL } from '@/lib/utils';
import styles from './BulkModifyTab.module.css';
import RevisionDuplicadosScore from './RevisionDuplicadosScore';

type Version = Pick<FilaScore, 'id' | 'updated_at'>;
type Resultado = { cambios: Version[]; omitidos: number; pendientes: number; sinAuditoria: number; deshecho: boolean };
type Props = { filas: FilaScore[]; origen: string; destino: string; volver: () => void };
const porPagina = 50;

export default function CambioEstadoScore({ filas, origen, destino, volver }: Props) {
  const { mutateRegistros, pushBulkUpdateIds, refresh, pushBulkRefresh } = useRegistros();
  const [aptas] = useState(() => filas.filter(r => !motivoExclusion(r, destino)));
  const [seleccion, setSeleccion] = useState(() => new Set(aptas.map(r => r.id)));
  const [pagina, setPagina] = useState(0);
  const [procesando, setProcesando] = useState(false);
  const [progreso, setProgreso] = useState(0);
  const [resultado, setResultado] = useState<Resultado | null>(null);
  const [error, setError] = useState('');
  const [revisando, setRevisando] = useState(false);
  const inicio = pagina * porPagina;
  const elegidas = aptas.filter(r => seleccion.has(r.id));
  const excluidas = filas.length - aptas.length;
  const desde = STATUS_LABEL[origen] ?? origen;
  const hasta = STATUS_LABEL[destino] ?? destino;

  async function aplicar(deshacer: boolean, confirmadas?: Set<string>) {
    const objetivo = deshacer ? resultado?.cambios : elegidas.filter(r => confirmadas?.has(r.id));
    if (!objetivo?.length || procesando) return;
    const nuevo = deshacer ? origen : destino;
    const anterior = deshacer ? destino : origen;
    if (deshacer && !window.confirm('¿Deshacer el cambio de ' + objetivo.length +
      ' registros de ' + STATUS_LABEL[anterior] + ' a ' + STATUS_LABEL[nuevo] + '?')) return;
    setProcesando(true);
    setProgreso(0);
    setError('');
    const cambios: Version[] = [];
    let procesados = 0;
    let sinAuditoria = 0;
    try {
      for (let i = 0; i < objetivo.length; i += LOTE_ESTADOS) {
        const lote = objetivo.slice(i, i + LOTE_ESTADOS).map(({ id, updated_at }) => ({ id, updated_at }));
        const response = await fetch('/api/admin/estado-score', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ origen: anterior, destino: nuevo, filas: lote }),
        });
        const datos = await response.json();
        if (!response.ok) {
          setError(datos.error || 'No se pudo completar el cambio.');
          break;
        }
        cambios.push(...datos.actualizados);
        procesados += lote.length;
        setProgreso(procesados);
        sinAuditoria += datos.sinAuditoria;
        if (sinAuditoria) break;
      }
    } catch {
      setError('No se pudo confirmar el último lote. Volvé a buscar antes de reintentar.');
    } finally {
      if (cambios.length) {
        const versiones = new Map(cambios.map(r => [r.id, r.updated_at]));
        mutateRegistros(prev => prev.map(r => versiones.has(r.id)
          ? { ...r, estado: nuevo, updated_at: versiones.get(r.id) ?? undefined } : r));
        pushBulkUpdateIds([...versiones.keys()], { estado: nuevo });
      }
      refresh(true);
      pushBulkRefresh();
      if (procesados) {
        setResultado({ cambios, omitidos: procesados - cambios.length, pendientes: objetivo.length - procesados,
          sinAuditoria, deshecho: deshacer });
      }
      setProcesando(false);
    }
  }

  return (
    <section className={styles.scoreConfirm}>
      <div className={styles.scoreCard}>
        <h2 className={styles.scorePageTitle}>{desde} → {hasta}</h2>
        {procesando ? <p role="status">Procesados {progreso} de {resultado?.cambios.length ?? seleccion.size}</p> :
          resultado ? <>
            <p role="status">{resultado.deshecho ? 'Restaurados' : 'Actualizados'} {resultado.cambios.length} · Omitidos {resultado.omitidos} · Pendientes {resultado.pendientes}</p>
            {!!resultado.omitidos && <p>Se omitieron registros modificados, eliminados o que ya no cumplen las condiciones.</p>}
            {!!resultado.sinAuditoria && <p role="alert">No se pudo confirmar la auditoría de {resultado.sinAuditoria} cambios.</p>}
          </> : <>
            <p>{filas.length} encontrados · {seleccion.size} seleccionados · {excluidas} excluidos</p>
            <p className={styles.scorePageSubtitle}>Solo se modifica el estado. Se conservan el analista, la fecha y el monto.</p>
            {destino === 'score bajo' && <p>Se admiten puntajes de 0 a 549 inclusive.</p>}
            {!filas.length ? <p>No hay registros con estos filtros.</p> : <>
              <div className={styles.estadoControles}>
                <label><input type="checkbox" disabled={!aptas.length}
                  checked={aptas.length > 0 && seleccion.size === aptas.length}
                  onChange={e => setSeleccion(new Set(e.target.checked ? aptas.map(r => r.id) : []))} />
                  Seleccionar todos los habilitados ({aptas.length})</label>
                {filas.length > porPagina && <div>
                  <button className={styles.scoreBackButton} disabled={!pagina} onClick={() => setPagina(pagina - 1)}>Anterior</button>
                  {inicio + 1}–{Math.min(inicio + porPagina, filas.length)} de {filas.length}
                  <button className={styles.scoreBackButton} disabled={inicio + porPagina >= filas.length} onClick={() => setPagina(pagina + 1)}>Siguiente</button>
                </div>}
              </div>
              <div className={styles.estadoTabla}>
                <table>
                  <thead><tr><th>Cliente</th><th>Analista</th><th>Fecha</th><th>Score</th><th>Destino</th></tr></thead>
                  <tbody>{filas.slice(inicio, inicio + porPagina).map(r => {
                    const motivo = motivoExclusion(r, destino);
                    return <tr key={r.id}>
                      <td><label><input type="checkbox" disabled={!!motivo} checked={seleccion.has(r.id)}
                        onChange={e => {
                          const copia = new Set(seleccion);
                          if (e.target.checked) copia.add(r.id); else copia.delete(r.id);
                          setSeleccion(copia);
                        }} />{r.nombre || 'Sin nombre'}</label></td>
                      <td>{r.analista || '—'}</td><td>{r.fecha ? formatDate(r.fecha) : '—'}</td><td>{r.puntaje ?? '—'}</td>
                      <td>{motivo || (seleccion.has(r.id) ? hasta : 'Sin cambio')}</td>
                    </tr>;
                  })}</tbody>
                </table>
              </div>
            </>}
          </>}
        {error && <p role="alert">{error}</p>}
        <div className={styles.scoreConfirmActions}>
          <button disabled={procesando} className={styles.scoreBackButton} onClick={volver}>{resultado ? 'Volver a filtros' : 'Atrás'}</button>
          {!resultado && <button disabled={procesando || !seleccion.size} className={styles.scoreApplyButton}
            onClick={() => setRevisando(true)}>Revisar duplicados ({seleccion.size})</button>}
          {resultado && !resultado.deshecho && !!resultado.cambios.length &&
            <button disabled={procesando} className={styles.scoreApplyButton} onClick={() => aplicar(true)}>Deshacer último cambio</button>}
        </div>
      </div>
      {revisando && <RevisionDuplicadosScore elegidas={elegidas} desde={desde} hasta={hasta}
        cancelar={() => setRevisando(false)}
        confirmar={ids => {
          setRevisando(false);
          setSeleccion(ids);
          void aplicar(false, ids);
        }} />}
    </section>
  );
}

import { useState } from 'react';
import { ClipboardList, Undo2 } from 'lucide-react';
import ModalPortal from '@/components/ModalPortal';
import { ESTADOS } from '@/context/FilterContext';
import { useRegistros } from '@/features/registros/RegistrosProvider';
import type { IncomeSheetRow } from '@/lib/gestion-diaria-sheets';
import { clasificarPase, enRangoScore, TAMANO_LOTE } from '@/lib/pase-gestion';
import { formatDate, formatearCuil } from '@/lib/utils';
import type { Registro } from '@/types';
import styles from './PaseMasivo.module.css';

type Borrador = Partial<Registro> & { cuil: string; nombre: string };
type Props = {
  filas: IncomeSheetRow[];
  cuiles: Set<string>;
  analista: string;
  preparar: (fila: IncomeSheetRow) => Borrador;
};

type UltimoPase = { fecha: number; estado: string; cantidad: number; recibos: string[] };

export default function PaseMasivo({ ocupado, ...props }: Props & { ocupado: boolean }) {
  const clave = 'ultimo-pase-gestion:' + props.analista;
  const [vista, setVista] = useState<'pasar' | 'deshacer' | null>(null);
  const [ultimo, setUltimo] = useState<UltimoPase | null>(() => {
    try {
      const pase = JSON.parse(localStorage.getItem(clave) ?? 'null');
      return Array.isArray(pase?.recibos) && pase.recibos.length ? pase : null;
    } catch { return null; }
  });
  const [sinAlmacenamiento, setSinAlmacenamiento] = useState(false);
  function guardar(pase: UltimoPase | null) {
    setUltimo(pase);
    try {
      if (pase) localStorage.setItem(clave, JSON.stringify(pase));
      else localStorage.removeItem(clave);
      setSinAlmacenamiento(false);
    } catch { setSinAlmacenamiento(true); }
  }
  const deshacer = () => setVista('deshacer');
  const cerrar = () => setVista(null);
  return <>
    <button type="button" className="daily-summary-button" onClick={() => setVista('pasar')}
      disabled={ocupado || !props.filas.length}><ClipboardList size={15} /> Pase masivo</button>
    {ultimo && <button type="button" className="daily-summary-button" onClick={deshacer}>
      <Undo2 size={15} /> Deshacer último pase</button>}
    {sinAlmacenamiento && <span role="alert">No se pudo guardar el historial en este navegador.</span>}
    {vista === 'pasar' && <ModalPase {...props} cerrar={cerrar} guardar={guardar} deshacer={deshacer} />}
    {vista === 'deshacer' && ultimo && <DeshacerPase pase={ultimo} analista={props.analista}
      cerrar={cerrar} quitar={() => guardar(null)} />}
  </>;
}

function DeshacerPase({ pase, analista, cerrar, quitar }: {
  pase: UltimoPase; analista: string; cerrar: () => void; quitar: () => void;
}) {
  const { refresh, pushBulkRefresh } = useRegistros();
  const [activo, setActivo] = useState(false);
  const [error, setError] = useState('');
  const [avance, setAvance] = useState({ lotes: 0, revertidos: 0, omitidos: 0, sinAuditoria: 0 });
  const finalizado = avance.lotes === pase.recibos.length;
  function salir() {
    if (finalizado) quitar();
    cerrar();
  }
  async function revertir() {
    setActivo(true);
    setError('');
    let actual = avance;
    try {
      for (const recibo of pase.recibos.slice(avance.lotes)) {
        const res = await fetch('/api/admin/pase-gestion', {
          method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ recibo }),
        });
        const datos = await res.json();
        if (!res.ok) {
          setError(datos.error || 'No se pudo deshacer el pase.');
          break;
        }
        actual = { lotes: actual.lotes + 1, revertidos: actual.revertidos + datos.revertidos,
          omitidos: actual.omitidos + datos.omitidos, sinAuditoria: actual.sinAuditoria + datos.sinAuditoria };
        setAvance(actual);
      }
    } catch {
      setError('No se pudo confirmar la reversión. Podés reintentar.');
    } finally {
      setActivo(false);
      refresh(true);
      pushBulkRefresh();
    }
  }
  return <ModalPortal>
    <div className="modal-overlay">
      <section role="dialog" aria-modal="true" aria-labelledby="titulo-deshacer" className="modal-content daily-action-modal">
        <div className="modal-header daily-modal__header">
          <h3 id="titulo-deshacer">{finalizado ? 'Reversión finalizada' : 'Deshacer último pase masivo'}</h3>
        </div>
        <div className={'modal-body ' + styles.cuerpo}>
          <strong>{analista} · {pase.cantidad} altas · {pase.estado}</strong>
          <p>{new Date(pase.fecha).toLocaleString('es-AR')}</p>
          {!finalizado && <p>Se eliminarán de Registros las altas de este pase que sigan sin cambios.
            Se conservarán las que tengan notas o recordatorios y todas las gestiones originales.</p>}
          {(activo || avance.lotes > 0) && <p role="status">Eliminados {avance.revertidos} · Omitidos {avance.omitidos}</p>}
          {!!avance.sinAuditoria && <p role="alert">No se pudo registrar la reversión de {avance.sinAuditoria} altas en auditoría.</p>}
          {error && <p role="alert">{error}</p>}
        </div>
        <div className="modal-footer daily-modal__footer">
          <button className="btn-secondary" disabled={activo} onClick={salir}>{finalizado ? 'Cerrar' : 'Cancelar'}</button>
          {!finalizado && <button className="btn-danger" disabled={activo} onClick={revertir}>
            {activo ? 'Deshaciendo…' : 'Confirmar y deshacer'}</button>}
        </div>
      </section>
    </div>
  </ModalPortal>;
}

function ModalPase({ filas, cuiles, analista, preparar, cerrar, guardar, deshacer }: Props & {
  cerrar: () => void; guardar: (pase: UltimoPase) => void; deshacer: () => void;
}) {
  const { refresh, pushBulkRefresh } = useRegistros();
  // Congelar la selección al abrir para que una actualización en vivo no agregue clientes.
  const [resumen] = useState(() => {
    const datos = filas.map(f => ({ ...preparar(f), origen: f.estado }));
    return { ...clasificarPase(datos, cuiles), total: datos.length };
  });
  const { nuevos, registrados, repetidos, incompletos, total } = resumen;
  const [elegidos, setElegidos] = useState(() => new Set(nuevos.map(r => r.cuil)));
  const [estado, setEstado] = useState('proyeccion');
  const [confirmar, setConfirmar] = useState(false);
  const [procesando, setProcesando] = useState(false);
  const [resultado, setResultado] = useState({ procesados: 0, creados: 0, sinAuditoria: 0 });
  const [recibos, setRecibos] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [pagina, setPagina] = useState(0);
  const [minimo, setMinimo] = useState('');
  const [maximo, setMaximo] = useState('');
  const rangoInvalido = !!minimo && !!maximo && Number(minimo) > Number(maximo);
  const filtrados = nuevos.filter(r => enRangoScore(r.puntaje, minimo, maximo));
  const seleccion = filtrados.filter(r => elegidos.has(r.cuil));
  function cambiarRango(desde: string, hasta: string) {
    setMinimo(desde);
    setMaximo(hasta);
    setPagina(0);
  }
  const incompatibles = estado === 'score bajo' ? seleccion.filter(r => (r.puntaje ?? 0) >= 550).length : 0;
  const terminado = resultado.procesados > 0 && resultado.procesados === seleccion.length;
  const lista = confirmar ? seleccion : filtrados;
  const cantidad = 50;
  const inicio = pagina * cantidad;

  async function transferir() {
    if (procesando || !confirmar || incompatibles || !seleccion.length) return;
    setProcesando(true);
    setError('');
    let avance = resultado;
    let comprobantes = recibos;
    try {
      while (avance.procesados < seleccion.length) {
        const lote = seleccion.slice(avance.procesados, avance.procesados + TAMANO_LOTE).map(r => ({
          cuil: r.cuil, nombre: r.nombre, analista: r.analista, fecha: r.fecha, fecha_score: null,
          puntaje: r.puntaje ?? 0, monto: r.monto ?? null, interes: r.interes ?? null,
          comentarios: r.comentarios ?? '', acuerdo_precios: r.acuerdo_precios, tipo_cliente: r.tipo_cliente, estado,
        }));
        const response = await fetch('/api/admin/pase-gestion', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lote }),
        });
        const datos = await response.json();
        if (!response.ok) {
          setError(datos.error || 'No se pudo completar el pase.');
          break;
        }
        avance = {
          procesados: avance.procesados + lote.length,
          creados: avance.creados + datos.creados,
          sinAuditoria: avance.sinAuditoria + datos.sinAuditoria,
        };
        setResultado(avance);
        if (datos.recibo) {
          comprobantes = [...comprobantes, datos.recibo];
          setRecibos(comprobantes);
          guardar({ recibos: comprobantes, fecha: Date.now(), estado, cantidad: avance.creados });
        }
        if (datos.sinAuditoria) break;
      }
    } catch {
      setError('No se pudo confirmar el último lote. Al reintentar se volverán a verificar los CUIL.');
    } finally {
      setProcesando(false);
      refresh(true);
      pushBulkRefresh();
    }
  }

  return (
    <ModalPortal>
      <div className="modal-overlay">
        <section className={'modal-content ' + styles.panel} role="dialog" aria-modal="true" aria-labelledby="titulo-pase">
          <div className="modal-header daily-modal__header">
            <div>
              <h3 id="titulo-pase">{terminado ? 'Pase finalizado' : confirmar ? 'Confirmar pase a Registros' : 'Pase masivo a Registros'}</h3>
              <p>{analista} · {total} gestiones de todas las páginas filtradas</p>
            </div>
            <button className="btn-icon" aria-label="Cerrar" disabled={procesando} onClick={cerrar}>×</button>
          </div>
          <div className={'modal-body ' + styles.cuerpo}>
            <div className={styles.resumen}>
              <span><strong>{nuevos.length}</strong> CUIL nuevos</span>
              <span><strong>{registrados}</strong> Ya registrados</span>
              <span><strong>{repetidos}</strong> Repetidos</span>
              <span><strong>{incompletos}</strong> Sin nombre o CUIL válido</span>
            </div>
            {!confirmar && !!nuevos.length && <>
              <div className={styles.score} role="group" aria-label="Filtrar por score">
                <label>Score mínimo
                  <input inputMode="numeric" placeholder="Desde" value={minimo}
                    onChange={e => cambiarRango(e.target.value.replace(/\D/g, ''), maximo)} />
                </label>
                <label>Score máximo
                  <input inputMode="numeric" placeholder="Hasta" value={maximo}
                    onChange={e => cambiarRango(minimo, e.target.value.replace(/\D/g, ''))} />
                </label>
                {['550', '600', '700'].map(valor =>
                  <button type="button" key={valor} aria-pressed={minimo === valor && !maximo}
                    onClick={() => cambiarRango(valor, '')}>{valor} o más</button>)}
                <button type="button" onClick={() => cambiarRango('', '')}>Limpiar score</button>
              </div>
              {rangoInvalido ? <p role="alert">El score mínimo supera al máximo.</p> :
                <p role="status">{filtrados.length} de {nuevos.length} CUIL nuevos coinciden. Se usa el score de la gestión más reciente con nombre.</p>}
            </>}
            {confirmar && (minimo || maximo) && <p>Score{minimo && ' desde ' + minimo}{maximo && ' hasta ' + maximo} (inclusive)</p>}
            {!nuevos.length ? <p role="status">No hay clientes nuevos para pasar con estos filtros.</p> :
              confirmar ? <p>Destino de los {seleccion.length} seleccionados en Registros · <strong>{estado}</strong>. Se conserva la fecha de cada gestión.</p> :
              <div className={styles.controles}>
                <label><input type="checkbox" disabled={!filtrados.length}
                  checked={!!filtrados.length && seleccion.length === filtrados.length}
                  onChange={e => {
                    const copia = new Set(elegidos);
                    for (const r of filtrados) {
                      if (e.target.checked) copia.add(r.cuil); else copia.delete(r.cuil);
                    }
                    setElegidos(copia);
                  }} />
                  Seleccionar todos ({filtrados.length})</label>
                <label>Estado de destino
                  <select value={estado} onChange={e => setEstado(e.target.value)}>
                    {ESTADOS.map(e => <option key={e}>{e}</option>)}
                  </select>
                </label>
              </div>}
            {!!incompatibles && <p role="alert">Hay {incompatibles} con score de 550 o más. Desmarcalos o elegí otro estado.</p>}
            {(procesando || resultado.procesados > 0) && <div role="status">
              <progress value={resultado.procesados} max={seleccion.length} />
              <p>Procesados {resultado.procesados} de {seleccion.length} · Creados {resultado.creados} · Omitidos por CUIL existente {resultado.procesados - resultado.creados}</p>
            </div>}
            {!!resultado.sinAuditoria && <p role="alert">Se guardaron {resultado.sinAuditoria} registros sin poder confirmar su auditoría.</p>}
            {error && <p role="alert">{error}</p>}
            {!terminado && !procesando && !!lista.length && <>
              <div className={styles.tabla}>
                <table>
                  <thead><tr><th>Cliente</th><th>CUIL</th><th>Fecha</th><th>Estado de origen</th><th>Score</th></tr></thead>
                  <tbody>{lista.slice(inicio, inicio + cantidad).map(r => (
                    <tr key={r.cuil}>
                      <td><label>{!confirmar && <input type="checkbox" checked={elegidos.has(r.cuil)} onChange={e => {
                        const copia = new Set(elegidos);
                        if (e.target.checked) copia.add(r.cuil); else copia.delete(r.cuil);
                        setElegidos(copia);
                      }} />}{r.nombre}</label></td>
                      <td>{formatearCuil(r.cuil)}</td><td>{r.fecha ? formatDate(r.fecha) : 'Sin fecha'}</td>
                      <td>{r.origen}</td><td>{r.puntaje ?? '—'}</td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
              {lista.length > cantidad && <div className={styles.controles}>
                <button className="btn-secondary" disabled={!pagina} onClick={() => setPagina(pagina - 1)}>Anterior</button>
                {inicio + 1}–{Math.min(inicio + cantidad, lista.length)} de {lista.length}
                <button className="btn-secondary" disabled={inicio + cantidad >= lista.length} onClick={() => setPagina(pagina + 1)}>Siguiente</button>
              </div>}
            </>}
          </div>
          <div className="modal-footer daily-modal__footer">
            <button className="btn-secondary" disabled={procesando} onClick={cerrar}>{terminado ? 'Cerrar' : 'Cancelar'}</button>
            {!!recibos.length && !procesando && <button className="btn-secondary" onClick={deshacer}>
              <Undo2 size={15} /> Deshacer pase</button>}
            {confirmar && !resultado.procesados && !procesando &&
              <button className="btn-secondary" onClick={() => { setConfirmar(false); setPagina(0); setError(''); }}>Volver</button>}
            {!terminado && !!nuevos.length && <button className="btn-primary"
              disabled={!seleccion.length || !!incompatibles || procesando}
              onClick={() => { if (confirmar) void transferir(); else { setConfirmar(true); setPagina(0); } }}>
              {procesando ? 'Pasando…' : !confirmar ? 'Revisar (' + seleccion.length + ')' :
                resultado.procesados || error ? 'Continuar pase' : 'Confirmar pase (' + seleccion.length + ')'}
            </button>}
          </div>
        </section>
      </div>
    </ModalPortal>
  );
}

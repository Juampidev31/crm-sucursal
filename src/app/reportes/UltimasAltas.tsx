import { useEffect, useMemo, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { ESTADOS } from '@/context/FilterContext';
import { useRegistros } from '@/features/registros/RegistrosProvider';
import MultiSelect from '@/components/MultiSelect';
import { supabase } from '@/lib/supabase';
import { formatCurrency } from '@/lib/utils';
import styles from './ReportesPage.module.css';

const timeZone = 'America/Argentina/Buenos_Aires';
const diaArgentina = new Intl.DateTimeFormat('es-AR', {
  timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
});

function fechaParaFiltro(fecha: string) {
  const partes = diaArgentina.formatToParts(new Date(fecha));
  const valor = (tipo: 'year' | 'month' | 'day') => partes.find(p => p.type === tipo)?.value;
  return [valor('year'), valor('month'), valor('day')].join('-');
}
const fechaArgentina = new Intl.DateTimeFormat('es-AR', {
  timeZone,
  day: '2-digit', month: '2-digit', year: 'numeric',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const porPagina = 20;
type Alta = {
  id: string;
  registroId: string;
  fecha: string;
  analista: string;
  estado: string;
  nombre: string;
  monto: number | null;
};

function nombreAnalista(nombre: string) {
  return nombre.toLocaleLowerCase('es-AR').replace(/(^|\s)\p{L}/gu, letra => letra.toUpperCase());
}

function totalMonto(filas: Alta[]) {
  if (!filas.some(f => f.monto != null)) return '—';
  return formatCurrency(filas.reduce((suma, f) => suma + (f.monto ?? 0), 0));
}

function normalizarEstado(valor?: string | null) {
  const estado = valor?.trim().toLowerCase();
  return estado === 'proyección' ? 'proyeccion' : estado || 'Sin especificar';
}

async function cargarAltas(signal: AbortSignal) {
  const filas: Alta[] = [];
  const revertidas = new Set<string>();
  const lote = 500;
  for (let inicio = 0; ; inicio += lote) {
    const { data, error } = await supabase.from('auditoria')
      .select('id,id_registro,fecha_hora,analista,valor_nuevo,nombre,accion,campo_modificado,valor_anterior')
      .in('accion', ['Creación', 'Eliminación'])
      .in('campo_modificado', ['Nuevo registro', 'Pase masivo revertido'])
      .not('fecha_hora', 'is', null)
      .order('fecha_hora', { ascending: false })
      .order('id', { ascending: false })
      .range(inicio, inicio + lote - 1)
      .abortSignal(signal);
    if (error) throw error;
    for (const row of data) {
      if (row.accion === 'Eliminación' && row.campo_modificado === 'Pase masivo revertido') {
        revertidas.add(row.id_registro + '/' + row.valor_anterior);
      }
      if (row.accion !== 'Creación' || row.campo_modificado !== 'Nuevo registro') continue;
      // El formulario guarda "nombre | estado inicial | $monto". El nombre puede contener barras.
      const campos = (row.valor_nuevo ?? '').split('|');
      const estado = campos.length >= 3 ? campos.at(-2) : '';
      const importe = campos.at(-1)?.trim().match(/^\$\s*(-?\d+(?:\.\d+)?)$/);
      filas.push({
        monto: importe ? Number(importe[1]) : null,
        registroId: row.id_registro,
        id: row.id, fecha: row.fecha_hora, nombre: row.nombre?.trim() || 'Sin nombre',
        analista: row.analista?.trim().toUpperCase() || 'Sin asignar',
        estado: normalizarEstado(estado),
      });
    }
    if (data.length < lote) return filas.filter(a => !revertidas.has(a.registroId + '/' + a.fecha));
  }
}

function mostrarFecha(fecha: string) {
  return fecha.length === 10 ? fecha.split('-').reverse().join('/') : fechaArgentina.format(new Date(fecha));
}

function DetalleAltas({ altas, titulo, operaciones }: { altas: Alta[]; titulo: string; operaciones: boolean }) {
  const [pagina, setPagina] = useState(0);
  const inicio = pagina * porPagina;
  const visibles = altas.slice(inicio, inicio + porPagina);
  return (
    <>
      <div className={styles.altasHeader}>
        <h3>{operaciones ? 'Operaciones' : 'Registros creados'} ({altas.length})</h3>
        {altas.length > porPagina && <div className={styles.paginacion}>
          <button disabled={!pagina} onClick={() => setPagina(pagina - 1)}>Anterior</button>
          <span>{inicio + 1}–{inicio + visibles.length} de {altas.length}</span>
          <button disabled={inicio + porPagina >= altas.length} onClick={() => setPagina(pagina + 1)}>Siguiente</button>
        </div>}
      </div>
      <div className={styles.detalle}>
        <table>
          <thead><tr><th>{operaciones ? 'Operación' : 'Creación'}</th><th>Cliente</th><th>Analista</th><th>{titulo}</th><th>Monto</th></tr></thead>
          <tbody>
            {visibles.map(a => <tr key={a.id}>
              <td>{mostrarFecha(a.fecha)}</td><td>{a.nombre}</td>
              <td>{nombreAnalista(a.analista)}</td><td>{a.estado}</td>
              <td className={styles.monto}>{a.monto == null ? '—' : formatCurrency(a.monto)}</td>
            </tr>)}
          </tbody>
        </table>
      </div>
    </>
  );
}

function InformeAltas({ altas }: { altas: Alta[] }) {
  const [analistasElegidos, setAnalistasElegidos] = useState<string[]>([]);
  const [seleccionados, setSeleccionados] = useState<string[]>([]);
  const [desde, setDesde] = useState('');
  const [hasta, setHasta] = useState('');
  const [modo, setModo] = useState('inicial');
  const { registros: vigentes, loading } = useRegistros();
  const operaciones = modo === 'operacion';
  const titulo = modo === 'inicial' ? 'Estado inicial' : 'Estado actual';
  const registros = useMemo(() => {
    if (modo === 'inicial') return altas;
    if (modo === 'operacion') {
      return vigentes.flatMap(r => r.fecha ? [{
        id: r.id, registroId: r.id, fecha: r.fecha, estado: normalizarEstado(r.estado), monto: r.monto,
        analista: r.analista.trim().toUpperCase() || 'Sin asignar', nombre: r.nombre || 'Sin nombre',
      }] : []).sort((a, b) => b.fecha.localeCompare(a.fecha));
    }
    const porId = new Map(vigentes.map(r => [r.id, r]));
    return altas.map(a => {
      const registro = porId.get(a.registroId);
      return { ...a, estado: registro ? normalizarEstado(registro.estado) : 'Sin registro vigente', monto: registro?.monto ?? null };
    });
  }, [modo, vigentes, altas]);
  const rangoInvalido = desde && hasta && desde > hasta;
  const analistas = [...new Set([...registros.map(a => a.analista), ...altas.map(a => a.analista), ...analistasElegidos])].sort();
  const estados = [...new Set([...ESTADOS, ...registros.map(a => a.estado), ...seleccionados])];
  const visibles = estados.filter(e => !seleccionados.length || seleccionados.includes(e));
  const porFecha = useMemo(() => {
    if (!desde && !hasta) return registros;
    return registros.filter(alta => {
      const dia = operaciones ? alta.fecha : fechaParaFiltro(alta.fecha);
      return (!desde || dia >= desde) && (!hasta || dia <= hasta);
    });
  }, [registros, desde, hasta, operaciones]);
  const filtradas = porFecha.filter(a => (!analistasElegidos.length || analistasElegidos.includes(a.analista))
    && visibles.includes(a.estado));
  return (
    <>
      <div className={styles.filtros}>
        <label>Vista
          <select value={modo} onChange={e => setModo(e.target.value)}>
            <option value="inicial">Estado inicial</option>
            <option value="actual">Estado actual</option>
            <option value="operacion">Fecha de operación</option>
          </select>
        </label>
        <div className={styles.estados} role="group" aria-label="Analistas">
          Analistas
          <MultiSelect options={analistas.map(value => ({ value, label: nombreAnalista(value) }))}
            values={analistasElegidos} onChange={setAnalistasElegidos}
            placeholder="Todos los analistas" clearLabel="Limpiar selección" />
        </div>
        <div className={styles.estados} role="group" aria-label="Estados">
          Estados
          <MultiSelect options={estados} values={seleccionados} onChange={setSeleccionados}
            placeholder="Todos los estados" clearLabel="Limpiar selección" />
        </div>
        <label>Desde
          <input type="date" value={desde} onChange={e => setDesde(e.target.value)} />
        </label>
        <label>Hasta
          <input type="date" value={hasta} onChange={e => setHasta(e.target.value)} />
        </label>
      </div>
      {modo !== 'inicial' && <p className={styles.pageDescription}>
        {operaciones
          ? 'Fecha de operación, analista y estado actuales, como en Rendimiento de Analistas. Para contar ventas, elegí venta y derivado / aprobado cc.'
          : 'Se conservan la fecha de creación y el analista del alta. Se agrupa por el estado que tiene hoy.'}
      </p>}
      {(desde || hasta) && <div className={styles.altasHeader}>
        <button type="button" onClick={() => { setDesde(''); setHasta(''); }}>Limpiar fechas</button>
      </div>}
      {rangoInvalido ? <p role="alert">La fecha inicial debe ser anterior o igual a la fecha final.</p>
        : modo !== 'inicial' && loading ? <p role="status">Consultando registros…</p>

        : <>
      <div className={styles.resumen}>
      <table>
        <thead><tr><th>{titulo}</th><th>{operaciones ? 'Operaciones' : 'Altas'}</th><th>{operaciones ? 'Última operación' : 'Última alta (hora argentina)'}</th><th>{modo === 'inicial' ? 'Monto inicial' : 'Monto actual'}</th></tr></thead>
        <tbody>
          {visibles.map(e => {
            const grupo = filtradas.filter(a => a.estado === e);
            const fecha = grupo[0]?.fecha;
            return <tr key={e}>
              <th scope="row">{e}</th>
              <td>{grupo.length}</td>
              <td>{fecha ? <time dateTime={fecha}>{mostrarFecha(fecha)}</time> : '—'}</td>
              <td className={styles.monto}>{totalMonto(grupo)}</td>
            </tr>;
          })}
        </tbody>
        <tfoot><tr><th scope="row">Total</th><td>{filtradas.length}</td><td /><td className={styles.monto}>{totalMonto(filtradas)}</td></tr></tfoot>
      </table>
      </div>
      {filtradas.length
        ? <DetalleAltas key={JSON.stringify([modo, analistasElegidos, seleccionados, desde, hasta])} altas={filtradas} titulo={titulo} operaciones={operaciones} />
        : <p role="status">No hay registros para estos filtros.</p>}
      </>}
    </>
  );
}

export default function UltimasAltas() {
  const { refresh } = useRegistros();
  const [altas, setAltas] = useState<Alta[]>();
  const [error, setError] = useState(false);
  const [version, setVersion] = useState(0);
  const [cargando, setCargando] = useState(true);

  useEffect(() => {
    const controller = new AbortController();
    cargarAltas(controller.signal)
      .then(result => { if (!controller.signal.aborted) setAltas(result); })
      .catch(() => { if (!controller.signal.aborted) setError(true); })
      .finally(() => { if (!controller.signal.aborted) setCargando(false); });
    return () => controller.abort();
  }, [version]);

  return (
    <section className={styles.altas} aria-labelledby="titulo-altas">
      <div className={styles.altasHeader}>
        <h2 id="titulo-altas" className={styles.reportTitle}>Altas y operaciones por analista y estado</h2>
        <button type="button" disabled={cargando} onClick={() => {
          refresh();
          setCargando(true);
          setError(false);
          setVersion(v => v + 1);
        }}>
          <RefreshCw size={14} /> Actualizar
        </button>
      </div>
      {error && <p role="alert">No se pudieron actualizar las altas. Volvé a intentar.</p>}
      {cargando && <p role="status">Consultando altas…</p>}
      {altas && <InformeAltas altas={altas} />}
    </section>
  );
}

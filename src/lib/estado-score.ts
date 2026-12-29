export const ESTADOS = [
  'proyeccion', 'venta', 'en seguimiento', 'score bajo',
  'afectaciones', 'derivado / aprobado cc', 'derivado / rechazado cc',
];

export const LOTE_ESTADOS = 30;
export const LIMITE_SCORE_BAJO = 550;

export type FilaScore = {
  id: string;
  nombre: string;
  analista: string;
  fecha: string | null;
  puntaje: number | null;
  estado: string;
  updated_at: string | null;
};

export function motivoExclusion(fila: FilaScore, destino: string) {
  if (!fila.updated_at) return 'Sin fecha de actualización';
  if (fila.estado === destino) return 'Ya tiene ese estado';
  if (destino === 'score bajo') {
    if (fila.puntaje == null) return 'Sin score';
    if (fila.puntaje < 0 || fila.puntaje >= LIMITE_SCORE_BAJO) return 'Fuera del rango 0–549';
  }
  return '';
}

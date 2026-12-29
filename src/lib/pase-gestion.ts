// No truncar CUIT/CUIL largos. Un identificador incompleto no habilita un pase.
export function cuilDeGestion(valor: string | null | undefined) {
  const digitos = (valor ?? '').replace(/[.\s-]/g, '');
  return /^\d{11}$/.test(digitos) && !/^(\d)\1+$/.test(digitos) ? digitos : '';
}

export function patronCuil(cuil: string) {
  if (!/^\d{11}$/.test(cuil)) throw new Error('CUIL inválido');
  return '^[^0-9]*' + cuil.split('').join('[^0-9]*') + '[^0-9]*$';
}

export const TAMANO_LOTE = 20;

export function enRangoScore(score: number | undefined | null, minimo: string, maximo: string) {
  if (!minimo && !maximo) return true;
  return score != null && Number.isFinite(score)
    && (!minimo || score >= Number(minimo))
    && (!maximo || score <= Number(maximo));
}

// Las gestiones se muestran de más reciente a más antigua.
export function clasificarPase<T extends { cuil: string; nombre: string }>(filas: T[], existentes: Set<string>) {
  const nuevos: T[] = [];
  const vistos = new Set<string>();
  let registrados = 0, repetidos = 0, incompletos = 0;
  for (const fila of filas) {
    const cuil = cuilDeGestion(fila.cuil);
    if (!cuil || !fila.nombre.trim()) incompletos++;
    else if (existentes.has(cuil)) registrados++;
    else if (vistos.has(cuil)) repetidos++;
    else {
      vistos.add(cuil);
      nuevos.push(fila);
    }
  }
  return { nuevos, registrados, repetidos, incompletos };
}

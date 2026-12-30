import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { clasificarPase, cuilDeGestion, enRangoScore, patronCuil, revisarCuiles, TAMANO_LOTE } from '../src/lib/pase-gestion.ts';

const require = createRequire(import.meta.url);
const { NextRequest } = require('next/server');
const cuil = '20123456789';
const datos = {
  cuil, nombre: 'Cliente de prueba', analista: 'Prueba', estado: 'proyeccion',
  puntaje: 600, fecha: '2026-12-01', fecha_score: null, monto: null, comentarios: '',
};

// Cargar los handlers de Next con un cliente en memoria. Nunca conectar a Supabase.
function handler(ruta, db) {
  const source = readFileSync(new URL('../src/app/api/admin/' + ruta + '/route.ts', import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  function dependencia(id) {
    if (id === '@/lib/supabase') return { supabase: db };
    if (id === '@/types') return require('../src/types/index.ts');
    if (id.startsWith('@/lib/')) return require('../src/' + id.slice(2) + '.ts');
    return require(id);
  }
  new Function('require', 'exports', outputText)(dependencia, exports);
  return exports;
}

test('el CUIL admite separadores sin truncar ni confundir identidades', () => {
  const patron = new RegExp(patronCuil(cuil));
  for (const valor of [cuil, '20-12.345.678-9', ' 20 12345678 9 ']) {
    assert.equal(cuilDeGestion(valor), cuil);
    assert.ok(patron.test(valor));
  }
  for (const valor of ['', '00000000000', cuil + '0', cuil.slice(1), 'ABC' + cuil, null]) {
    assert.equal(cuilDeGestion(valor), '');
  }
  assert.ok(!patron.test(cuil + '0'));
  assert.ok(!patron.test('20123456780'));
});

test('revisión por CUIL incluye coincidencias externas, agrupa por cantidad y no agrega seleccionados', () => {
  const registros = [
    '20-12345678-9', '20123456789', '20 12345678 9',
    '27123456780', '27-12.345.678-0',
    ...Array(5).fill('20333333333'), '20444444444', '20444444444',
    '20555555555', null, '', '00000000000',
  ].map((cuil, id) => ({ cuil, id: String(id) }));
  const ids = new Set(['0', '1', '3', '7', '12', '13', '14', '15']);
  const { repetidos, sinCuil, cantidades } = revisarCuiles(registros, ids);
  assert.deepEqual(repetidos.map(g => g.filas.length), [5, 3, 2]);
  assert.deepEqual(repetidos[1].filas.map(f => f.id), ['0', '1', '2']);
  assert.deepEqual([...cantidades], [[5, 1], [3, 1], [2, 1]]);
  assert.deepEqual(sinCuil.map(r => r.id), ['13', '14', '15']);
  assert.equal(ids.has('2'), false);
  assert.equal(revisarCuiles(registros, new Set(['12'])).repetidos.length, 0);
});

test('score en pase masivo incluye los extremos y omite faltantes al filtrar', () => {
  const scores = [null, undefined, 0, 549, 599, 600, 601, 700, 701];
  const filtrar = (min, max) => scores.filter(s => enRangoScore(s, min, max));
  assert.deepEqual(filtrar('600', ''), [600, 601, 700, 701]);
  assert.deepEqual(filtrar('601', '700'), [601, 700]);
  assert.deepEqual(filtrar('', '549'), [0, 549]);
  assert.deepEqual(filtrar('700', '600'), []);
  assert.deepEqual(filtrar('', ''), scores);
});

test('selección masiva conserva la gestión más reciente y excluye duplicados entre páginas', () => {
  const filas = Array.from({ length: 110 }, (_, i) => ({ ...datos, cuil: String(20000000001 + i) }));
  filas.push({ ...datos, cuil: '20-00000000-1', nombre: 'Anterior' }, { ...datos, nombre: '' }, { ...datos, cuil: '' });
  const resumen = clasificarPase(filas, new Set([filas[1].cuil]));
  assert.equal(resumen.nuevos.length, 109);
  assert.equal(resumen.nuevos[0].nombre, datos.nombre);
  assert.equal(resumen.registrados, 1);
  assert.equal(resumen.repetidos, 1);
  assert.equal(resumen.incompletos, 2);
});

test('solo admin, comprobación sin escritura y bloqueo definitivo de duplicados', async t => {
  const anterior = process.env.ADMIN_PASSWORD;
  process.env.ADMIN_PASSWORD = 'clave-ficticia-para-test';
  t.after(() => {
    if (anterior === undefined) delete process.env.ADMIN_PASSWORD;
    else process.env.ADMIN_PASSWORD = anterior;
  });
  const filas = new Map();
  const vinculados = { bitacora_notas: new Set(), recordatorios: new Set() };
  let version = 0;
  const auditoria = [];
  let falla = false;
  const db = {
    from(tabla) {
      if (tabla === 'auditoria') return { insert: rows => { auditoria.push(...rows); return { error: null }; } };
      if (tabla in vinculados) return { select: () => ({ in: (campo, ids) => {
        assert.equal(campo, 'registro_id');
        const data = ids.filter(id => vinculados[tabla].has(id)).map(registro_id => ({ registro_id }));
        return { data, count: data.length, error: falla };
      } }) };
      assert.equal(tabla, 'registros');
      return {
        delete: () => ({ or: condiciones => ({ select: () => {
          const data = [...filas.values()].filter(r => condiciones.includes(
            'and(id.eq.' + r.id + ',created_at.eq.' + r.created_at + ',updated_at.eq.' + r.updated_at + ')'));
          data.forEach(r => filas.delete(r.id));
          return { data };
        } }) }),
        select: () => ({
          filter: (campo, operador, patron) => {
            assert.equal(campo, 'cuil');
            assert.equal(operador, 'match');
            const data = [...filas.values()].filter(r => new RegExp(patron).test(r.cuil));
            return { error: falla, data, count: data.length, limit: () => ({ error: falla, data }) };
          },
        }),
        upsert: (rows, opciones) => ({ select: () => {
          assert.equal(opciones.ignoreDuplicates, true);
          const fecha = new Date(++version * 1000).toISOString();
          const data = rows.filter(r => !filas.has(r.id)).map(r => ({ ...r, created_at: fecha, updated_at: fecha }));
          data.forEach(r => filas.set(r.id, r));
          return { data };
        } }),
        insert: row => ({ select: () => ({ single: () => {
          if (filas.has(row.id)) return { error: { code: '23505' } };
          filas.set(row.id, row);
          return { data: row };
        } }) }),
      };
    },
  };
  const login = handler('login', db);
  const pase = handler('pase-gestion', db);
  const request = (body, cookie = '') => new NextRequest('http://localhost/api/admin/' +
    (body.password ? 'login' : 'pase-gestion'), { method: 'POST', headers: { cookie }, body: JSON.stringify(body) });
  assert.equal((await pase.POST(request(datos))).status, 401);
  const sesion = await login.POST(request({ password: process.env.ADMIN_PASSWORD }));
  const cookie = sesion.headers.get('set-cookie').split(';')[0];
  const enviar = body => pase.POST(request(body, cookie));
  assert.equal((await pase.POST(request(datos, cookie + 'x'))).status, 401);
  assert.equal((await enviar({ ...datos, cuil: '' })).status, 400);
  assert.equal((await enviar({ ...datos, estado: '' })).status, 400);
  assert.equal((await enviar({ comprobar: true, cuil })).status, 200);
  falla = true;
  assert.equal((await enviar(datos)).status, 503);
  assert.equal(filas.size, 0);
  falla = false;
  filas.set('previo', { cuil: '20-12.345.678-9' });
  assert.equal((await enviar(datos)).status, 409);
  assert.equal((await enviar({ comprobar: true, cuil })).status, 409);
  assert.equal(filas.size, 1);
  filas.clear();
  const simultaneos = await Promise.all([enviar(datos), enviar({ ...datos, cuil: '20-12345678-9' })]);
  assert.deepEqual(simultaneos.map(r => r.status).sort(), [201, 409]);
  assert.equal(filas.size, 1);
  assert.equal([...filas.values()][0].cuil, cuil);
  assert.equal((await enviar({ ...datos, cuil: '27123456780' })).status, 201);
  const otro = { ...datos, cuil: '27222222222' };
  const lote = [datos, otro, { ...otro, cuil: '27-22222222-2' }];
  assert.equal((await pase.POST(request({ lote }))).status, 401);
  assert.equal((await enviar({ lote: Array(TAMANO_LOTE + 1).fill(datos) })).status, 400);
  falla = true;
  assert.equal((await enviar({ lote })).status, 503);
  falla = false;
  const { recibo, ...resumen } = await (await enviar({ lote })).json();
  assert.deepEqual(resumen, { creados: 1, sinAuditoria: 0 });
  assert.deepEqual(await (await enviar({ lote })).json(), { creados: 0, sinAuditoria: 0 });
  assert.equal(filas.size, 3);
  assert.equal(auditoria.length, 1);
  assert.equal(auditoria[0].cuil, otro.cuil);
  assert.equal(auditoria[0].accion, 'Creación');
  const deshacer = comprobante => pase.DELETE(request({ recibo: comprobante }, cookie));
  assert.equal((await pase.DELETE(request({ recibo }))).status, 401);
  assert.equal((await deshacer('x' + recibo)).status, 400);
  falla = true;
  assert.equal((await deshacer(recibo)).status, 503);
  falla = false;
  assert.equal(filas.size, 3);
  assert.deepEqual(await (await deshacer(recibo)).json(), { revertidos: 1, omitidos: 0, sinAuditoria: 0 });
  assert.equal(filas.size, 2);
  assert.equal(auditoria[1].campo_modificado, 'Pase masivo revertido');
  assert.equal(auditoria[1].valor_anterior, auditoria[0].fecha_hora);
  const siguiente = await (await enviar({ lote: [otro, ...[1,2,3].map(n => ({ ...datos, cuil: String(27000000000+n) }))] })).json();
  assert.equal(siguiente.creados, 4);
  assert.equal((await (await deshacer(recibo)).json()).revertidos, 0);
  const [editado, nota, aviso] = [...filas.values()].slice(-3);
  editado.updated_at = new Date().toISOString();
  vinculados.bitacora_notas.add(nota.id);
  vinculados.recordatorios.add(aviso.id);
  assert.deepEqual(await (await deshacer(siguiente.recibo)).json(), { revertidos: 1, omitidos: 3, sinAuditoria: 0 });
  assert.equal(filas.size, 5);
  for (const r of [editado, nota, aviso]) assert.ok(filas.has(r.id));
});

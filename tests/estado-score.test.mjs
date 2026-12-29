import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import ts from 'typescript';
import { ESTADOS, motivoExclusion } from '../src/lib/estado-score.ts';

const require = createRequire(import.meta.url);
const { NextRequest } = require('next/server');
const fecha = '2026-12-01T12:30:00.123456+00:00';
const nueva = '2026-12-02T15:30:00.123456+00:00';

test('los siete estados son destinos y score bajo acepta únicamente 0 a 549', () => {
  const fila = { estado: 'proyeccion', updated_at: fecha, puntaje: 549 };
  assert.equal(ESTADOS.length, 7);
  for (const origen of ESTADOS) {
    for (const destino of ESTADOS) {
      assert.equal(Boolean(motivoExclusion({ ...fila, estado: origen }, destino)), origen === destino);
    }
  }
  for (const puntaje of [null, -1, 550, 700]) assert.ok(motivoExclusion({ ...fila, puntaje }, 'score bajo'));
  assert.equal(motivoExclusion({ ...fila, puntaje: 0 }, 'score bajo'), '');
  assert.ok(motivoExclusion({ ...fila, updated_at: null }, 'venta'));
});

test('cambio masivo, auditoría y reversión respetan el estado, el puntaje y la versión revisada', async () => {
  const registros = [549, 550, 200, 500, 320].map((puntaje, i) => ({
    id: '00000000-0000-8000-a000-00000000000' + i, estado: 'proyeccion', puntaje, updated_at: fecha,
  }));
  const filas = registros.map(({ id, updated_at }) => ({ id, updated_at }));
  registros[2].estado = 'venta';
  registros[3].updated_at = nueva;
  const auditoria = [];
  const db = { from(tabla) {
    if (tabla === 'auditoria') return { insert(rows) { auditoria.push(...rows); return {}; } };
    assert.equal(tabla, 'registros');
    let elegidos = registros;
    let cambios;
    return {
      update(patch) { assert.deepEqual(Object.keys(patch), ['estado']); cambios = patch; return this; },
      eq(k, v) { elegidos = elegidos.filter(r => r[k] === v); return this; },
      gte(k, v) { elegidos = elegidos.filter(r => r[k] >= v); return this; },
      lt(k, v) { elegidos = elegidos.filter(r => r[k] < v); return this; },
      or(exp) {
        elegidos = elegidos.filter(r => exp.includes('and(id.eq.' + r.id + ',updated_at.eq.' + r.updated_at + ')'));
        return this;
      },
      select() {
        elegidos.forEach(r => Object.assign(r, cambios, { updated_at: nueva }));
        return { data: elegidos };
      },
    };
  } };
  const src = readFileSync(new URL('../src/app/api/admin/estado-score/route.ts', import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
  const mocks = {
    '@/lib/admin-pase': { cookiePase: 'admin_pase', paseAutorizado: valor => valor === 'prueba' },
    '@/lib/supabase': { supabase: db },
    '@/lib/estado-score': require('../src/lib/estado-score.ts'),
  };
  const api = {};
  new Function('require', 'exports', outputText)(id => mocks[id] ?? require(id), api);
  const enviar = (body, admin = true) => api.POST(new NextRequest('http://localhost/api/admin/estado-score', {
    method: 'POST', body: JSON.stringify(body), headers: { cookie: admin ? 'admin_pase=prueba' : '' },
  }));
  const payload = { origen: 'proyeccion', destino: 'score bajo', filas };
  assert.equal((await enviar(payload, false)).status, 401);
  assert.equal((await enviar({ ...payload, destino: 'otro' })).status, 400);
  assert.equal((await enviar({ ...payload, destino: payload.origen })).status, 400);
  assert.equal((await enviar({ ...payload, filas: [] })).status, 400);
  const resultado = await (await enviar(payload)).json();
  assert.equal(resultado.actualizados.length, 2);
  assert.deepEqual(registros.map(r => r.estado), ['score bajo', 'proyeccion', 'venta', 'proyeccion', 'score bajo']);
  assert.equal(auditoria.length, 2);
  assert.equal(auditoria[0].valor_anterior, 'proyeccion');
  registros[4].updated_at = '2026-12-03T13:00:00Z';
  const undo = await (await enviar({ origen: payload.destino, destino: payload.origen, filas: resultado.actualizados })).json();
  assert.equal(undo.actualizados.length, 1);
  assert.equal(registros[0].estado, 'proyeccion');
  assert.equal(registros[4].estado, 'score bajo');
  assert.equal(auditoria.length, 3);
});

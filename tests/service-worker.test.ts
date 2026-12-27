import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import * as intake from '../src/share-intake.ts';

// Exercise the real SW event handlers without replacing their intake logic.
// Workbox lifecycle/cache integration still requires the separate browser suite.
async function worker() {
  const handlers = new Map<string, ((event: any) => void)[]>();
  let fetchCalls = 0;
  const self = {
    registration: { scope: 'https://example.invalid/home-finances/' }, __WB_MANIFEST: [],
    addEventListener(type: string, handler: (event: any) => void) { handlers.set(type, [...handlers.get(type) ?? [], handler]); },
    skipWaiting: async () => {},
  };
  const source = await readFile(new URL('../src/sw.ts', import.meta.url), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const deps: Record<string, unknown> = {
    'workbox-core': { clientsClaim() {} },
    'workbox-precaching': { precacheAndRoute() {}, cleanupOutdatedCaches() {}, createHandlerBoundToURL() { return () => {}; } },
    'workbox-routing': { NavigationRoute: class {}, registerRoute() {} },
    './share-intake': intake,
  };
  runInNewContext(code, { self, exports: {}, URL, Response, setTimeout() {},
    require(name: string) { if (!(name in deps)) throw new Error('Unexpected dependency'); return deps[name]; },
    fetch() { fetchCalls++; throw new Error('Unexpected network request'); },
  });
  return {
    async request(request: Request) {
      let response: Promise<Response> | undefined;
      for (const handle of handlers.get('fetch') ?? []) handle({ request, respondWith(value: Promise<Response>) { assert.equal(response, undefined); response = value; } });
      return response ? await response : null;
    },
    message(type: string, id: string, owner = 'a', url = 'https://example.invalid/home-finances/') {
      let response: any;
      for (const handle of handlers.get('message') ?? []) handle({ data: { type, id }, source: { id: owner, url }, ports: [{ postMessage(value: any) { response = value; } }] });
      return response;
    },
    networkCalls: () => fetchCalls,
  };
}
test('SW POST intercept: opaque redirect, owned RAM handoff, ack, no network', async () => {
  const sw = await worker();
  const form = new FormData(); form.set('text', 'Оплата 50р Карта*9012 Тест Баланс 100р 12:00');
  const response = await sw.request(new Request('https://example.invalid/home-finances/receive-share', { method: 'POST', body: form }));
  assert.equal(response?.status, 303);
  const location = new URL(response!.headers.get('location')!);
  assert.equal(location.pathname, '/home-finances/');
  assert.deepEqual([...location.searchParams.keys()], ['share']);
  const id = location.searchParams.get('share')!;
  assert.equal(sw.message('TAKE_SHARE', id, 'evil', 'https://example.invalid/another-app/'), undefined);
  assert.equal(sw.message('TAKE_SHARE', id).payload.text, form.get('text'));
  assert.equal(sw.message('TAKE_SHARE', id, 'b').payload, null);
  assert.equal(sw.message('ACK_SHARE', id).ok, true);
  assert.equal(sw.message('TAKE_SHARE', id).payload, null);
  assert.equal(sw.networkCalls(), 0);
});
test('SW malformed and unrecognized POST fail locally, never to static hosting', async () => {
  const sw = await worker();
  for (const path of ['receive-share?text=unsafe', 'other-path']) {
    const response = await sw.request(new Request(`https://example.invalid/home-finances/${path}`, { method: 'POST', body: 'private' }));
    assert.equal(response?.status, 400);
    assert.ok(!(await response!.text()).includes('private'));
  }
  const response = await sw.request(new Request('https://example.invalid/home-finances/receive-share', { method: 'POST', body: 'private' }));
  assert.equal(new URL(response!.headers.get('location')!).searchParams.get('share-error'), 'invalid');
  assert.equal(sw.networkCalls(), 0);
});

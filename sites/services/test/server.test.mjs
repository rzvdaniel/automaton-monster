import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createServer } = require('../server.js');

test('serves health and services homepage', async () => {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const health = await fetch(`http://127.0.0.1:${port}/health`);
    assert.equal(health.status, 200);
    assert.equal(await health.text(), 'ok');

    const bad = await fetch(`http://127.0.0.1:${port}//`);
    assert.equal(bad.status, 400);

    const home = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(home.status, 200);
    const html = await home.text();
    assert.match(html, /Automaton Services/);
    assert.match(html, /Migrate &amp; Handover/);
    assert.match(html, /Razvan/);
    assert.match(html, /razvan\.predescu@automaton\.monster/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

// Fake only the provider and the delivery boundary. Pi runs its real agent loop,
// including a terminating PI WEB tool, and the real companion/backend handshake.
export async function simulateDelivery(root, pkg) {
  await rename(join(pkg, 'server.js'), join(pkg, 'original.js'));
  await writeFile(join(pkg, 'server.js'), `
    import { createPeer } from './original.js';
    import { appendFileSync } from 'node:fs';
    export default { apiVersion: 5, name: 'Push notifications', activate(ctx) {
      const peer = createPeer(ctx, async (_, body) => appendFileSync('${root}/received', body+'\\n'));
      return { peer: { request(req) {
        if (req.operation === 'subscribe') return peer.request({ ...req, input: { ...req.input, origin: 'https://notify.example' } });
        return peer.request(req);
      } } };
    } };
  `);
}

export async function prepare(agent, pkg) {
  const model = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const last = JSON.parse(body).messages.at(-1);
    const prompt = last.role === 'user' ? JSON.stringify(last.content) : '';
    if (prompt.includes('model-error')) {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Fixture model failure' } }));
      return;
    }
    const ask = prompt.includes('need-input');
    console.log('Local fixture:', last.role, ask ? 'request tool' : 'reply');
    const delta = ask ? { role: 'assistant', tool_calls: [{ index: 0, id: 'call-1', type: 'function',
      function: { name: 'request_human_intervention', arguments: JSON.stringify({ reason: 'Review fixture' }) } }] }
      : { role: 'assistant', content: 'Finished' };
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const choice of [{ delta }, { delta: {}, finish_reason: ask ? 'tool_calls' : 'stop' }]) {
      res.write(`data: ${JSON.stringify({ id: 'demo', model: 'mock', object: 'chat.completion.chunk', choices: [{ index: 0, ...choice }] })}\n\n`);
    }
    res.end('data: [DONE]\n\n');
  }).listen(0, '127.0.0.1');
  await once(model, 'listening');
  await writeFile(join(agent, 'settings.json'), JSON.stringify({ packages: [pkg], defaultProvider: 'fixture', defaultModel: 'mock' }));
  await writeFile(join(agent, 'models.json'), JSON.stringify({ providers: { fixture: {
    baseUrl: `http://127.0.0.1:${model.address().port}/v1`, api: 'openai-completions', apiKey: 'fixture', models: [{ id: 'mock' }],
  } } }));
  return model;
}

export async function checkRuns(origin, root) {
  async function post(path, body) {
    const response = await fetch(`${origin}/api/machines/local/${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify(body),
    });
    if (!response.ok) throw Error((await response.text()).slice(0,300));
    return response.json();
  }
  const cwd = join(root, 'work');
  await mkdir(cwd);
  await post('projects', { path: cwd, create: false });
  const { id } = await post('sessions', { cwd });
  assert.ok(id, 'Expected a hosted session');
  const sessionName = 'Willow notes';
  await post(`sessions/${id}/name`, { cwd, name: sessionName });
  const expected = [{ kind: 'test', sessionName: 'Example session' }];
  for (const [text, kind] of [['finish', 'done'], ['model-error', 'failed'], ['need-input', 'input']]) {
    await post(`sessions/${id}/prompt`, { cwd, text });
    expected.push({ kind, sessionId: id, sessionName });
    let rows;
    for (let i = 0; i < 80; i++) {
      rows = (await readFile(join(root, 'received'), 'utf8')).trim().split('\n').map(row => JSON.parse(row));
      if (rows.length >= expected.length) break;
      await delay(100);
    }
    assert.deepEqual(rows, expected);
  }
  console.log('Hosted Pi completion, failure and request for input reached the push sender');
}

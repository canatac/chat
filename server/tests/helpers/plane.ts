import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

export async function planeFixture() {
  const project = randomUUID(), backlog = randomUUID(), todo = randomUUID(), owner = randomUUID(), cycle = randomUUID();
  const apiKey = randomUUID();
  const prefix = '/api/v1/workspaces/team/projects/' + project + '/';
  const items = new Map<string, Record<string, any>>();
  const cycles = [{ id: cycle, name: 'Sprint produit', start_date: '2098-01-04', end_date: '2098-01-08' }];
  const associated = new Map<string, string>();
  const writes: { path: string; body: Record<string, any> }[] = [];
  const controls = { loseCreate: false, failCycle: false, defaultOwner: false, revoked: false, paused: false };
  const page = (results: unknown[]) => ({ next_page_results: false, next_cursor: '100:1:0', results });
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, 'http://localhost');
    const send = (value: unknown, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(value));
    };
    if (req.headers['x-api-key'] !== apiKey || controls.revoked) return send({ error: 'Auth' }, 401);
    if (url.pathname === '/api/v1/workspaces/team/work-items/CHAT-77/') {
      return send({ id: owner, name: 'Ticket existant', project, sequence_id: 77, state: backlog, assignees: [] });
    }
    if (!url.pathname.startsWith(prefix)) return send({}, 404);
    const path = url.pathname.substring(prefix.length);
    let text = '';
    for await (const chunk of req) text += chunk;
    const body = text ? JSON.parse(text) : {};
    if (req.method !== 'GET') writes.push({ path, body });
    if (path === '') return send({ id: project, identifier: 'CHAT', name: 'Produit', timezone: 'Europe/Paris',
      default_assignee: controls.defaultOwner ? owner : null });
    if (path === 'states/') {
      if (!url.searchParams.has('cursor')) return send({ next_page_results: true, next_cursor: '100:1:0',
        results: [{ id: backlog, name: 'À prioriser', group: 'backlog' }] });
      return send(page([{ id: todo, name: 'Prêt', group: 'unstarted' }]));
    }
    if (path === 'project-members-lite/') return send(page([
      { id: owner, display_name: 'Membre projet', role: 15, is_active: true, is_bot: false },
      { id: randomUUID(), display_name: 'Visiteur', role: 5, is_active: true },
      { id: randomUUID(), display_name: 'Ancien', role: 20, is_active: false },
    ]));
    if (path === 'cycles/' && req.method === 'POST') {
      const row = { ...body, id: randomUUID() };
      cycles.push(row);
      return send(row, 201);
    }
    if (path === 'cycles/') return send(page(cycles));
    if (path === 'work-items/' && req.method === 'POST') {
      if (controls.paused) { res.setHeader('Retry-After', '45'); return send({}, 429); }
      const row = { ...body, id: randomUUID(), project, sequence_id: 101 + items.size };
      items.set(row.id, row);
      if (controls.loseCreate) { controls.loseCreate = false; res.destroy(); return; }
      return send(row, 201);
    }
    if (path === 'work-items/') {
      const external = url.searchParams.get('external_id');
      if (!external) return send(page([...items.values()]));
      const found = [...items.values()].find(x => x.external_id === external && x.external_source === url.searchParams.get('external_source'));
      return found ? send(found) : send({}, 404);
    }
    const [, id, op, item] = path.split('/');
    if (path.startsWith('work-items/') && items.has(id)) {
      if (req.method === 'PATCH') Object.assign(items.get(id)!, body);
      return send(items.get(id));
    }
    if (op === 'cycle-issues') {
      if (req.method === 'POST') {
        if (controls.failCycle) return send({}, 503);
        associated.set(body.issues[0], id);
        return send([], 201);
      }
      return associated.get(item) === id ? send({ cycle: id, issue: item }) : send({}, 404);
    }
    send({}, 404);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const env = {
    ADMIN_NAMES: 'Anne', JWT_SECRET: 'plane-app-tests-secret', FILE_STORAGE_MIN_FREE_MB: '0',
    PLANE_ROOM_ID: '1', PLANE_READ_ONLY: '0', PLANE_WORKSPACE: 'team', PLANE_PROJECT_ID: project, PLANE_API_KEY: apiKey,
    PLANE_URL: 'http://127.0.0.1:' + (server.address() as AddressInfo).port,
  };
  return { env, items, writes, controls, associated, owner, cycle, todo, backlog, close() { server.closeAllConnections(); server.close(); } };
}

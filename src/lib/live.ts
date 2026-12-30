import type { IncomingMessage, Server } from 'node:http';

import { WebSocket, WebSocketServer } from 'ws';
import { z } from 'zod';

import { config } from '../config.ts';
import { sha256 } from './crypto.ts';
import { logError } from './errors.ts';
import { findSession } from './session.ts';

export type Topic =
  | 'me'
  | 'rentals'
  | 'requests'
  | 'listings'
  | 'balance'
  | 'earnings'
  | 'fines'
  | 'cars'
  | 'chargers'
  | 'settings'
  | 'admin';

type Client = { isAdmin: boolean; userId?: string; tokenHash?: string; expiresAt?: Date };

const HELLO_WITHIN = 5_000;
const HEARTBEAT = 25_000;
const REFUSED = 4401;

const BUSY = 1013;
const MAX = { total: 10_000, perAddress: 200, perPerson: 20, newPerMinute: 300 };

const helloSchema = z.object({ token: z.string().max(200).nullable() });

const clients = new Map<WebSocket, Client>();

const send = (socket: WebSocket, topics: Topic[]) => {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ topics }));
};

const open = new Map<string, number>();
let recent = new Map<string, number>();
const add = (counts: Map<string, number>, key: string, change = 1) => {
  const count = (counts.get(key) ?? 0) + change;
  if (count > 0) counts.set(key, count);
  else counts.delete(key);
  return count;
};

function addressOf(req: IncomingMessage) {
  const forwarded = String(req.headers['x-forwarded-for'] ?? '').split(',');
  const address = config.TRUST_PROXY ? forwarded.at(-config.TRUST_PROXY)?.trim() : '';
  return address || (req.socket.remoteAddress ?? '');
}

export const live = {
  tell(userId: string, ...topics: Topic[]) {
    for (const [socket, client] of clients) if (client.userId === userId) send(socket, topics);
  },
  tellEveryone(...topics: Topic[]) {
    for (const socket of clients.keys()) send(socket, topics);
  },
  tellAdmins() {
    for (const [socket, client] of clients) if (client.isAdmin) send(socket, ['admin']);
  },
  disconnectSession(tokenHash: string) {
    for (const [socket, client] of clients) if (client.tokenHash === tokenHash) socket.close(REFUSED);
  },
  disconnect(userId: string) {
    for (const [socket, client] of clients) if (client.userId === userId) socket.close(REFUSED);
  },
};

export function startLive(server: Server) {
  const sockets = new WebSocketServer({ server, path: '/v1/live', maxPayload: 1024 });
  const newMinute = setInterval(() => (recent = new Map()), 60_000);
  sockets.on('connection', (socket, req) => {
    socket.on('error', () => socket.terminate());
    const address = addressOf(req);
    const tooMany = add(recent, address) > MAX.newPerMinute || (open.get(address) ?? 0) >= MAX.perAddress;
    if (tooMany || sockets.clients.size > MAX.total) return socket.close(BUSY);
    add(open, address);
    const tooSlow = setTimeout(() => socket.close(REFUSED), HELLO_WITHIN);
    let alive = true;
    const heartbeat = setInterval(() => {
      if (!alive) return socket.terminate();
      alive = false;
      socket.ping();
      const client = clients.get(socket);
      if (client?.expiresAt && client.expiresAt < new Date()) return socket.close(REFUSED);
      if (client) send(socket, []);
    }, HEARTBEAT);
    socket.on('pong', () => (alive = true));
    socket.on('close', () => {
      clearTimeout(tooSlow);
      clearInterval(heartbeat);
      clients.delete(socket);
      add(open, address, -1);
    });
    socket.once('message', (data) => {
      void hello(String(data))
        .then((client) => {
          clearTimeout(tooSlow);
          if (!client) return socket.close(REFUSED);
          if (socket.readyState !== WebSocket.OPEN) return;
          const mine = [...clients.values()].filter(({ userId }) => userId && userId === client.userId);
          if (mine.length >= MAX.perPerson) return socket.close(BUSY);
          clients.set(socket, client);
          send(socket, []);
        })
        .catch((error) => {
          logError(error);
          socket.close(1011);
        });
    });
  });
  return () => {
    clearInterval(newMinute);
    for (const socket of sockets.clients) socket.terminate();
    sockets.close();
  };
}

async function hello(text: string): Promise<Client | null> {
  let message: unknown;
  try {
    message = JSON.parse(text);
  } catch {
    return null;
  }
  const { data } = helloSchema.safeParse(message);
  if (!data) return null;
  if (data.token === null) return { isAdmin: false };
  const found = await findSession(data.token);
  if (!found) return null;
  const { user, session } = found;
  return {
    isAdmin: user.role === 'admin',
    userId: user.id,
    tokenHash: sha256(data.token),
    expiresAt: session.expiresAt,
  };
}

import type { Server } from 'node:http';

import { WebSocket, WebSocketServer } from 'ws';
import { z } from 'zod';

import { findSession } from './session.ts';

/** Names what changed. The app then asks for the new data itself, so nothing private is sent here. */
export type Topic = 'me' | 'rentals' | 'requests' | 'listings' | 'balance' | 'cars' | 'chargers' | 'admin';

type Client = { userId?: string; isAdmin: boolean };

const HELLO_WITHIN = 5_000;
/** Also shows the app that the connection is alive. */
const HEARTBEAT = 25_000;
/** The app asks for its data again, and learns there that it is signed out. */
const REFUSED = 4401;

const helloSchema = z.object({ token: z.string().max(200).nullable() });

/** The people connected to this process. Several servers would need to pass the news between them. */
const clients = new Map<WebSocket, Client>();

const send = (socket: WebSocket, topics: Topic[]) => {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ topics }));
};

/** Call these after the change is saved. */
export const live = {
  tell(userId: string, ...topics: Topic[]) {
    for (const [socket, client] of clients) if (client.userId === userId) send(socket, topics);
  },
  /** Guests too. */
  tellEveryone(...topics: Topic[]) {
    for (const socket of clients.keys()) send(socket, topics);
  },
  tellAdmins() {
    for (const [socket, client] of clients) if (client.isAdmin) send(socket, ['admin']);
  },
  /** For when the person's sessions end. */
  disconnect(userId: string) {
    for (const [socket, client] of clients) if (client.userId === userId) socket.close(REFUSED);
  },
};

/** Accepts sockets at `/v1/live`. The first message is `{ token }`, with null for guests. */
export function startLive(server: Server) {
  const sockets = new WebSocketServer({ server, path: '/v1/live', maxPayload: 1024 });
  sockets.on('connection', (socket) => {
    const tooSlow = setTimeout(() => socket.close(REFUSED), HELLO_WITHIN);
    let alive = true;
    const heartbeat = setInterval(() => {
      if (!alive) return socket.terminate();
      alive = false;
      socket.ping();
      if (clients.has(socket)) send(socket, []);
    }, HEARTBEAT);
    socket.on('pong', () => (alive = true));
    socket.on('error', () => socket.terminate());
    socket.on('close', () => {
      clearTimeout(tooSlow);
      clearInterval(heartbeat);
      clients.delete(socket);
    });
    // The token is not in the address, because addresses end up in logs.
    socket.once('message', (data) => {
      void hello(String(data))
        .then((client) => {
          clearTimeout(tooSlow);
          if (!client) return socket.close(REFUSED);
          if (socket.readyState !== WebSocket.OPEN) return;
          clients.set(socket, client);
          send(socket, []);
        })
        .catch((error) => {
          console.error(error);
          socket.close(1011);
        });
    });
  });
  return () => {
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
  const user = await findSession(data.token);
  return user ? { userId: user.id, isAdmin: user.role === 'admin' } : null;
}

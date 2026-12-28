import type { INestApplicationContext } from '@nestjs/common';
import { IoAdapter } from '@nestjs/platform-socket.io';
import { realtimePath } from '@saas/contracts';
import type { Server, ServerOptions } from 'socket.io';

/** Socket.IO with only what this product uses. */
export class LiveAdapter extends IoAdapter {
  constructor(
    app: INestApplicationContext,
    private readonly origins: readonly string[],
  ) {
    super(app);
  }

  override createIOServer(port: number | undefined, options?: ServerOptions): Server {
    return super.createIOServer(port, {
      ...options,
      path: realtimePath,
      // Without the fallback to polling, any instance can take any connection.
      transports: ['websocket'],
      serveClient: false,
      // Requests are a few IDs. The default of 1 MB would be a gift to an attacker.
      maxHttpBufferSize: 10_000,
      // How long a connection may stay open without signing in.
      connectTimeout: 10_000,
      // Browsers do not apply CORS to WebSockets, but they do say which page is connecting. Other programs do not.
      allowRequest: ({ headers: { origin } }, decide) => {
        decide(null, origin === undefined || this.origins.includes(origin));
      },
    } as ServerOptions);
  }
}

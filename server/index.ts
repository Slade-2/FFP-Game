import { createServer as createHttpServer } from 'node:http';
import path from 'node:path';
import express from 'express';
import { Server } from 'socket.io';
import { GameDatabase } from './db';
import type { RoomMode } from './game';
import type { HoldemAction } from './holdemHand';
import { clientIp, EMOTE_COOLDOWN_MS, RoomManager, type RoomKind } from './room';
import type { Card } from './rules';
import type { TributeAction } from './tribute';

type Ack = (response: Record<string, unknown>) => void;

interface RoomCreatePayload {
  nickname?: string;
  mode?: RoomMode;
  playerToken?: string;
  withBots?: boolean;
}

interface RoomJoinPayload {
  roomId?: string;
  nickname?: string;
  playerToken?: string;
  spectator?: boolean;
}

interface GamePlayPayload {
  cards?: Card[];
}

interface GameCallPayload {
  r?: number;
  s?: number;
}

interface AppServerOptions {
  dbPath?: string;
  callTimeoutMs?: number;
  playTimeoutMs?: number;
  quickPassTimeoutMs?: number;
  botActionDelayMs?: number;
  rematchTimeoutMs?: number;
}

export function createAppServer(options: AppServerOptions = {}) {
  const botActionDelayMs = options.botActionDelayMs
    ?? (process.env.BOT_ACTION_DELAY_MS === undefined
      ? undefined
      : Number(process.env.BOT_ACTION_DELAY_MS));
  const app = express();
  const httpServer = createHttpServer(app);
  const io = new Server(httpServer, {
    maxHttpBufferSize: 16 * 1024,
  });
  const database = new GameDatabase(options.dbPath ?? process.env.DB_PATH);
  const rooms = new RoomManager(io, database, {
    callTimeoutMs: options.callTimeoutMs
      ?? Number(process.env.CALL_TIMEOUT_MS ?? 30_000),
    playTimeoutMs: options.playTimeoutMs
      ?? Number(process.env.PLAY_TIMEOUT_MS ?? 30_000),
    quickPassTimeoutMs: options.quickPassTimeoutMs
      ?? Number(process.env.QUICK_PASS_TIMEOUT_MS ?? 5_000),
    botActionDelayMs,
    rematchTimeoutMs: options.rematchTimeoutMs
      ?? Number(process.env.REMATCH_TIMEOUT_MS ?? 30_000),
  });

  app.disable('x-powered-by');
  app.use((_request, response, next) => {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Content-Security-Policy', [
      "default-src 'self'", "connect-src 'self' ws: wss:", "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data:", "font-src 'self' data:", "object-src 'none'", "frame-ancestors 'none'",
      "base-uri 'none'",
    ].join('; '));
    next();
  });

  app.get('/api/health', (_request, response) => {
    response.json({ ok: true });
  });

  app.get('/api/leaderboard', (request, response) => {
    const players = database.leaderboard();
    response.json({
      ok: true,
      players: request.query.profiles === '1' ? players : players.map(({ nickname, score }) => ({ nickname, score })),
    });
  });

  app.get('/api/stats/:id', (request, response) => {
    const stats = database.publicStats(request.params.id);
    response.setHeader('Cache-Control', 'no-store');
    response.status(stats ? 200 : 404).json({ ok: Boolean(stats), stats });
  });

  app.get('/api/stats', (request, response) => {
    const header = request.get('authorization');
    const player = header?.startsWith('Bearer ') && database.authenticate(header.slice(7));
    response.setHeader('Cache-Control', 'no-store');
    response.status(player ? 200 : 401).json({ ok: Boolean(player), stats: player && database.stats(player) });
  });

  app.get('/api/matches', (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    const header = request.get('authorization');
    const token = header?.startsWith('Bearer ')
      ? header.slice(7)
      : typeof request.query.token === 'string' ? request.query.token : '';
    const player = database.authenticate(token);
    response.json({
      ok: Boolean(player),
      matches: player ? database.listMatches(player.token) : [],
    });
  });

  const clientDist = path.resolve(__dirname, '../client');
  app.use('/assets', express.static(path.join(clientDist, 'assets'), {
    maxAge: '1y', immutable: true, fallthrough: false,
  }));
  app.use(express.static(clientDist));
  app.get(/.*/, (_request, response) => {
    response.sendFile(path.join(clientDist, 'index.html'));
  });

  const bindAttempts = new Map<string, number[]>();

  io.on('connection', (socket) => {
    const entry: RoomKind = socket.handshake.query.entry === 'test' ? 'test' : 'normal';

    socket.on('identity:check', (payload: { playerToken?: unknown }, ack?: Ack) => {
      handleAction(ack, () => {
        if (socket.data.roomId) throw new Error('请先退出当前房间');
        const player = database.authenticate(payload?.playerToken);
        if (!player) throw new Error('身份已失效');
        socket.data.owner = player.token;
        return { ok: true, nickname: player.nickname };
      });
    });

    socket.on('identity:issue', (payload: { playerToken?: unknown }, ack?: Ack) => {
      handleAction(ack, () => {
        const player = database.authenticate(payload?.playerToken);
        const issued = database.issueTransfer(payload?.playerToken);
        if (player && !socket.data.roomId) socket.data.owner = player.token;
        return { ok: true, ...issued };
      });
    });

    socket.on('identity:bind', (payload: { code?: unknown; next?: unknown }, ack?: Ack) => {
      handleAction(ack, () => {
        if (socket.data.roomId) throw new Error('请先退出当前房间再接管身份');
        const now = Date.now();
        const ip = clientIp(socket);
        for (const [key, times] of bindAttempts) {
          const fresh = times.filter(at => now - at < 60_000);
          if (fresh.length) bindAttempts.set(key, fresh);
          else bindAttempts.delete(key);
        }
        const recent = bindAttempts.get(ip) ?? [];
        if (recent.length >= 10) throw new Error('尝试次数过多，请稍后再试');
        bindAttempts.set(ip, [...recent, now]);
        const player = database.bindTransfer(payload?.code, payload?.next);
        rooms.revokeIdentity(player.token, socket);
        return { ok: true, nickname: player.nickname };
      });
    });

    socket.on('room:create', (payload: RoomCreatePayload = {}, ack?: Ack) => {
      handleAction(ack, () => {
        const nickname = payload.nickname ?? '';
        const mode = payload.mode ?? 'dahua';
        return {
          ok: true,
          ...rooms.createRoom(socket, nickname, mode, payload.playerToken, {
            kind: entry,
            withBots: payload.withBots === true,
          }),
        };
      });
    });

    socket.on('room:join', (payload: RoomJoinPayload = {}, ack?: Ack) => {
      handleAction(ack, () => {
        if (!payload.roomId) {
          throw new Error('缺少房号');
        }
        return {
          ok: true,
          ...rooms.joinRoom(
            socket,
            payload.roomId,
            payload.nickname ?? '',
            payload.playerToken,
            entry,
            payload.spectator === true,
          ),
        };
      });
    });

    socket.on('room:sit', (payload: { playerToken?: string }, ack?: Ack) => {
      handleAction(ack, () => ({ ok: true, ...rooms.sit(socket, payload?.playerToken) }));
    });

    socket.on('chat:send', (payload: { text?: unknown; roomId?: string }, ack?: Ack) => {
      handleAction(ack, () => {
        rooms.sendChat(socket, payload?.text, payload?.roomId);
        return { ok: true };
      });
    });

    socket.on('interaction:throw', (payload: { roomId: string; kind: unknown; target: number }, ack?: Ack) => {
      handleAction(ack, () => {
        rooms.interact(socket, payload?.roomId, payload?.kind, payload?.target);
        return { ok: true };
      });
    });

    socket.on('emote:send', (payload: { roomId?: unknown; kind?: unknown } = {}, ack?: Ack) => {
      handleAction(ack, () => {
        rooms.sendEmote(socket, payload?.roomId, payload?.kind);
        return { ok: true, cooldownMs: EMOTE_COOLDOWN_MS };
      });
    });

    socket.on('room:ready', (payload: { ready?: boolean } = {}, ack?: Ack) => {
      handleAction(ack, () => {
        rooms.setReady(socket, payload.ready);
        return { ok: true };
      });
    });

    socket.on('holdem:start', (_payload: unknown, ack?: Ack) => {
      handleAction(ack, () => {
        rooms.startHoldem(socket);
        return { ok: true };
      });
    });

    socket.on('holdem:add-bot', (_payload: unknown, ack?: Ack) => {
      handleAction(ack, () => {
        rooms.changeHoldemBot(socket);
        return { ok: true };
      });
    });

    socket.on('holdem:remove-bot', (payload: { seat: number }, ack?: Ack) => {
      handleAction(ack, () => {
        if (!Number.isInteger(payload?.seat)) throw new Error('请选择机器人');
        rooms.changeHoldemBot(socket, payload.seat);
        return { ok: true };
      });
    });

    socket.on('holdem:action', (payload: { turnId: string; action: HoldemAction; amount?: number }, ack?: Ack) => {
      handleAction(ack, () => {
        if (typeof payload?.turnId !== 'string') throw new Error('行动编号无效');
        rooms.actHoldem(socket, payload.turnId, payload.action, payload.amount);
        return { ok: true };
      });
    });

    socket.on('game:play', (payload: GamePlayPayload = {}, ack?: Ack) => {
      handleAction(ack, () => {
        if (!Array.isArray(payload.cards) || payload.cards.length > 5
          || payload.cards.some(card => !Number.isInteger(card?.r) || !Number.isInteger(card?.s))) {
          throw new Error('牌面数据无效');
        }
        rooms.play(socket, payload.cards.map(({ r, s }) => ({ r, s })));
        return { ok: true };
      });
    });

    socket.on('game:exchange', (payload: { stage?: TributeAction; cards?: Card[] } = {}, ack?: Ack) => {
      handleAction(ack, () => {
        const { stage, cards } = payload;
        if (stage !== 'take' && stage !== 'return' && stage !== 'pick') throw new Error('换牌操作无效');
        if (!Array.isArray(cards) || cards.length < 1 || cards.length > 6
          || cards.some(card => !Number.isInteger(card?.r) || !Number.isInteger(card?.s))) {
          throw new Error('牌面数据无效');
        }
        rooms.exchangeCards(socket, stage, cards);
        return { ok: true };
      });
    });

    socket.on('game:call', (payload: GameCallPayload = {}, ack?: Ack) => {
      handleAction(ack, () => {
        if (payload.r === undefined || payload.s === undefined) {
          throw new Error('请选择叫牌点数与花色');
        }
        rooms.call(socket, payload.r, payload.s);
        return { ok: true };
      });
    });

    socket.on('game:pass', (_payload: unknown, ack?: Ack) => {
      handleAction(ack, () => {
        rooms.pass(socket);
        return { ok: true };
      });
    });

    socket.on('room:add-bot', (_payload: unknown, ack?: Ack) => {
      handleAction(ack, () => {
        rooms.addBot(socket);
        return { ok: true };
      });
    });

    socket.on('game:rematch', (payload: { vote?: boolean } = {}, ack?: Ack) => {
      handleAction(ack, () => ({
        ok: true,
        ...rooms.setRematchVote(socket, payload.vote),
      }));
    });

    socket.on('room:leave', (_payload: unknown, ack?: Ack) => {
      handleAction(ack, () => {
        rooms.leave(socket);
        return { ok: true };
      });
    });

    socket.on('disconnect', () => {
      rooms.disconnect(socket);
    });
  });

  return { app, httpServer, io, rooms, database };
}

function handleAction(ack: Ack | undefined, action: () => Record<string, unknown>): void {
  if (ack !== undefined && typeof ack !== 'function') return;
  try {
    const response = action();
    ack?.(response);
  } catch (error) {
    const message = error instanceof Error ? error.message : '服务端处理失败';
    ack?.({ ok: false, error: message });
  }
}

if (require.main === module) {
  const port = Number(process.env.PORT ?? 3000);
  const host = process.env.HOST ?? '0.0.0.0';
  const runtime = createAppServer();
  runtime.httpServer.listen(port, host, () => {
    console.log(`FFP-Game listening on http://${host}:${port}`);
  });

  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    runtime.rooms.close();
    runtime.io.close(() => {
      runtime.database.close();
      process.exit(0);
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

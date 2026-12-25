// سيرفر الأونلاين — Cloudflare Durable Object واحد لكل أوضة.
// البروتوكول: العميل يبعت {type:"join",name} وبعدين {type:"action",action:{...}}
// والسيرفر يبث الحالة {type:"state",state} لكل اللي في الأوضة.
// ملحوظة: محرك اللعبة في src/game/engine.ts مشترك؛ عند النشر انقل منطق
// تطبيق الأكشن هنا عشان السيرفر يبقى هو المرجع (authoritative).

interface RoomState {
  players: { id: string; name: string; connected: boolean }[];
  game: unknown | null;
  log: string[];
}

export class GameRoom {
  private state: RoomState = { players: [], game: null, log: [] };
  private sockets = new Map<WebSocket, string>();

  constructor(private ctx: any) {}

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("قعدة صحاب — أوضة لعب", { status: 200 });
    }
    const pair = new (globalThis as any).WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client } as any);
  }

  async webSocketMessage(ws: WebSocket, raw: string) {
    let msg: any;
    try { msg = JSON.parse(raw); } catch { return; }
    if (msg.type === "join") {
      const id = crypto.randomUUID();
      this.sockets.set(ws, id);
      this.state.players.push({ id, name: String(msg.name ?? "لاعب"), connected: true });
      ws.send(JSON.stringify({ type: "joined", id }));
    } else if (msg.type === "action") {
      // TODO عند النشر: طبّق الأكشن على محرك اللعبة هنا وبث الحالة الجديدة.
      this.state.log.push(JSON.stringify(msg.action));
    } else if (msg.type === "chat") {
      this.state.log.push(String(msg.text ?? ""));
    }
    this.broadcast();
  }

  async webSocketClose(ws: WebSocket) {
    const id = this.sockets.get(ws);
    const p = this.state.players.find((x) => x.id === id);
    if (p) p.connected = false; // بيبان disconnected، وممكن يدوله دقيقة زيادة عشان يرجع
    this.sockets.delete(ws);
    this.broadcast();
  }

  private broadcast() {
    const payload = JSON.stringify({ type: "state", state: this.state });
    for (const ws of this.ctx.getWebSockets()) {
      try { ws.send(payload); } catch { /* مقفول */ }
    }
  }
}

export default {
  async fetch(request: Request, env: any): Promise<Response> {
    const url = new URL(request.url);
    const room = url.pathname.split("/").filter(Boolean)[1] ?? "lobby";
    const id = env.GAME_ROOM.idFromName(room);
    return env.GAME_ROOM.get(id).fetch(request);
  },
};

/** WebSocket client with clock sync against the server. */
export class Net {
  constructor() {
    this.ws = null;
    this.offset = 0;          // serverTime - localTime (ms)
    this.bestRtt = Infinity;
    this.onmessage = null;
    this.onclose = null;
  }

  get open() { return this.ws && this.ws.readyState === 1; }

  serverNow() { return Date.now() + this.offset; }

  connect() {
    return new Promise((resolve, reject) => {
      const proto = location.protocol === 'https:' ? 'wss' : 'ws';
      const ws = new WebSocket(`${proto}://${location.host}/ws`);
      this.ws = ws;
      const timer = setTimeout(() => { reject(new Error('Connection timed out')); try { ws.close(); } catch {} }, 8000);

      ws.onopen = () => { clearTimeout(timer); this.bestRtt = Infinity; this.syncClock(); resolve(); };
      ws.onerror = () => { clearTimeout(timer); reject(new Error('Could not reach the game server')); };
      ws.onclose = () => { if (this.ws === ws) { this.ws = null; if (this.onclose) this.onclose(); } };
      ws.onmessage = (ev) => {
        let msg;
        try { msg = JSON.parse(ev.data); } catch { return; }
        if (msg.t === 'pong') {
          const now = Date.now();
          const rtt = now - msg.c;
          if (rtt < this.bestRtt) {
            this.bestRtt = rtt;
            this.offset = msg.s - (msg.c + rtt / 2);
          }
          return;
        }
        if (this.onmessage) this.onmessage(msg);
      };
    });
  }

  syncClock() {
    for (let i = 0; i < 6; i++) {
      setTimeout(() => this.send({ t: 'ping', c: Date.now() }), i * 250);
    }
  }

  send(obj) {
    if (this.open) this.ws.send(JSON.stringify(obj));
  }

  close() {
    if (this.ws) {
      const ws = this.ws;
      this.ws = null;
      try { ws.send(JSON.stringify({ t: 'leave' })); } catch {}
      try { ws.close(); } catch {}
    }
  }
}

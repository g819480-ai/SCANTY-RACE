/** WebSocket client with clock sync against the server and authenticated room reconnect. */
export class Net {
  constructor() {
    this.ws = null;
    this.offset = 0;
    this.bestRtt = Infinity;
    this.onmessage = null;
    this.onclose = null;
    this.session = this.loadSession();
    this.intentionalClose = false;
  }

  get open() { return this.ws && this.ws.readyState === 1; }
  serverNow() { return Date.now() + this.offset; }

  loadSession() {
    try {
      const code = localStorage.getItem('tr_room_code');
      const token = localStorage.getItem('tr_room_token');
      return code && token ? { code, token } : null;
    } catch { return null; }
  }

  setSession(code, token) {
    if (!code || !token) return;
    this.session = { code, token };
    try {
      localStorage.setItem('tr_room_code', code);
      localStorage.setItem('tr_room_token', token);
    } catch {}
  }

  clearSession() {
    this.session = null;
    try {
      localStorage.removeItem('tr_room_code');
      localStorage.removeItem('tr_room_token');
    } catch {}
  }

  connect() {
    return new Promise((resolve, reject) => {
      const proto = location.protocol === 'https:' ? 'wss' : 'ws';
      const ws = new WebSocket(`${proto}://${location.host}/ws`);
      this.ws = ws;
      this.intentionalClose = false;
      const timer = setTimeout(() => { reject(new Error('Connection timed out')); try { ws.close(); } catch {} }, 8000);

      ws.onopen = () => {
        clearTimeout(timer);
        this.bestRtt = Infinity;
        this.syncClock();
        if (this.session) this.send({ t: 'reconnect', code: this.session.code, token: this.session.token });
        resolve();
      };
      ws.onerror = () => { clearTimeout(timer); reject(new Error('Could not reach the game server')); };
      ws.onclose = () => {
        if (this.ws === ws) {
          this.ws = null;
          if (this.onclose) this.onclose(!this.intentionalClose);
        }
      };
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
    for (let i = 0; i < 6; i++) setTimeout(() => this.send({ t: 'ping', c: Date.now() }), i * 250);
  }

  send(obj) { if (this.open) this.ws.send(JSON.stringify(obj)); }

  close({ clearSession = true } = {}) {
    this.intentionalClose = true;
    if (clearSession) this.clearSession();
    if (this.ws) {
      const ws = this.ws;
      this.ws = null;
      try { ws.send(JSON.stringify({ t: 'leave' })); } catch {}
      try { ws.close(); } catch {}
    }
  }
}

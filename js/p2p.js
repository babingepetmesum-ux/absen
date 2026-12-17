(function () {
  class P2PManager {
    constructor() {
      this.room = null;
      this.roomCode = null;
      this.clientId = this._generateClientId();
      this.displayName = "Pemain";
      this.peers = new Map();
      this.actions = {};
      this.handlers = {};
      this.isHost = false;
      this.lastStateProvider = null;
    }

    _generateClientId() {
      if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
      return "p-" + Math.random().toString(36).slice(2) + Date.now().toString(36);
    }

    setHandlers(handlers) {
      this.handlers = handlers || {};
    }

    setStateProvider(fn) {
      this.lastStateProvider = fn;
    }

    async join(roomCode, options = {}) {
      this.leave();

      const loadTrystero = window.ShidoLibs && window.ShidoLibs.loadTrystero;
      if (!loadTrystero) {
        throw new Error("Trystero P2P loader belum siap.");
      }

      const joinRoom = await loadTrystero();
      this.roomCode = String(roomCode).trim();
      this.displayName = options.displayName || "Pemain";
      this.isHost = Boolean(options.isHost);

      const appId = options.appId || "shidochess-p2p-arena-v1";
      this.room = joinRoom({ appId }, this.roomCode);

      const hello = this.room.makeAction("hello");
      const move = this.room.makeAction("move");
      const control = this.room.makeAction("control");
      const chat = this.room.makeAction("chat");
      const sig = this.room.makeAction("sig");

      this.actions = { hello, move, control, chat, sig };

      const sendMyHello = (targetPeer) => {
        const snapshot = this.lastStateProvider ? this.lastStateProvider() : {};
        const payload = {
          clientId: this.clientId,
          displayName: this.displayName,
          walletAddress: options.walletAddress || null,
          isHost: this.isHost,
          ...snapshot
        };
        if (targetPeer) {
          hello.send(payload, { target: targetPeer }).catch(() => {});
        } else {
          hello.send(payload).catch(() => {});
        }
      };

      hello.onMessage((data, ctx) => {
        const uid = (ctx && ctx.userId) || data.clientId;
        this.peers.set(uid, data);
        if (this.handlers.onPeerHello) this.handlers.onPeerHello(data, uid);
      });

      move.onMessage((data, ctx) => {
        if (this.handlers.onMove) this.handlers.onMove(data, ctx);
      });

      control.onMessage((data, ctx) => {
        if (this.handlers.onControl) this.handlers.onControl(data, ctx);
      });

      chat.onMessage((data, ctx) => {
        if (this.handlers.onChat) this.handlers.onChat(data, ctx);
      });

      sig.onMessage((data, ctx) => {
        if (this.handlers.onSignature) this.handlers.onSignature(data, ctx);
      });

      this.room.onUserJoin(({ userId }) => {
        sendMyHello(userId);
        if (this.handlers.onJoin) this.handlers.onJoin(userId);
      });

      this.room.onUserLeave(({ userId }) => {
        this.peers.delete(userId);
        if (this.handlers.onLeave) this.handlers.onLeave(userId);
      });

      // Broadcast initial hello once connected to relays
      setTimeout(() => sendMyHello(), 350);

      return this.roomCode;
    }

    sendMove(payload) {
      if (this.actions.move) {
        return this.actions.move.send(payload).catch(() => {});
      }
    }

    sendControl(payload) {
      if (this.actions.control) {
        return this.actions.control.send(payload).catch(() => {});
      }
    }

    sendChat(payload) {
      if (this.actions.chat) {
        return this.actions.chat.send(payload).catch(() => {});
      }
    }

    sendSignature(payload) {
      if (this.actions.sig) {
        return this.actions.sig.send(payload).catch(() => {});
      }
    }

    broadcastState() {
      if (this.actions.hello && this.lastStateProvider) {
        const snapshot = this.lastStateProvider();
        this.actions.hello
          .send({
            clientId: this.clientId,
            displayName: this.displayName,
            isHost: this.isHost,
            ...snapshot
          })
          .catch(() => {});
      }
    }

    leave() {
      if (this.room && typeof this.room.leave === "function") {
        try {
          this.room.leave();
        } catch (_) {}
      }
      this.room = null;
      this.roomCode = null;
      this.actions = {};
      this.peers.clear();
    }
  }

  window.ChessP2P = new P2PManager();
})();

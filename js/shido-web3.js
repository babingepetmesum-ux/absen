(function () {
  const SHIDO_NETWORKS = {
    testnet: {
      key: "testnet",
      chainId: 9007,
      chainIdHex: "0x232f",
      name: "Shido Testnet",
      rpcUrls: ["https://rpc-testnet-nodes.shidoscan.com"],
      symbol: "SHIDO",
      decimals: 18,
      explorer: "https://testnet.shidoscan.com"
    },
    mainnet: {
      key: "mainnet",
      chainId: 9008,
      chainIdHex: "0x2330",
      name: "Shido Network",
      rpcUrls: ["https://evm.shidoscan.net"],
      symbol: "SHIDO",
      decimals: 18,
      explorer: "https://shidoscan.com"
    }
  };

  const CONTRACT_ABI = [
    "function tournamentCount() view returns (uint256)",
    "function tournaments(uint256) view returns (uint256 id, address creator, address arbiter, string title, uint256 entryFee, uint256 prizePool, uint8 maxPlayers, uint8 winnerCount, uint256 auditWindowSeconds, uint256 finishedAt, uint256 createdAt, uint8 status, address firstPlace, address secondPlace, bool firstClaimed, bool secondClaimed, bool disputed)",
    "function getTournamentPlayers(uint256 tournamentId) view returns (address[])",
    "function isRegistered(uint256 tournamentId, address player) view returns (bool)",
    "function createTournament(string title, uint256 entryFee, uint8 maxPlayers, uint8 winnerCount, uint256 auditWindowSeconds, address arbiter) payable returns (uint256)",
    "function joinTournament(uint256 tournamentId) payable",
    "function cancelTournament(uint256 tournamentId)",
    "function claimRefund(uint256 tournamentId)",
    "function submitMatchResultDualSig(uint256 tournamentId, uint256 matchId, address playerWhite, address playerBlack, address winner, bytes32 pgnHash, bytes sigWhite, bytes sigBlack)",
    "function submitMatchResultArbiter(uint256 tournamentId, uint256 matchId, address playerWhite, address playerBlack, address winner, bytes32 pgnHash)",
    "function finalizeTournament(uint256 tournamentId, address firstPlace, address secondPlace)",
    "function disputeTournament(uint256 tournamentId, string reason)",
    "function resolveDispute(uint256 tournamentId, address newFirstPlace, address newSecondPlace)",
    "function claimPrize(uint256 tournamentId)"
  ];

  const STORAGE_SIM_KEY = "shidochess_sim_tournaments_v1";
  const STORAGE_CONTRACT_KEY = "shidochess_contract_addr_v1";

  class ShidoWeb3Manager {
    constructor() {
      this.networkKey = "testnet";
      this.execMode = "sim"; // 'sim' | 'onchain'
      this.contractAddress = localStorage.getItem(STORAGE_CONTRACT_KEY) || "";
      this.provider = null;
      this.signer = null;
      this.account = null;
      this.currentChainId = null;
      this.onWalletChanged = null;

      this._initSimStore();
    }

    getNetwork() {
      return SHIDO_NETWORKS[this.networkKey] || SHIDO_NETWORKS.testnet;
    }

    setNetwork(key) {
      if (SHIDO_NETWORKS[key]) this.networkKey = key;
    }

    setExecMode(mode) {
      this.execMode = mode === "onchain" ? "onchain" : "sim";
    }

    setContractAddress(addr) {
      this.contractAddress = (addr || "").trim();
      localStorage.setItem(STORAGE_CONTRACT_KEY, this.contractAddress);
    }

    shortAddress(addr) {
      if (!addr) return "-";
      return `${addr.slice(0, 6)}...${addr.slice(-4)}`;
    }

    isRightChain() {
      return Number(this.currentChainId) === this.getNetwork().chainId;
    }

    async connectWallet() {
      const ethers = window.ShidoLibs && window.ShidoLibs.ethers;
      if (!ethers) throw new Error("Library ethers.js belum siap.");
      if (!window.ethereum) {
        throw new Error(
          "Wallet Web3 (MetaMask / Shido Wallet) tidak ditemukan. Pastikan halaman dibuka lewat http://localhost:8787 atau HTTPS."
        );
      }

      this.provider = new ethers.BrowserProvider(window.ethereum);
      await this.provider.send("eth_requestAccounts", []);
      this.signer = await this.provider.getSigner();
      this.account = await this.signer.getAddress();
      const net = await this.provider.getNetwork();
      this.currentChainId = Number(net.chainId);

      if (window.ethereum && !this._eventsBound) {
        this._eventsBound = true;
        window.ethereum.on("accountsChanged", (accs) => {
          this.account = accs[0] || null;
          if (this.onWalletChanged) this.onWalletChanged();
        });
        window.ethereum.on("chainChanged", (hexId) => {
          this.currentChainId = parseInt(hexId, 16);
          if (this.onWalletChanged) this.onWalletChanged();
        });
      }

      if (this.onWalletChanged) this.onWalletChanged();
      return this.account;
    }

    async switchToShido() {
      if (!window.ethereum) throw new Error("MetaMask / Wallet tidak terdeteksi.");
      const target = this.getNetwork();
      try {
        await window.ethereum.request({
          method: "wallet_switchEthereumChain",
          params: [{ chainId: target.chainIdHex }]
        });
      } catch (err) {
        if (err && (err.code === 4902 || String(err.message || "").includes("Unrecognized chain"))) {
          await window.ethereum.request({
            method: "wallet_addEthereumChain",
            params: [
              {
                chainId: target.chainIdHex,
                chainName: target.name,
                nativeCurrency: {
                  name: target.symbol,
                  symbol: target.symbol,
                  decimals: target.decimals
                },
                rpcUrls: target.rpcUrls,
                blockExplorerUrls: [target.explorer]
              }
            ]
          });
        } else {
          throw err;
        }
      }
      if (this.provider) {
        const net = await this.provider.getNetwork();
        this.currentChainId = Number(net.chainId);
      } else {
        this.currentChainId = target.chainId;
      }
      if (this.onWalletChanged) this.onWalletChanged();
    }

    _getContract(withSigner = false) {
      const ethers = window.ShidoLibs && window.ShidoLibs.ethers;
      if (!ethers) throw new Error("ethers.js belum siap.");
      if (!ethers.isAddress(this.contractAddress)) {
        throw new Error("Alamat kontrak ShidoChessTournament belum valid.");
      }
      if (withSigner) {
        if (!this.signer) throw new Error("Hubungkan wallet terlebih dahulu.");
        return new ethers.Contract(this.contractAddress, CONTRACT_ABI, this.signer);
      }
      const rpcProvider = this.provider || new ethers.JsonRpcProvider(this.getNetwork().rpcUrls[0]);
      return new ethers.Contract(this.contractAddress, CONTRACT_ABI, rpcProvider);
    }

    // ---------- Simulation Store ----------
    _initSimStore() {
      if (localStorage.getItem(STORAGE_SIM_KEY)) return;
      const sample = [
        {
          id: 1,
          title: "Shido Community Duel #1 (Demo)",
          entryFee: "1.0",
          prizePool: "2.0",
          maxPlayers: 2,
          winnerCount: 1,
          timeControl: "180|2",
          auditWindowSeconds: 30,
          finishedAt: 0,
          status: 0, // 0 Open, 1 Active, 2 Finished, 3 Cancelled
          creator: "0xDemoOrganizer000000000000000000000001",
          arbiter: "0xDemoOrganizer000000000000000000000001",
          players: ["0xDemoChallenger00000000000000000000002"],
          firstPlace: null,
          secondPlace: null,
          firstClaimed: false,
          disputed: false,
          roomCode: "shido-demo-t1"
        }
      ];
      localStorage.setItem(STORAGE_SIM_KEY, JSON.stringify(sample));
    }

    _readSimList() {
      try {
        return JSON.parse(localStorage.getItem(STORAGE_SIM_KEY) || "[]");
      } catch (_) {
        return [];
      }
    }

    _writeSimList(list) {
      localStorage.setItem(STORAGE_SIM_KEY, JSON.stringify(list));
    }

    getSimIdentity() {
      if (this.account) return this.account;
      let id = localStorage.getItem("shidochess_sim_wallet");
      if (!id) {
        const rand = Math.random().toString(16).slice(2, 10).padEnd(8, "0");
        id = "0xSim" + rand + "00000000000000000000000000000";
        localStorage.setItem("shidochess_sim_wallet", id);
      }
      return id;
    }

    async listTournaments() {
      if (this.execMode === "sim") {
        return this._readSimList().slice().reverse();
      }

      const ethers = window.ShidoLibs.ethers;
      const contract = this._getContract(false);
      const count = Number(await contract.tournamentCount());
      const items = [];
      const start = Math.max(1, count - 15);
      for (let i = count; i >= start; i--) {
        const t = await contract.tournaments(i);
        const players = await contract.getTournamentPlayers(i);
        items.push({
          id: Number(t.id),
          title: t.title,
          entryFee: ethers.formatEther(t.entryFee),
          prizePool: ethers.formatEther(t.prizePool),
          maxPlayers: Number(t.maxPlayers),
          winnerCount: Number(t.winnerCount),
          auditWindowSeconds: Number(t.auditWindowSeconds),
          finishedAt: Number(t.finishedAt),
          status: Number(t.status),
          creator: t.creator,
          arbiter: t.arbiter,
          players: Array.from(players),
          firstPlace: t.firstPlace === ethers.ZeroAddress ? null : t.firstPlace,
          secondPlace: t.secondPlace === ethers.ZeroAddress ? null : t.secondPlace,
          firstClaimed: t.firstClaimed,
          disputed: t.disputed,
          timeControl: "180|2",
          roomCode: `shido-t${Number(t.id)}-m1`
        });
      }
      return items;
    }

    async createTournament({ title, entryFee, maxPlayers, timeControl, auditWindowSeconds }) {
      const winnerCount = maxPlayers >= 4 ? 2 : 1;
      if (this.execMode === "sim") {
        const list = this._readSimList();
        const nextId = list.length ? Math.max(...list.map((x) => x.id)) + 1 : 1;
        const me = this.getSimIdentity();
        list.push({
          id: nextId,
          title,
          entryFee: String(entryFee),
          prizePool: "0",
          maxPlayers: Number(maxPlayers),
          winnerCount,
          timeControl,
          auditWindowSeconds: Number(auditWindowSeconds),
          finishedAt: 0,
          status: 0,
          creator: me,
          arbiter: me,
          players: [],
          firstPlace: null,
          secondPlace: null,
          firstClaimed: false,
          disputed: false,
          roomCode: `shido-t${nextId}-m1`
        });
        this._writeSimList(list);
        return { id: nextId, simulated: true };
      }

      if (!this.isRightChain()) await this.switchToShido();
      const ethers = window.ShidoLibs.ethers;
      const contract = this._getContract(true);
      const feeWei = ethers.parseEther(String(entryFee || "0"));
      const tx = await contract.createTournament(
        title,
        feeWei,
        Number(maxPlayers),
        winnerCount,
        Number(auditWindowSeconds),
        ethers.ZeroAddress
      );
      const receipt = await tx.wait();
      return { txHash: receipt.hash, simulated: false };
    }

    async joinTournament(tournament) {
      if (this.execMode === "sim") {
        const list = this._readSimList();
        const item = list.find((x) => x.id === tournament.id);
        if (!item) throw new Error("Turnamen tidak ditemukan.");
        const me = this.getSimIdentity();
        if (item.players.includes(me)) throw new Error("Anda sudah terdaftar.");
        if (item.players.length >= item.maxPlayers) throw new Error("Kuota penuh.");
        item.players.push(me);
        item.prizePool = String(
          (parseFloat(item.prizePool || "0") + parseFloat(item.entryFee || "0")).toFixed(2)
        );
        if (item.players.length >= item.maxPlayers) {
          item.status = 1; // Active
        }
        this._writeSimList(list);
        return { simulated: true };
      }

      if (!this.isRightChain()) await this.switchToShido();
      const ethers = window.ShidoLibs.ethers;
      const contract = this._getContract(true);
      const feeWei = ethers.parseEther(String(tournament.entryFee || "0"));
      const tx = await contract.joinTournament(tournament.id, { value: feeWei });
      const receipt = await tx.wait();
      return { txHash: receipt.hash, simulated: false };
    }

    async signMatchResult({ tournamentId, matchId, winner, pgnHash }) {
      if (this.execMode === "sim" && !this.signer) {
        // Deterministic demo signature when wallet not connected in simulation
        return "0x" + "demo".repeat(32).slice(0, 130);
      }

      const ethers = window.ShidoLibs.ethers;
      if (!this.signer) throw new Error("Hubungkan wallet untuk tanda tangan EIP-712.");
      if (this.execMode === "onchain" && !this.isRightChain()) {
        await this.switchToShido();
      }

      const domain = {
        name: "ShidoChessTournament",
        version: "1",
        chainId: this.execMode === "onchain" ? this.getNetwork().chainId : this.currentChainId || 9007,
        verifyingContract: ethers.isAddress(this.contractAddress)
          ? this.contractAddress
          : "0x0000000000000000000000000000000000000001"
      };

      const types = {
        MatchResult: [
          { name: "tournamentId", type: "uint256" },
          { name: "matchId", type: "uint256" },
          { name: "winner", type: "address" },
          { name: "pgnHash", type: "bytes32" }
        ]
      };

      const value = {
        tournamentId: BigInt(tournamentId),
        matchId: BigInt(matchId),
        winner,
        pgnHash
      };

      return this.signer.signTypedData(domain, types, value);
    }

    async submitMatchResult({
      tournamentId,
      matchId,
      playerWhite,
      playerBlack,
      winner,
      pgnHash,
      sigWhite,
      sigBlack
    }) {
      if (this.execMode === "sim") {
        const list = this._readSimList();
        const item = list.find((x) => x.id === Number(tournamentId));
        if (!item) throw new Error("Turnamen simulasi tidak ditemukan.");
        item.status = 2; // Finished
        item.firstPlace = winner;
        item.finishedAt = Math.floor(Date.now() / 1000);
        this._writeSimList(list);
        return { simulated: true };
      }

      if (!this.isRightChain()) await this.switchToShido();
      const contract = this._getContract(true);

      let tx;
      if (sigWhite && sigBlack) {
        tx = await contract.submitMatchResultDualSig(
          tournamentId,
          matchId,
          playerWhite,
          playerBlack,
          winner,
          pgnHash,
          sigWhite,
          sigBlack
        );
      } else {
        tx = await contract.submitMatchResultArbiter(
          tournamentId,
          matchId,
          playerWhite,
          playerBlack,
          winner,
          pgnHash
        );
      }
      const receipt = await tx.wait();
      return { txHash: receipt.hash, simulated: false };
    }

    async disputeTournament(tournamentId, reason) {
      if (this.execMode === "sim") {
        const list = this._readSimList();
        const item = list.find((x) => x.id === Number(tournamentId));
        if (item) {
          item.disputed = true;
          this._writeSimList(list);
        }
        return { simulated: true };
      }
      if (!this.isRightChain()) await this.switchToShido();
      const contract = this._getContract(true);
      const tx = await contract.disputeTournament(tournamentId, reason || "Indikasi Engine/Curang");
      const receipt = await tx.wait();
      return { txHash: receipt.hash, simulated: false };
    }

    async claimPrize(tournamentId) {
      if (this.execMode === "sim") {
        const list = this._readSimList();
        const item = list.find((x) => x.id === Number(tournamentId));
        if (!item) throw new Error("Turnamen tidak ditemukan.");
        if (item.disputed) throw new Error("Hadiah dibekukan karena sengketa anti-cheat.");
        const nowSec = Math.floor(Date.now() / 1000);
        const unlock = (item.finishedAt || 0) + (item.auditWindowSeconds || 0);
        if (nowSec < unlock) {
          throw new Error(`Audit window masih aktif (${unlock - nowSec} detik lagi).`);
        }
        item.firstClaimed = true;
        this._writeSimList(list);
        return { simulated: true, payout: item.prizePool };
      }

      if (!this.isRightChain()) await this.switchToShido();
      const contract = this._getContract(true);
      const tx = await contract.claimPrize(tournamentId);
      const receipt = await tx.wait();
      return { txHash: receipt.hash, simulated: false };
    }
  }

  window.ShidoWeb3 = new ShidoWeb3Manager();
})();

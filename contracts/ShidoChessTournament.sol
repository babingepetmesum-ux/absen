// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/**
 * @title ShidoChessTournament
 * @notice Escrow & settlement contract for HTML/JS Chess Tournaments on Shido Network.
 *         Zero external imports so it compiles directly in Remix IDE without npm setup.
 *
 * Flow:
 * 1. Organizer calls createTournament() with entryFee, maxPlayers (2, 4, or 8), auditWindowSeconds.
 * 2. Players call joinTournament() paying entryFee (+ optional sponsor pool from creator).
 * 3. Games run off-chain in HTML/JS. Each match result is settled via:
 *    - Dual EIP-712 signatures from both players (0 gas to sign off-chain), OR
 *    - Arbiter settlement if a player rage-quits or disputes.
 * 4. During auditWindowSeconds after tournament finishes, anyone can flag a dispute.
 * 5. After auditWindowSeconds passes with no unresolved dispute, winners call claimPrize().
 */
contract ShidoChessTournament {
    enum TournamentStatus {
        Open,
        Active,
        Finished,
        Cancelled
    }

    enum MatchStatus {
        Pending,
        Settled,
        Disputed
    }

    struct Tournament {
        uint256 id;
        address creator;
        address arbiter;
        string title;
        uint256 entryFee;
        uint256 prizePool;
        uint8 maxPlayers; // 2, 4, or 8
        uint8 winnerCount; // 1 (100%) or 2 (70% / 30%)
        uint256 auditWindowSeconds;
        uint256 finishedAt;
        uint256 createdAt;
        TournamentStatus status;
        address firstPlace;
        address secondPlace;
        bool firstClaimed;
        bool secondClaimed;
        bool disputed;
    }

    struct MatchRecord {
        address playerWhite;
        address playerBlack;
        address winner; // address(0) means draw (if supported) or unset
        bytes32 pgnHash;
        MatchStatus status;
        uint256 settledAt;
    }

    // EIP-712 Domain & Typehash
    bytes32 public immutable DOMAIN_SEPARATOR;
    bytes32 public constant MATCH_RESULT_TYPEHASH =
        keccak256("MatchResult(uint256 tournamentId,uint256 matchId,address winner,bytes32 pgnHash)");

    uint256 public tournamentCount;
    uint256 private _locked = 1;

    mapping(uint256 => Tournament) public tournaments;
    mapping(uint256 => address[]) private _players;
    mapping(uint256 => mapping(address => bool)) public isRegistered;
    mapping(uint256 => mapping(address => bool)) public refunded;
    mapping(uint256 => mapping(uint256 => MatchRecord)) public matches;

    event TournamentCreated(
        uint256 indexed tournamentId,
        address indexed creator,
        address indexed arbiter,
        string title,
        uint256 entryFee,
        uint8 maxPlayers,
        uint256 initialSponsorPool
    );
    event PlayerJoined(uint256 indexed tournamentId, address indexed player, uint256 totalPlayers);
    event TournamentStarted(uint256 indexed tournamentId);
    event MatchSettled(
        uint256 indexed tournamentId,
        uint256 indexed matchId,
        address indexed winner,
        bytes32 pgnHash,
        bool byArbiter
    );
    event TournamentFinished(
        uint256 indexed tournamentId,
        address indexed firstPlace,
        address indexed secondPlace,
        uint256 auditUnlockTime
    );
    event TournamentDisputed(uint256 indexed tournamentId, address indexed reporter, string reason);
    event DisputeResolved(uint256 indexed tournamentId, address firstPlace, address secondPlace);
    event PrizeClaimed(uint256 indexed tournamentId, address indexed winner, uint256 amount);
    event TournamentCancelled(uint256 indexed tournamentId);
    event RefundClaimed(uint256 indexed tournamentId, address indexed player, uint256 amount);

    modifier nonReentrant() {
        require(_locked == 1, "REENTRANCY");
        _locked = 2;
        _;
        _locked = 1;
    }

    constructor() {
        DOMAIN_SEPARATOR = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256(bytes("ShidoChessTournament")),
                keccak256(bytes("1")),
                block.chainid,
                address(this)
            )
        );
    }

    /**
     * @notice Create a new chess duel (2) or knockout tournament (4 or 8).
     *         Any msg.value sent here becomes initial sponsor prize pool.
     */
    function createTournament(
        string calldata title,
        uint256 entryFee,
        uint8 maxPlayers,
        uint8 winnerCount,
        uint256 auditWindowSeconds,
        address arbiter
    ) external payable returns (uint256 tournamentId) {
        require(bytes(title).length > 0 && bytes(title).length <= 80, "INVALID_TITLE");
        require(maxPlayers == 2 || maxPlayers == 4 || maxPlayers == 8, "MAX_PLAYERS_2_4_8");
        require(winnerCount == 1 || (winnerCount == 2 && maxPlayers >= 4), "INVALID_WINNER_COUNT");
        require(auditWindowSeconds <= 7 days, "AUDIT_TOO_LONG");

        address resolvedArbiter = arbiter == address(0) ? msg.sender : arbiter;
        tournamentId = ++tournamentCount;

        tournaments[tournamentId] = Tournament({
            id: tournamentId,
            creator: msg.sender,
            arbiter: resolvedArbiter,
            title: title,
            entryFee: entryFee,
            prizePool: msg.value,
            maxPlayers: maxPlayers,
            winnerCount: winnerCount,
            auditWindowSeconds: auditWindowSeconds,
            finishedAt: 0,
            createdAt: block.timestamp,
            status: TournamentStatus.Open,
            firstPlace: address(0),
            secondPlace: address(0),
            firstClaimed: false,
            secondClaimed: false,
            disputed: false
        });

        emit TournamentCreated(
            tournamentId,
            msg.sender,
            resolvedArbiter,
            title,
            entryFee,
            maxPlayers,
            msg.value
        );
    }

    /**
     * @notice Register for an Open tournament by paying exact entryFee in SHIDO.
     */
    function joinTournament(uint256 tournamentId) external payable nonReentrant {
        Tournament storage t = tournaments[tournamentId];
        require(t.id != 0, "NOT_FOUND");
        require(t.status == TournamentStatus.Open, "NOT_OPEN");
        require(!isRegistered[tournamentId][msg.sender], "ALREADY_JOINED");
        require(_players[tournamentId].length < t.maxPlayers, "TOURNAMENT_FULL");
        require(msg.value == t.entryFee, "WRONG_ENTRY_FEE");

        isRegistered[tournamentId][msg.sender] = true;
        _players[tournamentId].push(msg.sender);
        t.prizePool += msg.value;

        emit PlayerJoined(tournamentId, msg.sender, _players[tournamentId].length);

        if (_players[tournamentId].length == t.maxPlayers) {
            t.status = TournamentStatus.Active;
            emit TournamentStarted(tournamentId);
        }
    }

    /**
     * @notice Cancel an Open tournament (only creator/arbiter) so players can refund.
     */
    function cancelTournament(uint256 tournamentId) external {
        Tournament storage t = tournaments[tournamentId];
        require(t.id != 0, "NOT_FOUND");
        require(t.status == TournamentStatus.Open, "ONLY_OPEN_CAN_CANCEL");
        require(msg.sender == t.creator || msg.sender == t.arbiter, "UNAUTHORIZED");

        t.status = TournamentStatus.Cancelled;
        emit TournamentCancelled(tournamentId);
    }

    /**
     * @notice Pull-based refund for cancelled tournaments.
     */
    function claimRefund(uint256 tournamentId) external nonReentrant {
        Tournament storage t = tournaments[tournamentId];
        require(t.status == TournamentStatus.Cancelled, "NOT_CANCELLED");
        require(isRegistered[tournamentId][msg.sender], "NOT_PLAYER");
        require(!refunded[tournamentId][msg.sender], "ALREADY_REFUNDED");

        refunded[tournamentId][msg.sender] = true;
        if (t.entryFee > 0) {
            (bool ok, ) = payable(msg.sender).call{value: t.entryFee}("");
            require(ok, "REFUND_TRANSFER_FAILED");
        }

        emit RefundClaimed(tournamentId, msg.sender, t.entryFee);
    }

    /**
     * @notice Settle an off-chain match using EIP-712 signatures from BOTH players.
     */
    function submitMatchResultDualSig(
        uint256 tournamentId,
        uint256 matchId,
        address playerWhite,
        address playerBlack,
        address winner,
        bytes32 pgnHash,
        bytes calldata sigWhite,
        bytes calldata sigBlack
    ) external {
        Tournament storage t = tournaments[tournamentId];
        require(t.status == TournamentStatus.Active, "NOT_ACTIVE");
        require(isRegistered[tournamentId][playerWhite] && isRegistered[tournamentId][playerBlack], "INVALID_PLAYERS");
        require(playerWhite != playerBlack, "SAME_PLAYER");
        require(winner == playerWhite || winner == playerBlack, "WINNER_MUST_BE_PLAYER");

        MatchRecord storage m = matches[tournamentId][matchId];
        require(m.status == MatchStatus.Pending, "MATCH_ALREADY_SETTLED");

        bytes32 digest = _matchResultDigest(tournamentId, matchId, winner, pgnHash);
        require(_recoverSigner(digest, sigWhite) == playerWhite, "BAD_WHITE_SIG");
        require(_recoverSigner(digest, sigBlack) == playerBlack, "BAD_BLACK_SIG");

        m.playerWhite = playerWhite;
        m.playerBlack = playerBlack;
        m.winner = winner;
        m.pgnHash = pgnHash;
        m.status = MatchStatus.Settled;
        m.settledAt = block.timestamp;

        emit MatchSettled(tournamentId, matchId, winner, pgnHash, false);

        // If 1v1 duel, finalize automatically
        if (t.maxPlayers == 2 && matchId == 1) {
            _finalizeTournament(t, winner, address(0));
        }
    }

    /**
     * @notice Arbiter settles a match (used when loser rage-quits or refuses to sign).
     */
    function submitMatchResultArbiter(
        uint256 tournamentId,
        uint256 matchId,
        address playerWhite,
        address playerBlack,
        address winner,
        bytes32 pgnHash
    ) external {
        Tournament storage t = tournaments[tournamentId];
        require(t.status == TournamentStatus.Active, "NOT_ACTIVE");
        require(msg.sender == t.arbiter, "ONLY_ARBITER");
        require(isRegistered[tournamentId][playerWhite] && isRegistered[tournamentId][playerBlack], "INVALID_PLAYERS");
        require(winner == playerWhite || winner == playerBlack, "WINNER_MUST_BE_PLAYER");

        MatchRecord storage m = matches[tournamentId][matchId];
        m.playerWhite = playerWhite;
        m.playerBlack = playerBlack;
        m.winner = winner;
        m.pgnHash = pgnHash;
        m.status = MatchStatus.Settled;
        m.settledAt = block.timestamp;

        emit MatchSettled(tournamentId, matchId, winner, pgnHash, true);

        if (t.maxPlayers == 2 && matchId == 1) {
            _finalizeTournament(t, winner, address(0));
        }
    }

    /**
     * @notice Finalize winners for multi-player tournaments (4 or 8 players).
     *         Called by arbiter after bracket completes.
     */
    function finalizeTournament(
        uint256 tournamentId,
        address firstPlace,
        address secondPlace
    ) external {
        Tournament storage t = tournaments[tournamentId];
        require(t.status == TournamentStatus.Active, "NOT_ACTIVE");
        require(msg.sender == t.arbiter, "ONLY_ARBITER");
        require(isRegistered[tournamentId][firstPlace], "FIRST_NOT_PLAYER");
        if (t.winnerCount == 2) {
            require(isRegistered[tournamentId][secondPlace] && secondPlace != firstPlace, "INVALID_SECOND");
        }
        _finalizeTournament(t, firstPlace, secondPlace);
    }

    /**
     * @notice Registered player can flag a cheating dispute during the audit window.
     *         Freezes prize claims until arbiter resolves.
     */
    function disputeTournament(uint256 tournamentId, string calldata reason) external {
        Tournament storage t = tournaments[tournamentId];
        require(t.status == TournamentStatus.Finished, "NOT_FINISHED");
        require(isRegistered[tournamentId][msg.sender], "ONLY_PARTICIPANT");
        require(block.timestamp <= t.finishedAt + t.auditWindowSeconds, "AUDIT_WINDOW_CLOSED");
        require(!t.firstClaimed && !t.secondClaimed, "ALREADY_CLAIMED");

        t.disputed = true;
        emit TournamentDisputed(tournamentId, msg.sender, reason);
    }

    /**
     * @notice Arbiter clears or updates winners after inspecting PGN & anti-cheat logs.
     */
    function resolveDispute(
        uint256 tournamentId,
        address newFirstPlace,
        address newSecondPlace
    ) external {
        Tournament storage t = tournaments[tournamentId];
        require(t.status == TournamentStatus.Finished, "NOT_FINISHED");
        require(msg.sender == t.arbiter, "ONLY_ARBITER");
        require(t.disputed, "NOT_DISPUTED");
        require(isRegistered[tournamentId][newFirstPlace], "FIRST_NOT_PLAYER");
        if (t.winnerCount == 2) {
            require(isRegistered[tournamentId][newSecondPlace] && newSecondPlace != newFirstPlace, "INVALID_SECOND");
        }

        t.firstPlace = newFirstPlace;
        t.secondPlace = t.winnerCount == 2 ? newSecondPlace : address(0);
        t.disputed = false;

        emit DisputeResolved(tournamentId, t.firstPlace, t.secondPlace);
    }

    /**
     * @notice Pull-pattern prize claim after audit window ends and no active dispute remains.
     */
    function claimPrize(uint256 tournamentId) external nonReentrant {
        Tournament storage t = tournaments[tournamentId];
        require(t.status == TournamentStatus.Finished, "NOT_FINISHED");
        require(!t.disputed, "FROZEN_BY_DISPUTE");
        require(block.timestamp >= t.finishedAt + t.auditWindowSeconds, "AUDIT_WINDOW_ACTIVE");

        uint256 payout = 0;
        if (msg.sender == t.firstPlace && !t.firstClaimed) {
            t.firstClaimed = true;
            payout = t.winnerCount == 1 ? t.prizePool : (t.prizePool * 70) / 100;
        } else if (t.winnerCount == 2 && msg.sender == t.secondPlace && !t.secondClaimed) {
            t.secondClaimed = true;
            payout = t.prizePool - ((t.prizePool * 70) / 100);
        } else {
            revert("NOT_ELIGIBLE_OR_CLAIMED");
        }

        if (payout > 0) {
            (bool ok, ) = payable(msg.sender).call{value: payout}("");
            require(ok, "PRIZE_TRANSFER_FAILED");
        }

        emit PrizeClaimed(tournamentId, msg.sender, payout);
    }

    function getTournamentPlayers(uint256 tournamentId) external view returns (address[] memory) {
        return _players[tournamentId];
    }

    function getMatchDigest(
        uint256 tournamentId,
        uint256 matchId,
        address winner,
        bytes32 pgnHash
    ) external view returns (bytes32) {
        return _matchResultDigest(tournamentId, matchId, winner, pgnHash);
    }

    function _finalizeTournament(
        Tournament storage t,
        address firstPlace,
        address secondPlace
    ) internal {
        t.status = TournamentStatus.Finished;
        t.firstPlace = firstPlace;
        t.secondPlace = t.winnerCount == 2 ? secondPlace : address(0);
        t.finishedAt = block.timestamp;
        emit TournamentFinished(
            t.id,
            t.firstPlace,
            t.secondPlace,
            t.finishedAt + t.auditWindowSeconds
        );
    }

    function _matchResultDigest(
        uint256 tournamentId,
        uint256 matchId,
        address winner,
        bytes32 pgnHash
    ) internal view returns (bytes32) {
        bytes32 structHash = keccak256(
            abi.encode(MATCH_RESULT_TYPEHASH, tournamentId, matchId, winner, pgnHash)
        );
        return keccak256(abi.encodePacked("\x19\x01", DOMAIN_SEPARATOR, structHash));
    }

    function _recoverSigner(bytes32 digest, bytes memory sig) internal pure returns (address) {
        require(sig.length == 65, "BAD_SIG_LENGTH");
        bytes32 r;
        bytes32 s;
        uint8 v;
        assembly {
            r := mload(add(sig, 32))
            s := mload(add(sig, 64))
            v := byte(0, mload(add(sig, 96)))
        }
        if (v < 27) v += 27;
        require(v == 27 || v == 28, "BAD_SIG_V");
        require(
            uint256(s) <= 0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0,
            "BAD_SIG_S"
        );
        address signer = ecrecover(digest, v, r, s);
        require(signer != address(0), "ZERO_SIGNER");
        return signer;
    }
}

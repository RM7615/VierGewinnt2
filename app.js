const express = require('express');
const http = require('http');
const socketIo = require('socket.io');
const path = require('path');
const sqlite3 = require('sqlite3').verbose();

const app = express();
const server = http.createServer(app);

const db = new sqlite3.Database('./vier_gewinnt.db', err => {
	if (err) {
		console.error('Fehler beim Öffnen der Datenbank:', err);
	} else {
		console.log('Verbunden mit SQLite Datenbank');
		db.run(
			`CREATE TABLE IF NOT EXISTS player_stats (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            player_name TEXT UNIQUE NOT NULL,
            wins INTEGER DEFAULT 0,
            losses INTEGER DEFAULT 0,
            draws INTEGER DEFAULT 0,
            games_played INTEGER DEFAULT 0,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )`,
			err => {
				if (err) {
					console.error('Fehler beim Erstellen der Tabelle:', err);
				} else {
					console.log('Tabelle player_stats ist bereit');
				}
			},
		);
	}
});

const io = socketIo(server, {
	cors: {
		origin: '*',
		methods: ['GET', 'POST'],
	},
});

app.use(express.static(path.join(__dirname, 'public')));

app.get('/status', (req, res) => {
	res.json({status: 'online', players: players.length});
});

app.get('/stats', (req, res) => {
	db.all(
		'SELECT player_name, wins, losses, draws, games_played FROM player_stats ORDER BY wins DESC',
		(err, rows) => {
			if (err) {
				console.error('Fehler beim Abrufen der Statistiken:', err);
				res.status(500).json({error: 'Datenbankfehler'});
				return;
			}

			res.json(rows);
		},
	);
});

const players = [];
const rooms = [
	{
		players: [], board: Array(42).fill(0), currentPlayer: 1, active: false,
	},
	{
		players: [], board: Array(42).fill(0), currentPlayer: 1, active: false,
	},
	{
		players: [], board: Array(42).fill(0), currentPlayer: 1, active: false,
	},
	{
		players: [], board: Array(42).fill(0), currentPlayer: 1, active: false,
	},
];

function updatePlayerStats(winnerName, loserName, isDraw = false) {
	if (isDraw) {
		// Draw
		db.run('INSERT OR IGNORE INTO player_stats (player_name) VALUES (?)', [
			winnerName,
		]);
		db.run(
			'UPDATE player_stats SET draws = draws + 1, games_played = games_played + 1 WHERE player_name = ?',
			[winnerName],
		);

		db.run('INSERT OR IGNORE INTO player_stats (player_name) VALUES (?)', [
			loserName,
		]);
		db.run(
			'UPDATE player_stats SET draws = draws + 1, games_played = games_played + 1 WHERE player_name = ?',
			[loserName],
		);
	} else {
		// Winner loser
		db.run('INSERT OR IGNORE INTO player_stats (player_name) VALUES (?)', [
			winnerName,
		]);
		db.run(
			'UPDATE player_stats SET wins = wins + 1, games_played = games_played + 1 WHERE player_name = ?',
			[winnerName],
		);

		db.run('INSERT OR IGNORE INTO player_stats (player_name) VALUES (?)', [
			loserName,
		]);
		db.run(
			'UPDATE player_stats SET losses = losses + 1, games_played = games_played + 1 WHERE player_name = ?',
			[loserName],
		);
	}

	console.log('Statistiken aktualisiert für:', winnerName, loserName);
}

// Socket.io Verbindungen
io.on('connection', socket => {
	console.log('Neue Verbindung:', socket.id);

	let playerName = null;
	let joinedRoom = null;

	socket.on('register-name', name => {
		playerName = name;
		console.log('Spieler registriert:', socket.id, 'Name:', name);
		socket.emit('name-registered', name);
		socket.emit(
			'room-list',
			rooms.map(room => ({
				players: room.players.map(p => p.name),
				active: room.active,
			})),
		);

		// Stats senden
		db.all(
			'SELECT player_name, wins, losses, draws, games_played FROM player_stats ORDER BY wins DESC',
			(err, rows) => {
				if (!err) {
					socket.emit('stats-update', rows);
				}
			},
		);
	});

	socket.on('join-room', roomIdx => {
		console.log('Join-Room-Anfrage von:', playerName, 'für Raum:', roomIdx);

		if (
			playerName
			&& joinedRoom === null
			&& roomIdx >= 0
			&& roomIdx < rooms.length
		) {
			if (rooms[roomIdx].players.length < 2) {
				rooms[roomIdx].players.push({name: playerName, socket});
				joinedRoom = roomIdx;

				const playerNumber = rooms[roomIdx].players.length;
				socket.emit('player-number', playerNumber);
				console.log(
					'Spieler',
					playerName,
					'ist Spieler',
					playerNumber,
					'in Raum',
					roomIdx,
				);

				// Raumliste  aktualisieren
				io.emit(
					'room-list',
					rooms.map(room => ({
						players: room.players.map(p => p.name),
						active: room.active,
					})),
				);

				socket.emit('room-joined', roomIdx);

				// Wenn Raum voll Spiel starten
				if (rooms[roomIdx].players.length === 2) {
					rooms[roomIdx].active = true;
					rooms[roomIdx].board = Array(42).fill(0);
					rooms[roomIdx].currentPlayer = 1;

					console.log('Raum', roomIdx, 'voll, Spiel startet');

					rooms[roomIdx].players.forEach((p, idx) => {
						p.socket.emit('game-start', {roomIdx, playerNumber: idx + 1});
						p.socket.emit('game-update', {
							board: rooms[roomIdx].board,
							currentPlayer: rooms[roomIdx].currentPlayer,
						});
					});
				} else {
					socket.emit('status-message', 'Warte auf zweiten Spieler...');
				}
			} else {
				socket.emit('error-message', 'Raum ist bereits voll');
			}
		} else {
			socket.emit('error-message', 'Kann Raum nicht beitreten');
		}
	});

	socket.on('make-move', column => {
		if (joinedRoom === null || joinedRoom < 0 || joinedRoom >= rooms.length) {
			socket.emit('error-message', 'Kein Raum beigetreten');
			return;
		}

		const room = rooms[joinedRoom];
		if (!room.active) {
			socket.emit('error-message', 'Spiel ist nicht aktiv');
			return;
		}

		const playerIdx = room.players.findIndex(p => p.socket === socket);
		if (playerIdx === -1) {
			socket.emit('error-message', 'Spieler nicht im Raum');
			return;
		}

		const playerNumber = playerIdx + 1;
		if (room.currentPlayer !== playerNumber) {
			socket.emit('error-message', 'Nicht am Zug');
			return;
		}

		//
		for (let row = 5; row >= 0; row--) {
			const index = row * 7 + column;
			if (room.board[index] === 0) {
				room.board[index] = playerNumber;

				// Check winner
				const winResult = checkWin(room.board, playerNumber);
				if (winResult.win) {
					const winnerName = room.players[playerIdx].name;
					const loserName = room.players[playerIdx === 0 ? 1 : 0].name;
					updatePlayerStats(winnerName, loserName, false);

					// End game
					room.players.forEach(p => {
						p.socket.emit('game-over', {
							winner: playerNumber,
							board: room.board,
							winCells: winResult.cells,
						});
					});

					room.active = false;

					// Stats update
					db.all(
						'SELECT player_name, wins, losses, draws, games_played FROM player_stats ORDER BY wins DESC',
						(err, rows) => {
							if (!err) {
								io.emit('stats-update', rows);
							}
						},
					);
					return;
				}

				// Unentschieden check
				if (room.board.every(cell => cell !== 0)) {
					const player1Name = room.players[0].name;
					const player2Name = room.players[1].name;
					updatePlayerStats(player1Name, player2Name, true);

					room.players.forEach(p =>
						p.socket.emit('game-over', {
							winner: 0,
							board: room.board,
							winCells: [],
						}));

					room.active = false;

					db.all(
						'SELECT player_name, wins, losses, draws, games_played FROM player_stats ORDER BY wins DESC',
						(err, rows) => {
							if (!err) {
								io.emit('stats-update', rows);
							}
						},
					);
					return;
				}

				// Spieler wechseln
				room.currentPlayer = room.currentPlayer === 1 ? 2 : 1;

				// Update alle Spieler im Raum
				room.players.forEach(p => {
					p.socket.emit('game-update', {
						board: room.board,
						currentPlayer: room.currentPlayer,
					});
				});
				return;
			}
		}

		socket.emit('error-message', 'Spalte ist voll');
	});

	socket.on('restart-game', () => {
		if (joinedRoom === null) {
			return;
		}

		const room = rooms[joinedRoom];
		if (!room || room.players.length < 2) {
			return;
		}

		room.board = Array(42).fill(0);
		room.currentPlayer = 1;
		room.active = true;

		room.players.forEach(p => {
			p.socket.emit('game-update', {board: room.board, currentPlayer: 1});
			p.socket.emit('game-start', {
				roomIdx: joinedRoom,
				playerNumber:
          room.players.findIndex(player => player.socket === p.socket) + 1,
			});
		});
	});

	socket.on('leave-room', () => {
		if (joinedRoom !== null) {
			const room = rooms[joinedRoom];
			room.players = room.players.filter(p => p.socket !== socket);

			if (room.players.length === 1) {
				room.active = false;
				room.players[0].socket.emit('game-interrupted');
			} else if (room.players.length === 0) {
				room.active = false;
			}

			joinedRoom = null;
			io.emit(
				'room-list',
				rooms.map(room => ({
					players: room.players.map(p => p.name),
					active: room.active,
				})),
			);
		}
	});

	socket.on('disconnect', () => {
		console.log('Spieler getrennt:', playerName);
		if (joinedRoom !== null) {
			const room = rooms[joinedRoom];
			room.players = room.players.filter(p => p.socket !== socket);

			if (room.players.length === 1) {
				room.active = false;
				room.players[0].socket.emit('game-interrupted');
			} else if (room.players.length === 0) {
				room.active = false;
			}

			io.emit(
				'room-list',
				rooms.map(room => ({
					players: room.players.map(p => p.name),
					active: room.active,
				})),
			);
		}
	});
});

function checkWin(board, player) {
	// Check horiz
	for (let row = 0; row < 6; row++) {
		for (let col = 0; col < 4; col++) {
			const index = row * 7 + col;
			if (
				board[index] === player
				&& board[index + 1] === player
				&& board[index + 2] === player
				&& board[index + 3] === player
			) {
				return {win: true, cells: [index, index + 1, index + 2, index + 3]};
			}
		}
	}

	// Check verti
	for (let row = 0; row < 3; row++) {
		for (let col = 0; col < 7; col++) {
			const index = row * 7 + col;
			if (
				board[index] === player
				&& board[index + 7] === player
				&& board[index + 14] === player
				&& board[index + 21] === player
			) {
				return {win: true, cells: [index, index + 7, index + 14, index + 21]};
			}
		}
	}

	// Dig RU
	for (let row = 0; row < 3; row++) {
		for (let col = 0; col < 4; col++) {
			const index = row * 7 + col;
			if (
				board[index] === player
				&& board[index + 8] === player
				&& board[index + 16] === player
				&& board[index + 24] === player
			) {
				return {win: true, cells: [index, index + 8, index + 16, index + 24]};
			}
		}
	}

	// Dig LU
	for (let row = 0; row < 3; row++) {
		for (let col = 3; col < 7; col++) {
			const index = row * 7 + col;
			if (
				board[index] === player
				&& board[index + 6] === player
				&& board[index + 12] === player
				&& board[index + 18] === player
			) {
				return {win: true, cells: [index, index + 6, index + 12, index + 18]};
			}
		}
	}

	return {win: false, cells: []};
}

server.listen(3000, "::", () => {
	    console.log("http://[::]:3000")
	    console.log("SQLite Datenbank: vier_gewinnt.db")
})
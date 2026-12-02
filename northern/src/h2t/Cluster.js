//'use strict';

import Server from "./Server.js"
import { ensureDbFile, DB_PATH, SEED_DB_PATH } from "./SqliteDB.js"

// Callbacks handed to sqlite3 run outside every try/catch on the request path,
// so a throw in one of them would otherwise take the whole node down with it.
// The request that caused it is already lost; the rest of the node survives.
process.on('uncaughtException', function (err) {
    console.log('uncaughtException::', err);
});
process.on('unhandledRejection', function (err) {
    console.log('unhandledRejection::', err);
});

// The live database sits one folder above the repo (UPDATE_11). The first boot
// starts it as a copy of the starter abcd.db kept in git; after that the
// existing file is mounted as it is.
ensureDbFile(DB_PATH, SEED_DB_PATH);
var server0 = new Server (9090, DB_PATH);
// var server1 = new Server (9091,'../../../../abcd1.db');
// var server2 = new Server (9092,'../../../../abcd2.db');


const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const mongoose = require('mongoose');

/**
 * A connection to a database of the test's own, dropped when the test ends.
 * Uses KIMEPOP_TEST_MONGO_URI when set; otherwise starts a private mongod on
 * a free port and stops it afterwards — as a single-node replica set when
 * `replicaSet` is true, since a standalone server has no transactions.
 * `options` are extra mongoose connection options.
 */
async function connect(t, { replicaSet = false, options = {}, isolatedClient = false } = {}) {
  let uri = process.env.KIMEPOP_TEST_MONGO_URI;
  let stopMongo = async () => {};
  let connection;
  t.after(async () => {
    try { if (connection) await connection.dropDatabase(); } finally {
      try { if (connection) await connection.close(); } finally { await stopMongo(); }
    }
  });
  if (!uri) {
    const server = net.createServer();
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    await new Promise(resolve => server.close(resolve));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kimepop-mongo-test-'));
    const args = ['--dbpath', dir, '--port', String(port), '--bind_ip', '127.0.0.1', '--noauth'];
    if (replicaSet) args.push('--replSet', 'rs0');
    const child = spawn('mongod', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    stopMongo = async () => {
      if (child.pid && child.exitCode === null) {
        const stopped = new Promise(resolve => child.once('exit', resolve));
        child.kill('SIGTERM');
        await stopped;
      }
      fs.rmSync(dir, { recursive: true, force: true });
    };
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('mongod did not become ready')), 20000);
      let output = '';
      const ready = data => {
        output = (output + String(data)).slice(-8192);
        if (output.includes('Waiting for connections')) { clearTimeout(timer); resolve(); }
      };
      child.stdout.on('data', ready);
      child.stderr.on('data', ready);
      child.once('error', error => { clearTimeout(timer); reject(error); });
      child.once('exit', code => { clearTimeout(timer); reject(new Error(`mongod exited: ${code}`)); });
    });
    uri = `mongodb://127.0.0.1:${port}`;
    if (replicaSet) {
      await initiateReplicaSet(uri, port);
      uri = `${uri}/?replicaSet=rs0`;
    }
  }
  // A generated service may disconnect its global Mongoose instance. Keep
  // cleanup for service tests independent from the application connection.
  const client = isolatedClient ? new mongoose.Mongoose() : mongoose;
  connection = await client.createConnection(uri, { ...options, dbName: `kimepop_test_${process.pid}_${Date.now()}` }).asPromise();
  return connection;
}

/** Turns the freshly started `mongod` into a one-member set and waits for it to be primary. */
async function initiateReplicaSet(uri, port) {
  const direct = await mongoose.createConnection(uri, { directConnection: true }).asPromise();
  try {
    const admin = direct.db.admin();
    await admin.command({ replSetInitiate: { _id: 'rs0', members: [{ _id: 0, host: `127.0.0.1:${port}` }] } });
    const deadline = Date.now() + 20000;
    while (!(await admin.command({ hello: 1 })).isWritablePrimary) {
      if (Date.now() > deadline) throw new Error('mongod did not become primary');
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  } finally {
    await direct.close();
  }
}

/** True when the connected deployment can run transactions (a replica set or mongos). */
async function hasTransactions(connection) {
  const hello = await connection.db.admin().command({ hello: 1 });
  return Boolean(hello.setName || hello.msg === 'isdbgrid');
}

module.exports = { connect, hasTransactions };

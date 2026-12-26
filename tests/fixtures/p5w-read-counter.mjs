import { DatabaseSync, StatementSync } from 'node:sqlite';

const trace = { chunks: 0, writes: 0 };
const exec = DatabaseSync.prototype.exec;
let writer = false;
DatabaseSync.prototype.exec = function (sql) {
  const result = exec.call(this, sql);
  if (sql === 'BEGIN IMMEDIATE') writer = true;
  if (sql === 'COMMIT' || sql === 'ROLLBACK') writer = false;
  return result;
};

function scansBody(statement) {
  return /SELECT.*(?:data|c\.data).*scan_chunks/i.test(statement.sourceSQL);
}

function counted() {
  trace.chunks++;
  if (writer) trace.writes++;
}

const iterate = StatementSync.prototype.iterate;
StatementSync.prototype.iterate = function* (...args) {
  const scan = scansBody(this);
  for (const row of iterate.apply(this, args)) {
    if (scan) counted();
    yield row;
  }
};

const all = StatementSync.prototype.all;
StatementSync.prototype.all = function (...args) {
  const rows = all.apply(this, args);
  if (scansBody(this)) for (const row of rows) counted();
  return rows;
};

const get = StatementSync.prototype.get;
StatementSync.prototype.get = function (...args) {
  const row = get.apply(this, args);
  if (row && scansBody(this)) counted();
  return row;
};

process.on('exit', () => process.stderr.write('P5W_READS ' + JSON.stringify(trace) + '\n'));

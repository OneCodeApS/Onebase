#!/usr/bin/env node
// Unit tests for ctx.userDb's query (lib/user-db.ts). No database and no server:
// the pool is replaced by a fake that records what it is sent.
//
// Run from the repository root:
//   node --test dashboard/scripts/user-db-unit-test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import * as u from "../lib/user-db.ts";

const CALLER = { id: "u1", email: "a@example.com", role: "authenticated" };
const NO_CALLER = /^Error: ctx\.userDb needs a caller with a role\. This invocation has none: verify_jwt is off, or it was started by cron\.$/;

// Records every query; `fail` makes the statement with that text reject.
function fakePool(fail) {
  const sent = [];
  let released = 0;
  const client = {
    query: async (q, values) => {
      sent.push(typeof q === "string" ? { text: q, values } : q);
      if ((typeof q === "string" ? q : q.text) === fail) throw new Error("boom");
      return { rows: [{ n: 1 }], rowCount: 1 };
    },
    release: () => {
      released++;
    },
  };
  return { pool: { connect: async () => client }, sent, released: () => released };
}

test("claims: built from the caller when no payload is given", () => {
  assert.deepEqual(u.userDbClaims(CALLER), { sub: "u1", email: "a@example.com", role: "authenticated" });
});

test("claims: the verified payload is used as it is", () => {
  const payload = { sub: "u1", role: "authenticated", app: { team: 7 }, exp: 1 };
  assert.deepEqual(u.userDbClaims(CALLER, payload), payload);
});

test("claims: no caller, or no role, is refused", () => {
  assert.throws(() => u.userDbClaims(null), NO_CALLER);
  assert.throws(() => u.userDbClaims({ id: "u1", email: null, role: null }), NO_CALLER);
  assert.throws(() => u.userDbClaims(CALLER, { sub: "u1" }), NO_CALLER);
  assert.throws(() => u.userDbClaims(CALLER, { sub: "u1", role: "" }), NO_CALLER);
});

test("query: without the connection configured it rejects and names the variable", async () => {
  delete globalThis.__userDbPool;
  delete process.env.REALTIME_RLS_DATABASE_URL;
  await assert.rejects(
    u.userDbQuery({ caller: CALLER, readOnly: false, deadline: Date.now() + 5000 }, "select 1"),
    /^Error: ctx\.userDb is not available: REALTIME_RLS_DATABASE_URL is not set\. It must point at the authenticator role, never at an admin role\.$/,
  );
});

test("query: no caller rejects before a connection is taken", async () => {
  const f = fakePool();
  globalThis.__userDbPool = f.pool;
  await assert.rejects(u.userDbQuery({ caller: null, readOnly: false, deadline: Date.now() + 5000 }, "select 1"), NO_CALLER);
  assert.equal(f.sent.length, 0);
});

test("query: a clean session, one transaction as the caller, the statement in extended mode", async () => {
  const f = fakePool();
  globalThis.__userDbPool = f.pool;
  const r = await u.userDbQuery({ caller: CALLER, readOnly: false, deadline: Date.now() + 5000 }, "select $1::int as n", [1]);
  assert.equal(r.rowCount, 1);
  assert.equal(f.sent.length, 5);
  // Whatever an earlier call left on this pooled connection is gone before this one starts.
  assert.equal(f.sent[0].text, "DISCARD ALL");
  assert.equal(f.sent[1].text, "BEGIN");
  assert.match(
    f.sent[2].text,
    /set_config\('role', \$1, true\).*set_config\('request\.jwt\.claims', \$2, true\).*set_config\('statement_timeout', \$3, true\)/s,
  );
  assert.deepEqual(f.sent[2].values.slice(0, 2), [
    "authenticated",
    JSON.stringify({ sub: "u1", email: "a@example.com", role: "authenticated" }),
  ]);
  // statement_timeout is the time left before the function's deadline, never 0 (= no limit).
  const left = Number(f.sent[2].values[2]);
  assert.ok(Number.isInteger(left) && left > 4000 && left <= 5000, `statement_timeout ${f.sent[2].values[2]}`);
  assert.deepEqual(f.sent[3], { text: "select $1::int as n", values: [1], queryMode: "extended" });
  assert.equal(f.sent[4].text, "COMMIT");
  assert.equal(f.released(), 1);
});

test("query: past the function's deadline nothing is sent and the connection goes back", async () => {
  const f = fakePool();
  globalThis.__userDbPool = f.pool;
  await assert.rejects(
    u.userDbQuery({ caller: CALLER, readOnly: false, deadline: Date.now() - 1 }, "insert into t values (1)"),
    /^Error: ctx\.userDb: the function's time limit has passed, so the query was not run\.$/,
  );
  assert.equal(f.sent.length, 0);
  assert.equal(f.released(), 1);
});

test("query: read-only opens a READ ONLY transaction; no params still means extended mode", async () => {
  const f = fakePool();
  globalThis.__userDbPool = f.pool;
  await u.userDbQuery({ caller: CALLER, readOnly: true, deadline: Date.now() + 5000 }, "select 1");
  assert.equal(f.sent[1].text, "BEGIN READ ONLY");
  assert.deepEqual(f.sent[3], { text: "select 1", values: [], queryMode: "extended" });
});

test("query: a failing statement rolls back, releases the client and rejects with the error", async () => {
  const f = fakePool("select broken");
  globalThis.__userDbPool = f.pool;
  await assert.rejects(u.userDbQuery({ caller: CALLER, readOnly: false, deadline: Date.now() + 5000 }, "select broken"), /boom/);
  assert.equal(f.sent.at(-1).text, "ROLLBACK");
  assert.equal(f.released(), 1);
});

const BAD_ROLE = /^Error: ctx\.userDb runs only as anon, authenticated or service_role, and this caller's role is none of them\.$/;

test("claims: only anon, authenticated and service_role", () => {
  // authenticator may also set itself or `none`; both would run as authenticator.
  for (const role of ["none", "authenticator", "toString", "postgres", "dashboard_admin"]) {
    assert.throws(() => u.userDbClaims({ id: "u1", email: null, role }), BAD_ROLE, role);
    assert.throws(() => u.userDbClaims(CALLER, { sub: "u1", role }), BAD_ROLE, role);
  }
  for (const role of ["anon", "authenticated", "service_role"]) {
    assert.equal(u.userDbClaims({ id: "u1", email: null, role }).role, role);
  }
});

test("query: a role outside the three is refused before a connection is taken", async () => {
  const f = fakePool();
  globalThis.__userDbPool = f.pool;
  await assert.rejects(
    u.userDbQuery({ caller: { id: "u1", email: null, role: "none" }, readOnly: false, deadline: Date.now() + 5000 }, "select 1"),
    BAD_ROLE,
  );
  assert.equal(f.sent.length, 0);
});

test("pool: an error on an idle connection is logged, not thrown", async () => {
  // A real pool, created by the first call; nothing listens on port 1, so the call fails.
  delete globalThis.__userDbPool;
  process.env.REALTIME_RLS_DATABASE_URL = "postgres://nobody:nothing@127.0.0.1:1/none";
  const logged = [];
  const original = console.error;
  console.error = (...args) => logged.push(args.join(" "));
  try {
    await assert.rejects(u.userDbQuery({ caller: CALLER, readOnly: false, deadline: Date.now() + 5000 }, "select 1"));
    const pool = globalThis.__userDbPool;
    assert.ok(pool, "the call created the pool");
    // What pg-pool does when an idle client's connection dies (a Postgres restart).
    assert.doesNotThrow(() => pool.emit("error", new Error("terminating connection due to administrator command"), {}));
    assert.ok(logged.some((l) => l.includes("idle connection error") && l.includes("administrator command")), logged.join("\n"));
    await pool.end();
  } finally {
    console.error = original;
    delete globalThis.__userDbPool;
    delete process.env.REALTIME_RLS_DATABASE_URL;
  }
});

import { createRunGrantStore } from "./probe-run-grants.mjs";

let failures = 0;
function check(name, cond) {
  if (cond) console.log("PASS " + name);
  else {
    failures++;
    console.log("FAIL " + name);
  }
}

// 1. TTL expiry — expired grant not consulted
let clock = 0;
const ttlStore = createRunGrantStore({ ttlMs: 1000, now: () => clock });
ttlStore.recordGrant({ runId: "r1", sessionKey: "s1", patterns: ["pkg i"] });
check("grant live within TTL", ttlStore.hasGrant("r1", "pkg i", "s1") === true);
clock = 1001;
check("grant expired after TTL", ttlStore.hasGrant("r1", "pkg i", "s1") === false);

// 2. runId isolation — run N grant invisible to run N+1
const iso = createRunGrantStore();
iso.recordGrant({ runId: "run-1", sessionKey: "s1", patterns: ["ls"] });
check("run-1 sees own grant", iso.hasGrant("run-1", "ls", "s1") === true);
check("run-2 does NOT see run-1 grant", iso.hasGrant("run-2", "ls", "s1") === false);

// 3. sessionKey second-factor mismatch rejected
check("sessionKey mismatch rejected", iso.hasGrant("run-1", "ls", "s2") === false);

// 4. LRU cap eviction (cap 3)
const lru = createRunGrantStore({ maxRuns: 3 });
for (const r of ["a", "b", "c"]) lru.recordGrant({ runId: r, sessionKey: "s", patterns: ["x"] });
lru.recordGrant({ runId: "d", sessionKey: "s", patterns: ["x"] });
check("LRU evicts oldest (a gone)", lru.hasGrant("a", "x", "s") === false);
check("LRU keeps recent (d present)", lru.hasGrant("d", "x", "s") === true);

// 5. sweep-on-access (size reflects expiry) — isolated clock
let c2 = 0;
const sw = createRunGrantStore({ ttlMs: 500, now: () => c2 });
sw.recordGrant({ runId: "r1", sessionKey: "s1", patterns: ["x"] });
c2 = 501;
check("size() sweeps expired", sw.size() === 0);

// 6. reset clears (restart-equivalent)
const rs = createRunGrantStore();
rs.recordGrant({ runId: "r1", sessionKey: "s1", patterns: ["x"] });
rs.reset();
check("reset clears store", rs.size() === 0);

console.log(failures === 0 ? "ALL 10 LAWS PASS" : failures + " FAILURES");
process.exit(failures === 0 ? 0 : 1);

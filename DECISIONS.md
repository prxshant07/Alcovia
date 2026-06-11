# DECISIONS.md — Architecture Decision Record

## 1. Event Sourcing Architecture

**Decision:** Every user action creates an immutable event in an append-only log. No mutation of records; only new events.

**Rationale:**

The core insight of event sourcing is that WHAT HAPPENED is more useful than *what is currently true*, especially in a distributed system.

When Device A sets a task to DONE at Lamport=5, and Device B sets it to IN_PROGRESS at Lamport=10, we need to answer: "which happened later?" Wall-clock timestamps cannot answer this reliably across devices. But the sequence of events can.

By storing all events, we:
- Have a complete audit trail of every change
- Can replay history to rebuild state at any point in time
- Can resolve conflicts deterministically by comparing event metadata
- Can synchronize by exchanging only new events (delta sync)

**Alternative considered:** Last-write-wins with timestamps. Rejected because wall clocks are unreliable across devices (clock skew, user manipulation, timezone bugs).

---

## 2. Materialized Views

**Decision:** Derive UI state from events by projecting them into read-optimized tables (materialized views).

**Architecture:**

```
Events (source of truth)
    │
    ▼
ViewProjector.applyEvents()
    │
    ▼
focus_sessions_view, tasks_view, etc. (fast reads)
    │
    ▼
React state → UI
```

**Why not query events directly for UI?**

Events are optimized for write and sync. They are normalized, contain metadata, and require sequential processing. For UI display, we need:
- O(1) task lookup by ID
- Aggregated progress percentages
- Filter by subject/chapter
- Sort by various criteria

Materialized views give us O(1) reads at the cost of maintaining a projection layer. This is the standard trade-off.

**Idempotency of projection:**

Applying the same event twice to a materialized view produces the same result. This is enforced by:
- `INSERT OR IGNORE` for creation events (no duplicate rows)
- Conflict-ordered updates (only update if incoming event wins)

---

## 3. Why Lamport Clocks

**Decision:** Use Lamport logical clocks instead of wall-clock timestamps for event ordering.

**The Lamport clock algorithm:**

```
// Before generating a local event:
lamport += 1

// On receiving a remote event with remoteLamport:
lamport = max(local, remoteLamport) + 1
```

**Properties:**
- If event A causally precedes event B, then `lamport(A) < lamport(B)`
- The converse is not necessarily true (concurrent events may have any ordering)
- The clock is monotonically increasing on each device
- No coordination required

**Why this matters for sync:**

When Device A sends an event with `lamportTime=5` and Device B sends a conflicting event with `lamportTime=10`, we know B's event is "logically later" — it was generated after receiving more information than A had at `lamportTime=5`.

---

## 4. Why Wall-Clock Timestamps Fail

**Four failure modes of wall clocks in distributed systems:**

### 4.1 Clock Skew
Two devices have clocks that differ by minutes or hours. An event on Device A at 10:00:00 AM may have a higher wall-clock timestamp than an event on Device B at 10:00:05 AM simply because Device A's clock is wrong.

### 4.2 Clock Drift
Even if clocks are synchronized at startup, they drift over time. NTP synchronizes to within ~50ms typically, but this is still observable in high-frequency scenarios.

### 4.3 User Manipulation
A user can change their device clock. A student could set their clock back in time to make their "last night's study session" appear to be today.

### 4.4 Backward-going timestamps
On some systems (especially mobile), the clock can go backward during NTP synchronization. This would cause events to appear to go back in time, violating the monotonicity requirement.

**Lamport clocks avoid all four failure modes:** they are local, monotone, and not based on physical time.

---

## 5. Conflict Resolution Strategy

**Decision:** Last-Write-Wins (LWW) with a deterministic total order defined by `(lamportTime DESC, deviceId DESC)`.

**The ordering:**

```typescript
function compare(a: Event, b: Event): number {
  if (a.lamportTime !== b.lamportTime) {
    return a.lamportTime > b.lamportTime ? 1 : -1;  // Higher wins
  }
  return a.deviceId > b.deviceId ? 1 : -1;  // Larger string wins
}
```

**Why this ordering:**

1. **Higher Lamport timestamp wins:** A higher Lamport value means the event was generated after the other, either because it happened later on the same device, or because it was generated after receiving events from other devices. It represents "more recent information."

2. **Larger deviceId as tiebreaker:** When two events have the same Lamport value, they were generated truly concurrently (no causal relationship). We need a deterministic tiebreak. DeviceId is stable, globally unique, and comparable. Any deterministic function works here — we use lexicographic comparison.

**Trade-off:** LWW can lose data when two users make legitimate concurrent edits. For task status (a single-valued field), this is acceptable. For richer data (like text), CRDT approaches like OT or YATA would be better.

**Why not CRDTs?** The assignment explicitly requires a custom sync engine without CRDT libraries. LWW with Lamport ordering is the simplest correct approach.

---

## 6. Tombstones

**Decision:** Never hard-delete records. TaskDeleted events create tombstones: `deleted=true` in the materialized view.

**Why tombstones are necessary:**

Suppose Device A deletes Task X at Lamport=5, and Device B is offline. When Device B comes online, it has Task X's old state and sends a `TaskStatusChanged` event at Lamport=3.

Without tombstones:
- Server processes the status change, updates task normally
- The delete is lost — the task "comes back to life"

With tombstones:
- The delete event is stored with `lamportTime=5`
- The status change has `lamportTime=3`
- Conflict resolution: `5 > 3`, so delete wins
- Device B's status change is rejected because the tombstone's Lamport clock is higher

**Delete vs Edit race:**

```
If lamport(delete) > lamport(edit):  Task is deleted
If lamport(edit)   > lamport(delete): Task stays with edit applied
```

This means deletion is NOT unconditionally "stronger" — it participates in the same causal ordering as all other events. This is intentional: it prevents a user on one device from inadvertently deleting a task that another user (on another device) has just done important work on.

**Tombstone storage:**

Tombstones are stored in the `tasks_view` table with `deleted=1`. They are never removed. This means the database grows over time, but ensures that:
- Late-arriving status changes for deleted tasks are correctly rejected
- Deleted tasks can be "undeleted" if a higher-Lamport edit arrives later

---

## 7. Eventual Consistency — Formal Proof of Convergence

**Theorem:** All devices that eventually receive the same set of events will converge to identical materialized state.

**Proof:**

Let `E` be the complete set of events for a student.
Let `N₁, N₂` be two nodes, each having applied some subset of `E`.
Let `f(E)` be the materialized state derived from `E`.

**Step 1: Define a strict total order on events.**

We define `<` on events: `a < b` iff `lamportTime(a) < lamportTime(b)`, or `lamportTime(a) == lamportTime(b)` and `deviceId(a) < deviceId(b)`.

This is a strict total order (irreflexive, asymmetric, transitive) because:
- `lamportTime` is a non-negative integer (totally ordered)
- `deviceId` is a string (totally ordered by lexicographic comparison)
- The pair `(lamportTime, deviceId)` forms a lexicographic product order, which is total and strict given that all `(lamportTime, deviceId)` pairs are distinct for distinct events from the same device

**Step 2: Show the view projection is a function of the total order.**

For each entity (task, session), the materialized state is determined by the winning event: `argmax_{e ∈ E, entityId=id} (lamportTime(e), deviceId(e))`.

This is a pure function of `E` and the ordering.

**Step 3: Show commutativity and idempotency.**

Since the winning event is `argmax` over the set `E` (not a sequence), the order of event application does not affect the result:
- `apply([e1, e2]) = apply([e2, e1])` ✓ (set operation, not sequence)
- `apply([e1, e1]) = apply([e1])` ✓ (set dedup, then argmax)

**Step 4: Convergence follows.**

If `N₁` and `N₂` have both received all events in `E`, they both compute `f(E)` using the same deterministic function. Therefore `state(N₁) = state(N₂) = f(E)`. □

**Caveat:** This proof assumes eventual delivery of all events. The sync engine guarantees this by:
- Storing all pending events locally (survive crashes)
- Retrying on reconnect
- Using monotone server version watermarks for delta sync

---

## 8. Reward Idempotency

**Decision:** Use the `processed_sessions` table as a distributed idempotency key store. Wrap reward logic in a database transaction.

**Implementation:**

```sql
BEGIN TRANSACTION;
  SELECT 1 FROM processed_sessions WHERE sessionId = ?;
  -- IF EXISTS: rollback, return alreadyProcessed=true
  -- IF NOT EXISTS:
  INSERT INTO processed_sessions (sessionId, ...);
  UPDATE students SET coins = coins + 50 WHERE studentId = ?;
COMMIT;
```

**Why a transaction?**

Without a transaction, a race condition is possible:
1. Thread 1: SELECT → not found
2. Thread 2: SELECT → not found
3. Thread 1: INSERT + UPDATE (grants reward)
4. Thread 2: INSERT + UPDATE (grants reward again!)

The transaction + `INSERT` ensures atomicity. SQLite's `INSERT OR IGNORE` (or the unique constraint) means the second `INSERT` silently fails and we can detect this.

**Streak calculation from history (not blind increment):**

```typescript
// WRONG: blindly increment
student.streak += 1;

// RIGHT: derive from history
const days = getAllProcessedSessionDays(studentId);
const streak = countConsecutiveDaysUpToToday(days);
```

Blind increment is wrong because:
- If the same session is replayed, we'd increment twice
- If a sync delivers sessions out of order, the streak would be wrong
- There's no way to "un-increment" if a session is later found to be invalid

Deriving from history is always correct regardless of delivery order.

---

## 9. Notification Idempotency

**Decision:** Three layers of deduplication ensure exactly-once notification.

**Layer 1 — Server (AutomationLayer):**
Before firing the webhook, check `notification_events` table:
```sql
SELECT 1 FROM notification_events WHERE sessionId = ?
```
If found: skip. This survives server restarts.

**Layer 2 — Record before fire:**
Insert the notification log BEFORE making the HTTP call to n8n. If the HTTP call fails, the log is still there. On retry, Layer 1 catches it.

**Layer 3 — n8n (Deduplication node):**
n8n stores processed `sessionId`s in static workflow data. Even if the server somehow fires twice, n8n deduplicates by `sessionId`.

**Result:** The student receives at most one notification per session completion, even under:
- Server restart mid-webhook
- Network timeout causing retry
- Duplicate sync calls
- n8n workflow re-execution

---

## 10. Failure Modes

### 10.1 Client crash during focus session

**Recovery:** On app startup, check `local_focus_sessions` for RUNNING sessions. Calculate elapsed time from `startedAt`. If the session should have completed (elapsed > target), complete it. If the app was backgrounded too long (> 5 sec), fail it.

### 10.2 Network failure during sync

**Recovery:** All pending events remain in `local_events` with `synced=0`. On next sync attempt, they are resent. Server deduplicates via `INSERT OR IGNORE`.

### 10.3 Server crash mid-reward

**Recovery:** The transaction ensures atomicity. If the server crashes after `INSERT INTO processed_sessions` but before `UPDATE students`, the transaction is rolled back and the reward is retried next sync. If the crash happens after `UPDATE students`, the `processed_sessions` row exists and will prevent double-reward.

### 10.4 n8n webhook call hangs indefinitely

**Mitigation:** The `fetch` call uses `AbortSignal.timeout(5000)`. After 5 seconds, the call is abandoned. The notification is already logged in `notification_events`, so it won't be retried (Layer 1 dedup). This means n8n might not receive it — accepted trade-off to prevent blocking the sync response.

### 10.5 Two devices have the same deviceId

**Cause:** This should be impossible with UUID generation, but if it happened (e.g., device cloning), events from both devices would appear identical and the Lamport tiebreak would be undefined.

**Mitigation:** UUIDs have 122 bits of entropy. The probability of collision for any reasonable number of devices is negligible.

---

## 11. Trade-offs

### 11.1 LWW vs CRDT

| | LWW (chosen) | CRDT |
|---|---|---|
| Complexity | Low | High |
| Data loss | Possible (concurrent edits) | None |
| Storage | Low | Higher (per-element state) |
| Suitable for | Single-valued fields (status) | Rich text, counters |

For task status (which has only 3 values and "the latest wins" is semantically correct), LWW is appropriate.

### 11.2 SQLite vs PostgreSQL

SQLite was chosen for simplicity. In production, PostgreSQL would give us:
- Row-level locking (better concurrent write handling)
- Better connection pooling
- Replication support

### 11.3 Operation-based vs State-based replication

We use operation-based (event-based) replication. State-based replication would send the full materialized state on each sync. Operation-based is more efficient (only send deltas) but requires deduplication logic.

---

## 12. Future Improvements

1. **Vector clocks** instead of Lamport clocks for better causality tracking
2. **Partial sync per entity** — only sync changed subjects/chapters
3. **Compression** of the event payload for large syncs
4. **Background sync** using Expo BackgroundFetch for continuous sync without UI open
5. **Conflict UI** — show users when a conflict was resolved and what was overwritten
6. **Event compaction** — periodic snapshots to prevent unbounded event log growth
7. **Optimistic concurrency** — detect write conflicts at the HTTP level using ETags
8. **Multi-student support** — currently hardcoded to student-001

---

## 13. How Convergence Is Guaranteed (Summary)

The system converges because:

1. **All events are assigned a globally unique ID** — duplicates are detected and ignored

2. **All events carry a Lamport timestamp** — this creates a total causal order

3. **Conflict resolution uses a deterministic total order** — `(lamportTime DESC, deviceId DESC)` — which is identical on client and server

4. **The ViewProjector is a pure function** — given the same set of events, it always produces the same state, regardless of the order they arrive

5. **The sync engine guarantees eventual delivery** — pending events are stored locally and retried until successful

Therefore: once all devices have exchanged all events, they will all apply the same deterministic function to the same set of events, producing identical state.

This is the definition of strong eventual consistency (SEC).

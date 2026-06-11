# StudyApp — Offline-First Student Study App

A production-quality offline-first study app demonstrating:
- **Event Sourcing** with materialized views
- **Lamport Clock** conflict resolution
- **Multi-device synchronization** with eventual consistency
- **Idempotent rewards** and notifications
- **n8n automation** pipeline

---

## Architecture Diagram

```
┌─────────────────────────────────────────────────────────────┐
│                    CLIENT (React Native)                    │
│                                                             │
│  User Action                                                │
│      │                                                      │
│      ▼                                                      │
│  incrementLamport()                                         │
│      │                                                      │
│      ▼                                                      │
│  LocalEventStore (SQLite)  ◄── Persisted immediately        │
│      │                                                      │
│      ▼                                                      │
│  LocalViewProjector        ◄── UI updates instantly         │
│  (materialized_state)                                       │
│      │                                                      │
│      ▼                                                      │
│  SyncEngine (background)                                    │
│      │                                                      │
└──────┼──────────────────────────────────────────────────────┘
       │  POST /sync  { pendingEvents[], knownServerVersion }
       ▼
┌─────────────────────────────────────────────────────────────┐
│                    SERVER (Express + SQLite)                │
│                                                             │
│  EventStore (immutable log)                                 │
│      │                                                      │
│      ├─► INSERT OR IGNORE (dedup)                           │
│      │                                                      │
│      ▼                                                      │
│  ViewProjector (server materialized views)                  │
│      │                                                      │
│      ▼                                                      │
│  RewardProcessor                                            │
│      │  ┌─────────────────────────────────────────┐         │
│      │  │ IF NOT IN processed_sessions:           │         │
│      │  │   INSERT processed_sessions             │         │
│      │  │   UPDATE students SET coins += 50       │         │
│      │  │ ELSE: skip (idempotent)                 │         │
│      │  └─────────────────────────────────────────┘         │
│      │                                                      │
│      ▼                                                      │
│  AutomationLayer                                            │
│      │  POST → n8n webhook                                  │
│      │                                                      │
└──────┼──────────────────────────────────────────────────────┘
       │
       ▼
┌─────────────────────────────────────────────────────────────┐
│                        n8n                                  │
│                                                             │
│  Webhook Trigger                                            │
│      │                                                      │
│      ▼                                                      │
│  Deduplication (static data keyed by sessionId)             │
│      │                                                      │
│      ▼                                                      │
│  IF not duplicate → Send Notification → Log                 │
│  IF duplicate     → Log Skip                                │
│      │                                                      │
│      ▼                                                      │
│  POST /mock-notification                                    │
└─────────────────────────────────────────────────────────────┘
```

---

## Sync Flow Diagram

```
Device A (offline)          Server              Device B (offline)
─────────────────           ──────              ─────────────────

[Task → DONE]               
  lamport=5                 
  persist locally           
                            
[Task → IN_PROGRESS]                            [Task → IN_PROGRESS]
  lamport=7                                       lamport=3
  persist locally                                 persist locally

        ◄── comes online ──►

POST /sync                  
pendingEvents=[lamport=5]   ──────────────────►  EventStore.insert()
knownVersion=0              ◄──────────────────  return newEvents
                            
                            ViewProjector.apply(lamport=5)
                            state.task-A = DONE (lamport=5 wins)

                                                POST /sync
                                                pendingEvents=[lamport=3]
                            ◄─────────────────  knownVersion=0
                            ─────────────────►  EventStore.insert()
                                                return newEvents (includes lamport=5)

                                                LocalViewProjector.apply([lamport=5, lamport=3])
                                                → lamport=5 wins → task-A = DONE  ✓

Both devices converge to: task-A = DONE
```

---

## Event Flow

```
User taps "Mark as Done"
         │
         ▼
incrementLamport()  →  lamportTime = N+1
         │
         ▼
event = {
  eventId: UUID,            // globally unique
  entityId: taskId,
  operationType: "TaskStatusChanged",
  lamportTime: N+1,
  deviceId: "device-xxx",
  payload: { newStatus: "DONE" }
}
         │
         ├──► LocalEventStore.append(event)    // sqlite: synced=0
         │
         ├──► LocalViewProjector.apply(event)  // update UI immediately
         │
         └──► React state refresh              // UI re-renders
         
         (background, when online)
         │
         ▼
SyncEngine.sync()
  POST /sync { pendingEvents: [event], knownServerVersion: X }
         │
         ▼
  EventStore.insertEvents()    // server: INSERT OR IGNORE
  ViewProjector.applyEvents()  // server: update materialized view
  RewardProcessor (if session complete)
         │
         ▼
  return { newEvents: [...delta], serverVersion: Y }
         │
         ▼
  markSynced([event.eventId])    // sqlite: synced=1
  storeRemoteEvents(newEvents)   // merge remote events
  applyEvents(newEvents)         // update local materialized view
  setServerVersion(Y)
```

---

## Setup Instructions

### Prerequisites

- Node.js 20+
- npm 9+
- Expo CLI (`npm install -g expo-cli`)
- n8n (optional, for automation): `npm install -g n8n`

### 1. Clone the repository

```bash
git clone <repo-url>
cd studyapp
```

### 2. Install backend dependencies

```bash
cd backend
npm install
```

### 3. Install mobile dependencies

```bash
cd ../mobile
npm install
```

---

## Run Backend

```bash
cd backend
npm run dev
```

Server starts at `http://localhost:3000`

**Available endpoints:**

| Method | Path | Description |
|--------|------|-------------|
| POST | /sync | Core sync endpoint |
| GET | /state | Materialized student state |
| GET | /health | Health check |
| GET | /debug/events | All events in store |
| GET | /debug/state | Debug materialized state |
| GET | /debug/notifications | Notification log |
| POST | /mock-notification | Simulate n8n callback |

---

## Run Frontend

```bash
cd mobile
npx expo start
```

- Press `i` for iOS simulator
- Press `a` for Android emulator
- Press `w` for web browser

**To simulate two devices:**

Open two browser tabs on `http://localhost:19006`. Each tab will generate a unique `deviceId`, simulating two independent devices.

---

## Run n8n

```bash
# Start n8n 
npx n8n start

# n8n runs at http://localhost:5678
```

**Import the workflow:**

1. Open n8n at `http://localhost:5678`
2. Click "Import from file"
3. Select `n8n/workflow.json`
4. Activate the workflow
5. The webhook URL will be: `http://localhost:5678/webhook/study-reward`

**Configure backend to use n8n:**

```bash
# In backend/.env
N8N_WEBHOOK_URL=http://localhost:5678/webhook/study-reward
```

---

## Run Tests

```bash
cd backend

# All tests
npm test

# Unit tests only
npx jest tests/unit.test.ts

# Integration tests
npx jest tests/integration.test.ts

# Property-based convergence tests
npx jest tests/convergence.test.ts

# Watch mode
npm run test:watch
```

---

## Conflict Scenarios

### Scenario 1: Two devices edit the same task offline

1. Open two browser tabs (two devices)
2. In **Dev Panel**, click "🔴 Offline" on both
3. In tab 1: navigate to Syllabus, mark Task A as `DONE`
4. In tab 2: navigate to Syllabus, mark Task A as `IN_PROGRESS`
5. In tab 1: click "🟢 Online", then "Sync Now"
6. In tab 2: click "🟢 Online", then "Sync Now"
7. Both devices will show the **same** status (higher Lamport wins)

### Scenario 2: Delete vs Edit

1. Device A: go offline
2. Device B: go offline
3. Device A: delete Task B (creates a tombstone event with lamport=N)
4. Device B: mark Task B as DONE (event with lamport=M)
5. Bring both online and sync
6. If N > M: Task B is deleted. If M > N: Task B is DONE.

### Scenario 3: Reward counted once across duplicate syncs

1. Complete a focus session on Device A
2. In Dev Panel: click "Duplicate Sync" (sends same events twice)
3. Check server state at `GET /state`
4. Coins should be exactly `+50`, not `+100`


## Testing Instructions

```bash
# Backend tests
cd backend
npm test

# Expected output:
# ✓ ConflictResolver (6 tests)
# ✓ EventStore (4 tests)
# ✓ ViewProjector (3 tests)
# ✓ RewardProcessor (3 tests)
# ✓ Sync Integration (12 tests)
# ✓ Property-Based Convergence (6 properties, 200 runs each)
```
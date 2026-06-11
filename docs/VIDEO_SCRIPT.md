# Demo Video Script — 5 Minutes

## Setup Before Recording

```bash
# Terminal 1: Backend
cd backend && npm run dev

# Terminal 2: Mobile web
cd mobile && npx expo start --web

# Browser: Open TWO tabs at http://localhost:19006
# Arrange: Tab 1 (left half) = "Device A / Phone"
#          Tab 2 (right half) = "Device B / Laptop"
# Terminal: Keep backend logs visible
```

---

## [0:00–0:30] — Introduction

**[Screen: Both tabs side by side, backend running]**

> "This is an offline-first student study app built with React Native, Express, SQLite, and n8n.
>
> What you're seeing are two separate browser tabs, each representing a different device — a phone and a laptop. Both have unique Device IDs generated on first load.
>
> The core engineering challenge is: how do these two devices stay in sync when either one can go offline at any time, make changes, and reconnect?"

**[Action: Show Dev Panel in both tabs — point out Device IDs]**

> "In the Dev Panel, you can see each device's unique ID, their current Lamport clock value, and how many events are pending sync."

---

## [0:30–1:15] — Both Devices Online and Synced

**[Screen: Both tabs on Syllabus screen]**

> "Right now, both devices are online and synced. They're showing identical syllabus data — same subjects, same task statuses."

**[Action: Click "Sync Now" on both — show server version matching]**

> "After sync, both devices report the same server version. The server is the authoritative event log, but it's not required for the app to function."

**[Action: Mark Task 1 as IN_PROGRESS on Device A]**

> "When Device A marks a task as In Progress, it creates an event with the next Lamport timestamp and persists it locally *first*, before any network call."

**[Action: Click Sync Now — Device B updates]**

> "After sync, Device B receives that event and updates its local view. Both devices are now converged."

---

## [1:15–2:30] — Offline Conflict Scenario

**[Action: Switch to Dev Panel on BOTH tabs, toggle Offline on both]**

> "Now I'll take both devices offline. They can no longer communicate with the server."

**[Action: On Device A (Tab 1) — Syllabus — Mark Task 1 as DONE]**

> "Device A marks Task 1 as DONE. This creates a TaskStatusChanged event with Lamport clock... let's say 8. It's stored locally with synced=false."

**[Action: On Device B (Tab 2) — Syllabus — Mark Task 1 as IN_PROGRESS]**

> "Device B, still offline, marks the SAME task as IN_PROGRESS. This creates a conflicting event with Lamport clock 5 — a lower value, because Device B hasn't received Device A's events yet."

**[Screen: Both tabs showing different statuses for Task 1]**

> "We now have a genuine conflict. Two devices, both offline, made different decisions about the same task."

---

## [2:30–3:30] — Reconnect and Convergence

**[Action: Toggle Device A online — click Sync Now]**

> "Device A comes back online and syncs its events to the server. The server stores the TaskStatusChanged at Lamport=8."

**[Action: Toggle Device B online — click Sync Now]**

> "Device B syncs. The server receives the Lamport=5 event... and also returns Device A's Lamport=8 event in the response."

**[Action: Point to both tabs — both now show DONE]**

> "Watch. Both tabs now show DONE. The conflict was resolved automatically: Lamport=8 beats Lamport=5. The higher logical timestamp wins."

**[Screen: Dev Panel — show Lamport clock and server version matching]**

> "The Lamport clocks have merged: max(8, 5) + 1 = 9. The server version is identical on both devices. They have converged."

---

## [3:30–4:15] — Reward Idempotency

**[Action: On Device A Dev Panel — Click "Replay Session"]**

> "Now let's test reward idempotency. I'll complete a focus session on Device A."

**[Action: Click "Duplicate Sync" in Dev Panel]**

> "I'll now click 'Duplicate Sync', which sends the same events to the server twice — simulating a retry after a network failure."

**[Action: Open terminal showing server logs]**

> "In the server logs, you can see the second sync call processes the same FocusSessionCompleted event, but the RewardProcessor detects it's already in the `processed_sessions` table and returns `alreadyProcessed: true`."

**[Action: GET /state in browser or curl]**

```bash
curl http://localhost:3000/state | jq '.coins'
```

> "Coins are exactly 50 — not 100. The reward was granted exactly once."

---

## [4:15–5:00] — Notification Pipeline

**[Action: Show notification log in Dev Panel]**

> "When the reward was granted, the server fired a webhook to n8n."

**[Action: Show n8n workflow in browser]**

> "In n8n, you can see the workflow: Webhook Trigger → Deduplication → Send Notification → Log. The deduplication node checks if this sessionId has already been processed."

**[Action: Back to app — show notification log]**

> "The notification was received and logged. If I trigger the same session again — which the Duplicate Sync did — n8n detects the duplicate sessionId and skips it."

**[Screen: Notification log showing one entry, not two]**

> "One notification. One reward. Exactly once."

**[Final screen: Both devices side by side, identical state]**

> "To summarize: event sourcing gives us an immutable audit trail. Lamport clocks give us a deterministic ordering without trusting device clocks. Identical conflict resolution rules on client and server guarantee convergence. And idempotency keys prevent duplicate rewards and notifications, no matter how many times events are replayed."

---

## Key Talking Points (for live Q&A)

**Q: What happens if the server is down for days?**
> Events accumulate locally. When connectivity returns, the full pending event list syncs. The server processes them in Lamport order. Nothing is lost.

**Q: What's the difference between Lamport clocks and vector clocks?**
> Lamport clocks give a total order but can't distinguish concurrent from causally-ordered events. Vector clocks can, but require O(n) space per event where n is the number of devices. For our conflict resolution strategy (LWW), Lamport is sufficient and simpler.

**Q: Why not use Firebase or Replicache?**
> Firebase uses wall-clock timestamps (problematic). Replicache is excellent but opaque. Building our own sync engine lets us demonstrate understanding of the underlying distributed systems primitives: event ordering, deduplication, conflict resolution, and idempotency.

**Q: What happens if two devices have the same Lamport clock?**
> The deviceId tiebreak resolves it. Since deviceIds are UUIDs, lexicographic comparison gives a stable, deterministic winner. This is a strict total order over all events.

import React, { useState, useEffect } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  ScrollView,
  StyleSheet,
  TextInput,
  Alert,
  Switch,
} from 'react-native';
import { useApp } from '../../shared/hooks/useApp';
import { v4 as uuidv4 } from 'uuid';

interface DevLog {
  id: string;
  timestamp: string;
  message: string;
  type: 'info' | 'success' | 'error' | 'warn';
}

export function DevPanel() {
  const {
    state,
    syncState,
    isOnline,
    deviceId,
    syncNow,
    setOnline,
    updateTaskStatus,
    deleteTask,
    startFocusSession,
    completeFocusSession,
    reloadState,
  } = useApp();

  const [logs, setLogs] = useState<DevLog[]>([]);
  const [serverLogs, setServerLogs] = useState<string[]>([]);

  const log = (message: string, type: DevLog['type'] = 'info') => {
    setLogs((prev) => [
      {
        id: uuidv4(),
        timestamp: new Date().toLocaleTimeString(),
        message,
        type,
      },
      ...prev.slice(0, 49),
    ]);
  };

  const fetchServerNotifications = async () => {
    try {
      const res = await fetch('http://localhost:3000/debug/notifications');
      const data = await res.json();
      setServerLogs(
        data.logs.map((l: { timestamp: string; sessionId: string; message: string }) =>
          `[${l.timestamp.substring(11, 19)}] ${l.sessionId.substring(0, 8)}... ${l.message}`
        )
      );
    } catch {
      log('Failed to fetch notification logs', 'error');
    }
  };

  useEffect(() => {
    fetchServerNotifications();
    const interval = setInterval(fetchServerNotifications, 5000);
    return () => clearInterval(interval);
  }, []);

  // ── Scenario Helpers ───────────────────────────────────────────────────────

  const handlePhoneDone = async () => {
    const tasks = state ? Object.values(state.tasks).filter((t) => !t.deleted) : [];
    if (tasks.length === 0) {
      log('No tasks available', 'warn');
      return;
    }
    const task = tasks[0];
    await updateTaskStatus(task.taskId, 'DONE', task.status);
    log(`📱 Phone → DONE: ${task.title}`, 'success');
  };

  const handleLaptopInProgress = async () => {
    const tasks = state ? Object.values(state.tasks).filter((t) => !t.deleted) : [];
    if (tasks.length === 0) {
      log('No tasks available', 'warn');
      return;
    }
    const task = tasks[0];
    await updateTaskStatus(task.taskId, 'IN_PROGRESS', task.status);
    log(`💻 Laptop → IN_PROGRESS: ${task.title}`, 'warn');
  };

  const handleDeleteTask = async () => {
    const tasks = state ? Object.values(state.tasks).filter((t) => !t.deleted) : [];
    if (tasks.length === 0) {
      log('No tasks available', 'warn');
      return;
    }
    const task = tasks[tasks.length - 1];
    await deleteTask(task.taskId);
    log(`🗑 Deleted task: ${task.title}`, 'warn');
  };

  const handleReplaySession = async () => {
    log('Starting replay session...', 'info');
    const sessionId = await startFocusSession(1); // 1 min for demo
    log(`▶ Session started: ${sessionId.substring(0, 8)}...`, 'info');
    setTimeout(async () => {
      await completeFocusSession(sessionId, 1);
      log(`✅ Session completed (replay): +50 coins`, 'success');
    }, 2000);
  };

  const handleDuplicateSync = async () => {
    log('Triggering duplicate sync...', 'info');
    await syncNow();
    await syncNow(); // second call should be idempotent
    log('Double sync complete - state should be consistent', 'success');
  };

  const handleGenerateConflict = async () => {
    const tasks = state ? Object.values(state.tasks).filter((t) => !t.deleted) : [];
    if (tasks.length === 0) {
      log('No tasks available', 'warn');
      return;
    }
    const task = tasks[0];
    log(`⚡ Generating conflict on: ${task.title}`, 'warn');
    // Rapidly dispatch two conflicting status changes
    await updateTaskStatus(task.taskId, 'DONE', task.status);
    await updateTaskStatus(task.taskId, 'IN_PROGRESS', 'DONE');
    log('Conflict generated — Lamport ordering will resolve', 'warn');
  };

  const handleSync = async () => {
    log('Syncing...', 'info');
    await syncNow();
    log(
      `Sync complete. Server v${syncState.serverVersion}, Lamport ${syncState.lamportClock}`,
      'success'
    );
  };

  const handleClearLogs = () => setLogs([]);

  const taskCount = state ? Object.values(state.tasks).filter((t) => !t.deleted).length : 0;
  const sessionCount = state ? Object.values(state.focusSessions).length : 0;

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      <Text style={styles.title}>🛠 Dev Panel</Text>

      {/* Device Info */}
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Device Info</Text>
        <InfoRow label="Device ID" value={deviceId} mono />
        <InfoRow
          label="Lamport Clock"
          value={String(syncState.lamportClock)}
          mono
        />
        <InfoRow
          label="Server Version"
          value={String(syncState.serverVersion)}
          mono
        />
        <InfoRow
          label="Pending Events"
          value={String(syncState.pendingEventCount)}
          valueColor={syncState.pendingEventCount > 0 ? '#f39c12' : '#27ae60'}
        />
        <InfoRow label="Sync Status" value={syncState.status} />
        <InfoRow label="Student" value="student-001" mono />
        <InfoRow label="Coins" value={String(state?.coins ?? 0)} />
        <InfoRow label="Streak" value={`${state?.streak ?? 0} days`} />
        <InfoRow label="Tasks" value={String(taskCount)} />
        <InfoRow label="Sessions" value={String(sessionCount)} />
      </View>

      {/* Connection Control */}
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Connection Control</Text>
        <View style={styles.switchRow}>
          <Text style={styles.switchLabel}>
            {isOnline ? '🟢 Online' : '🔴 Offline'}
          </Text>
          <Switch
            value={isOnline}
            onValueChange={(v) => {
              setOnline(v);
              log(v ? '🟢 Went online' : '🔴 Went offline', 'info');
            }}
            trackColor={{ false: '#c0392b', true: '#27ae60' }}
            thumbColor="#fff"
          />
        </View>
      </View>

      {/* Sync Controls */}
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Sync Controls</Text>
        <BtnRow>
          <PanelButton label="Sync Now" onPress={handleSync} color="#7c6af7" />
          <PanelButton
            label="Duplicate Sync"
            onPress={handleDuplicateSync}
            color="#2980b9"
          />
        </BtnRow>
        <BtnRow>
          <PanelButton
            label="Reload State"
            onPress={async () => {
              await reloadState();
              log('State reloaded from local DB', 'info');
            }}
            color="#555"
          />
        </BtnRow>
      </View>

      {/* Conflict Scenarios */}
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Conflict Scenarios</Text>
        <BtnRow>
          <PanelButton
            label="📱 Phone → DONE"
            onPress={handlePhoneDone}
            color="#27ae60"
          />
          <PanelButton
            label="💻 Laptop → IN_PROGRESS"
            onPress={handleLaptopInProgress}
            color="#f39c12"
          />
        </BtnRow>
        <BtnRow>
          <PanelButton
            label="Delete Task"
            onPress={handleDeleteTask}
            color="#c0392b"
          />
          <PanelButton
            label="Generate Conflict"
            onPress={handleGenerateConflict}
            color="#8e44ad"
          />
        </BtnRow>
        <BtnRow>
          <PanelButton
            label="Replay Session"
            onPress={handleReplaySession}
            color="#16a085"
          />
        </BtnRow>
      </View>

      {/* Materialized State */}
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Materialized State (Tasks)</Text>
        <ScrollView horizontal style={styles.codeScroll}>
          <Text style={styles.code}>
            {state
              ? JSON.stringify(
                  Object.values(state.tasks)
                    .filter((t) => !t.deleted)
                    .map((t) => ({
                      id: t.taskId.substring(0, 8),
                      status: t.status,
                      lamport: t.lamportTime,
                      device: t.deviceId.substring(0, 8),
                    })),
                  null,
                  2
                )
              : 'Loading...'}
          </Text>
        </ScrollView>
      </View>

      {/* Server Notification Logs */}
      <View style={styles.card}>
        <View style={styles.cardHeaderRow}>
          <Text style={styles.cardTitle}>Notification Log</Text>
          <TouchableOpacity onPress={fetchServerNotifications}>
            <Text style={styles.refreshBtn}>↻ Refresh</Text>
          </TouchableOpacity>
        </View>
        {serverLogs.length === 0 ? (
          <Text style={styles.emptyLog}>No notifications yet</Text>
        ) : (
          serverLogs.map((log, i) => (
            <Text key={i} style={styles.logEntry}>
              {log}
            </Text>
          ))
        )}
      </View>

      {/* Local Event Log */}
      <View style={styles.card}>
        <View style={styles.cardHeaderRow}>
          <Text style={styles.cardTitle}>Event Log</Text>
          <TouchableOpacity onPress={handleClearLogs}>
            <Text style={styles.refreshBtn}>✕ Clear</Text>
          </TouchableOpacity>
        </View>
        {logs.length === 0 ? (
          <Text style={styles.emptyLog}>Perform actions to see events</Text>
        ) : (
          logs.map((l) => (
            <Text
              key={l.id}
              style={[styles.logEntry, logTypeStyle(l.type)]}
            >
              [{l.timestamp}] {l.message}
            </Text>
          ))
        )}
      </View>
    </ScrollView>
  );
}

function InfoRow({
  label,
  value,
  mono,
  valueColor,
}: {
  label: string;
  value: string;
  mono?: boolean;
  valueColor?: string;
}) {
  return (
    <View style={styles.infoRow}>
      <Text style={styles.infoLabel}>{label}</Text>
      <Text
        style={[
          styles.infoValue,
          mono && styles.monoText,
          valueColor ? { color: valueColor } : null,
        ]}
        numberOfLines={1}
      >
        {value}
      </Text>
    </View>
  );
}

function BtnRow({ children }: { children: React.ReactNode }) {
  return <View style={styles.btnRow}>{children}</View>;
}

function PanelButton({
  label,
  onPress,
  color,
}: {
  label: string;
  onPress: () => void;
  color: string;
}) {
  return (
    <TouchableOpacity
      style={[styles.panelBtn, { backgroundColor: color }]}
      onPress={onPress}
    >
      <Text style={styles.panelBtnText}>{label}</Text>
    </TouchableOpacity>
  );
}

function logTypeStyle(type: DevLog['type']) {
  const colors: Record<DevLog['type'], string> = {
    info: '#aaa',
    success: '#27ae60',
    warn: '#f39c12',
    error: '#c0392b',
  };
  return { color: colors[type] };
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0f0f1a' },
  content: { padding: 16, paddingBottom: 40 },
  title: {
    fontSize: 24,
    fontWeight: '700',
    color: '#fff',
    marginBottom: 16,
  },
  card: {
    backgroundColor: '#1a1a2e',
    borderRadius: 14,
    padding: 16,
    marginBottom: 14,
  },
  cardTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: '#888',
    textTransform: 'uppercase',
    letterSpacing: 1,
    marginBottom: 12,
  },
  cardHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 12,
  },
  refreshBtn: { color: '#7c6af7', fontSize: 13 },
  infoRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 6,
    borderBottomWidth: 1,
    borderBottomColor: '#ffffff0a',
  },
  infoLabel: { fontSize: 13, color: '#777' },
  infoValue: { fontSize: 13, color: '#ddd', maxWidth: '60%' },
  monoText: { fontFamily: 'monospace', fontSize: 11 },
  switchRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  switchLabel: { fontSize: 15, color: '#ddd' },
  btnRow: { flexDirection: 'row', gap: 10, marginBottom: 10 },
  panelBtn: {
    flex: 1,
    paddingVertical: 10,
    borderRadius: 10,
    alignItems: 'center',
  },
  panelBtnText: { fontSize: 12, fontWeight: '700', color: '#fff' },
  codeScroll: { maxHeight: 200 },
  code: {
    fontFamily: 'monospace',
    fontSize: 11,
    color: '#7ec8e3',
    lineHeight: 18,
  },
  emptyLog: { color: '#444', fontSize: 13, fontStyle: 'italic' },
  logEntry: {
    fontFamily: 'monospace',
    fontSize: 11,
    color: '#aaa',
    lineHeight: 18,
  },
});

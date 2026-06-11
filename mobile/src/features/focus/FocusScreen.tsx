import React, { useState } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  ScrollView,
  Alert,
} from 'react-native';
import { useFocusSession } from './useFocusSession';
import { useApp } from '../../shared/hooks/useApp';

const TIMER_OPTIONS = [15, 25, 45, 60];

function formatTime(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function FocusScreen() {
  const { state, syncState, isOnline } = useApp();
  const { timerState, start, giveUp, reset } = useFocusSession();
  const [selectedMinutes, setSelectedMinutes] = useState(25);

  const isRunning = timerState.status === 'running';
  const isDone =
    timerState.status === 'completed' ||
    timerState.status === 'failed_give_up' ||
    timerState.status === 'failed_app_switch';

  const sessions = state ? Object.values(state.focusSessions) : [];
  const successCount = sessions.filter((s) => s.status === 'SUCCESS').length;

  const handleGiveUp = () => {
    Alert.alert(
      'Give Up?',
      'This will end your focus session and you won\'t earn coins.',
      [
        { text: 'Keep Going', style: 'cancel' },
        { text: 'Give Up', style: 'destructive', onPress: giveUp },
      ]
    );
  };

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      {/* Header */}
      <View style={styles.header}>
        <Text style={styles.headerTitle}>Focus Session</Text>
        <View style={styles.statsRow}>
          <View style={styles.statBadge}>
            <Text style={styles.statValue}>{state?.coins ?? 0}</Text>
            <Text style={styles.statLabel}>Coins</Text>
          </View>
          <View style={styles.statBadge}>
            <Text style={styles.statValue}>{state?.streak ?? 0}</Text>
            <Text style={styles.statLabel}>Day Streak</Text>
          </View>
          <View style={styles.statBadge}>
            <Text style={styles.statValue}>{state?.todayFocusMinutes ?? 0}</Text>
            <Text style={styles.statLabel}>Min Today</Text>
          </View>
        </View>
      </View>

      {/* Connection status */}
      <View style={[styles.statusBar, isOnline ? styles.online : styles.offline]}>
        <Text style={styles.statusText}>
          {isOnline ? '🟢 Online' : '🔴 Offline'} ·{' '}
          {syncState.pendingEventCount > 0
            ? `${syncState.pendingEventCount} events pending sync`
            : 'All synced'}
        </Text>
      </View>

      {/* Timer display */}
      <View style={styles.timerContainer}>
        <View style={styles.progressRing}>
          <Text style={styles.timerText}>
            {formatTime(timerState.remainingSeconds)}
          </Text>
          <Text style={styles.progressText}>
            {Math.round(timerState.progressPercent)}%
          </Text>
        </View>

        {isRunning && (
          <Text style={styles.targetText}>
            {timerState.targetMinutes} min session
          </Text>
        )}
      </View>

      {/* Duration picker (idle only) */}
      {!isRunning && !isDone && (
        <View style={styles.durationPicker}>
          <Text style={styles.sectionLabel}>Duration</Text>
          <View style={styles.optionsRow}>
            {TIMER_OPTIONS.map((min) => (
              <TouchableOpacity
                key={min}
                style={[
                  styles.optionBtn,
                  selectedMinutes === min && styles.optionBtnActive,
                ]}
                onPress={() => setSelectedMinutes(min)}
              >
                <Text
                  style={[
                    styles.optionText,
                    selectedMinutes === min && styles.optionTextActive,
                  ]}
                >
                  {min}m
                </Text>
              </TouchableOpacity>
            ))}
          </View>
        </View>
      )}

      {/* Action buttons */}
      <View style={styles.actions}>
        {timerState.status === 'idle' && (
          <TouchableOpacity
            style={styles.primaryBtn}
            onPress={() => start(selectedMinutes)}
          >
            <Text style={styles.primaryBtnText}>Start Focus</Text>
          </TouchableOpacity>
        )}

        {isRunning && (
          <TouchableOpacity
            style={[styles.primaryBtn, styles.dangerBtn]}
            onPress={handleGiveUp}
          >
            <Text style={styles.primaryBtnText}>Give Up</Text>
          </TouchableOpacity>
        )}

        {isDone && (
          <>
            <View style={styles.resultCard}>
              {timerState.status === 'completed' && (
                <>
                  <Text style={styles.resultEmoji}>🎉</Text>
                  <Text style={styles.resultTitle}>Session Complete!</Text>
                  <Text style={styles.resultSubtitle}>+50 coins earned</Text>
                </>
              )}
              {timerState.status === 'failed_give_up' && (
                <>
                  <Text style={styles.resultEmoji}>😔</Text>
                  <Text style={styles.resultTitle}>Session Ended</Text>
                  <Text style={styles.resultSubtitle}>You gave up. Try again!</Text>
                </>
              )}
              {timerState.status === 'failed_app_switch' && (
                <>
                  <Text style={styles.resultEmoji}>📱</Text>
                  <Text style={styles.resultTitle}>Session Failed</Text>
                  <Text style={styles.resultSubtitle}>App was switched. Stay focused!</Text>
                </>
              )}
            </View>
            <TouchableOpacity style={styles.primaryBtn} onPress={reset}>
              <Text style={styles.primaryBtnText}>New Session</Text>
            </TouchableOpacity>
          </>
        )}
      </View>

      {/* Session history */}
      <View style={styles.history}>
        <Text style={styles.sectionLabel}>
          Session History ({successCount} completed)
        </Text>
        {sessions
          .sort((a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime())
          .slice(0, 5)
          .map((session) => (
            <View key={session.sessionId} style={styles.sessionRow}>
              <Text style={styles.sessionIcon}>
                {session.status === 'SUCCESS'
                  ? '✅'
                  : session.status === 'RUNNING'
                  ? '⏱️'
                  : '❌'}
              </Text>
              <View style={styles.sessionInfo}>
                <Text style={styles.sessionTitle}>
                  {session.targetMinutes} min session
                </Text>
                <Text style={styles.sessionDate}>
                  {new Date(session.startedAt).toLocaleTimeString()}
                </Text>
              </View>
              <Text style={styles.sessionStatus}>{session.status}</Text>
            </View>
          ))}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0f0f1a' },
  content: { padding: 20, paddingBottom: 40 },
  header: { marginBottom: 16 },
  headerTitle: {
    fontSize: 28,
    fontWeight: '700',
    color: '#fff',
    marginBottom: 12,
  },
  statsRow: { flexDirection: 'row', gap: 12 },
  statBadge: {
    flex: 1,
    backgroundColor: '#1a1a2e',
    borderRadius: 12,
    padding: 12,
    alignItems: 'center',
  },
  statValue: { fontSize: 22, fontWeight: '700', color: '#7c6af7' },
  statLabel: { fontSize: 11, color: '#888', marginTop: 2 },
  statusBar: {
    borderRadius: 8,
    padding: 8,
    marginBottom: 20,
    alignItems: 'center',
  },
  online: { backgroundColor: '#1a2a1a' },
  offline: { backgroundColor: '#2a1a1a' },
  statusText: { fontSize: 12, color: '#aaa' },
  timerContainer: { alignItems: 'center', marginVertical: 32 },
  progressRing: {
    width: 200,
    height: 200,
    borderRadius: 100,
    backgroundColor: '#1a1a2e',
    borderWidth: 6,
    borderColor: '#7c6af7',
    alignItems: 'center',
    justifyContent: 'center',
  },
  timerText: { fontSize: 42, fontWeight: '700', color: '#fff' },
  progressText: { fontSize: 14, color: '#7c6af7', marginTop: 4 },
  targetText: { marginTop: 12, fontSize: 14, color: '#888' },
  durationPicker: { marginBottom: 24 },
  sectionLabel: {
    fontSize: 14,
    fontWeight: '600',
    color: '#888',
    textTransform: 'uppercase',
    letterSpacing: 1,
    marginBottom: 12,
  },
  optionsRow: { flexDirection: 'row', gap: 10 },
  optionBtn: {
    flex: 1,
    paddingVertical: 12,
    backgroundColor: '#1a1a2e',
    borderRadius: 10,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: 'transparent',
  },
  optionBtnActive: { borderColor: '#7c6af7', backgroundColor: '#1e1a3e' },
  optionText: { fontSize: 15, color: '#888', fontWeight: '600' },
  optionTextActive: { color: '#7c6af7' },
  actions: { marginBottom: 32 },
  primaryBtn: {
    backgroundColor: '#7c6af7',
    borderRadius: 14,
    paddingVertical: 16,
    alignItems: 'center',
  },
  dangerBtn: { backgroundColor: '#c0392b' },
  primaryBtnText: { fontSize: 17, fontWeight: '700', color: '#fff' },
  resultCard: {
    backgroundColor: '#1a1a2e',
    borderRadius: 14,
    padding: 24,
    alignItems: 'center',
    marginBottom: 16,
  },
  resultEmoji: { fontSize: 48, marginBottom: 8 },
  resultTitle: { fontSize: 20, fontWeight: '700', color: '#fff' },
  resultSubtitle: { fontSize: 14, color: '#888', marginTop: 4 },
  history: { marginTop: 8 },
  sessionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#1a1a2e',
    borderRadius: 10,
    padding: 12,
    marginBottom: 8,
    gap: 12,
  },
  sessionIcon: { fontSize: 20 },
  sessionInfo: { flex: 1 },
  sessionTitle: { fontSize: 14, color: '#fff', fontWeight: '600' },
  sessionDate: { fontSize: 12, color: '#666', marginTop: 2 },
  sessionStatus: { fontSize: 11, color: '#666' },
});

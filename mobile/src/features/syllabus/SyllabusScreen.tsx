import React, { useMemo, useState } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  ScrollView,
  StyleSheet,
  Alert,
} from 'react-native';
import { useApp } from '../../shared/hooks/useApp';
import { Task, TaskStatus } from '../../../../shared/types';

const STATUS_ORDER: Record<TaskStatus, number> = {
  NOT_STARTED: 0,
  IN_PROGRESS: 1,
  DONE: 2,
};

const STATUS_COLORS: Record<TaskStatus, string> = {
  NOT_STARTED: '#444',
  IN_PROGRESS: '#f39c12',
  DONE: '#27ae60',
};

const STATUS_ICONS: Record<TaskStatus, string> = {
  NOT_STARTED: '○',
  IN_PROGRESS: '◐',
  DONE: '●',
};

function nextStatus(current: TaskStatus): TaskStatus {
  if (current === 'NOT_STARTED') return 'IN_PROGRESS';
  if (current === 'IN_PROGRESS') return 'DONE';
  return 'NOT_STARTED';
}

function chapterProgress(tasks: Task[]): number {
  const active = tasks.filter((t) => !t.deleted);
  if (active.length === 0) return 0;
  const done = active.filter((t) => t.status === 'DONE').length;
  return Math.round((done / active.length) * 100);
}

export function SyllabusScreen() {
  const { state, updateTaskStatus, deleteTask } = useApp();
  const [expandedChapters, setExpandedChapters] = useState<Set<string>>(new Set());

  const syllabus = useMemo(() => {
    if (!state) return [];

    return Object.values(state.subjects).map((subject) => {
      const chapters = Object.values(state.chapters)
        .filter((c) => c.subjectId === subject.subjectId)
        .map((chapter) => {
          const tasks = Object.values(state.tasks).filter(
            (t) => t.chapterId === chapter.chapterId && !t.deleted
          );
          const progress = chapterProgress(tasks);
          return { ...chapter, tasks, progress };
        });

      const subjectProgress =
        chapters.length > 0
          ? Math.round(chapters.reduce((sum, c) => sum + c.progress, 0) / chapters.length)
          : 0;

      return { ...subject, chapters, subjectProgress };
    });
  }, [state]);

  const toggleChapter = (chapterId: string) => {
    setExpandedChapters((prev) => {
      const next = new Set(prev);
      if (next.has(chapterId)) next.delete(chapterId);
      else next.add(chapterId);
      return next;
    });
  };

  const handleStatusChange = async (task: Task) => {
    const next = nextStatus(task.status);
    await updateTaskStatus(task.taskId, next, task.status);
  };

  const handleDelete = (task: Task) => {
    Alert.alert(
      'Delete Task',
      `Delete "${task.title}"? This cannot be undone.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: () => deleteTask(task.taskId),
        },
      ]
    );
  };

  if (!state) {
    return (
      <View style={styles.loading}>
        <Text style={styles.loadingText}>Loading syllabus...</Text>
      </View>
    );
  }

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      <Text style={styles.title}>Syllabus Progress</Text>

      {syllabus.map((subject) => (
        <View key={subject.subjectId} style={styles.subjectCard}>
          {/* Subject header */}
          <View style={styles.subjectHeader}>
            <View style={styles.subjectTitleRow}>
              <Text style={styles.subjectTitle}>{subject.title}</Text>
              <Text style={styles.subjectPercent}>{subject.subjectProgress}%</Text>
            </View>
            <View style={styles.progressBarBg}>
              <View
                style={[
                  styles.progressBarFill,
                  { width: `${subject.subjectProgress}%` },
                ]}
              />
            </View>
          </View>

          {/* Chapters */}
          {subject.chapters.map((chapter) => (
            <View key={chapter.chapterId} style={styles.chapterContainer}>
              <TouchableOpacity
                style={styles.chapterHeader}
                onPress={() => toggleChapter(chapter.chapterId)}
              >
                <Text style={styles.chapterIcon}>
                  {expandedChapters.has(chapter.chapterId) ? '▼' : '▶'}
                </Text>
                <Text style={styles.chapterTitle}>{chapter.title}</Text>
                <View style={styles.chapterMeta}>
                  <Text style={styles.chapterPercent}>{chapter.progress}%</Text>
                  <Text style={styles.taskCount}>
                    {chapter.tasks.filter((t) => t.status === 'DONE').length}/
                    {chapter.tasks.length}
                  </Text>
                </View>
              </TouchableOpacity>

              {/* Chapter progress bar */}
              <View style={styles.chapterProgressBg}>
                <View
                  style={[
                    styles.chapterProgressFill,
                    { width: `${chapter.progress}%` },
                  ]}
                />
              </View>

              {/* Tasks (when expanded) */}
              {expandedChapters.has(chapter.chapterId) && (
                <View style={styles.taskList}>
                  {chapter.tasks.length === 0 && (
                    <Text style={styles.noTasks}>No tasks in this chapter</Text>
                  )}
                  {chapter.tasks.map((task) => (
                    <View key={task.taskId} style={styles.taskRow}>
                      <TouchableOpacity
                        style={styles.taskStatusBtn}
                        onPress={() => handleStatusChange(task)}
                      >
                        <Text
                          style={[
                            styles.taskStatusIcon,
                            { color: STATUS_COLORS[task.status] },
                          ]}
                        >
                          {STATUS_ICONS[task.status]}
                        </Text>
                      </TouchableOpacity>

                      <Text
                        style={[
                          styles.taskTitle,
                          task.status === 'DONE' && styles.taskDone,
                        ]}
                      >
                        {task.title}
                      </Text>

                      <View style={styles.taskActions}>
                        <View
                          style={[
                            styles.statusBadge,
                            { backgroundColor: STATUS_COLORS[task.status] + '33' },
                          ]}
                        >
                          <Text
                            style={[
                              styles.statusBadgeText,
                              { color: STATUS_COLORS[task.status] },
                            ]}
                          >
                            {task.status.replace('_', ' ')}
                          </Text>
                        </View>

                        <TouchableOpacity
                          style={styles.deleteBtn}
                          onPress={() => handleDelete(task)}
                        >
                          <Text style={styles.deleteBtnText}>🗑</Text>
                        </TouchableOpacity>
                      </View>
                    </View>
                  ))}
                </View>
              )}
            </View>
          ))}
        </View>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0f0f1a' },
  content: { padding: 20, paddingBottom: 40 },
  loading: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: '#0f0f1a' },
  loadingText: { color: '#888' },
  title: { fontSize: 28, fontWeight: '700', color: '#fff', marginBottom: 20 },
  subjectCard: {
    backgroundColor: '#1a1a2e',
    borderRadius: 16,
    marginBottom: 16,
    overflow: 'hidden',
  },
  subjectHeader: { padding: 16 },
  subjectTitleRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
  },
  subjectTitle: { fontSize: 18, fontWeight: '700', color: '#fff' },
  subjectPercent: { fontSize: 16, fontWeight: '700', color: '#7c6af7' },
  progressBarBg: {
    height: 6,
    backgroundColor: '#0f0f1a',
    borderRadius: 3,
    overflow: 'hidden',
  },
  progressBarFill: {
    height: '100%',
    backgroundColor: '#7c6af7',
    borderRadius: 3,
  },
  chapterContainer: { borderTopWidth: 1, borderTopColor: '#0f0f1a' },
  chapterHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 14,
    paddingLeft: 16,
  },
  chapterIcon: { color: '#555', marginRight: 10, fontSize: 12 },
  chapterTitle: { flex: 1, fontSize: 15, color: '#ccc', fontWeight: '600' },
  chapterMeta: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  chapterPercent: { fontSize: 13, color: '#7c6af7', fontWeight: '700' },
  taskCount: { fontSize: 12, color: '#555' },
  chapterProgressBg: {
    height: 3,
    backgroundColor: '#0f0f1a',
    marginHorizontal: 16,
    borderRadius: 2,
    overflow: 'hidden',
  },
  chapterProgressFill: {
    height: '100%',
    backgroundColor: '#7c6af7',
    borderRadius: 2,
  },
  taskList: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 12 },
  noTasks: { color: '#555', fontSize: 13, textAlign: 'center', paddingVertical: 8 },
  taskRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#0f0f1a22',
    gap: 10,
  },
  taskStatusBtn: { padding: 4 },
  taskStatusIcon: { fontSize: 22 },
  taskTitle: { flex: 1, fontSize: 14, color: '#ddd' },
  taskDone: { textDecorationLine: 'line-through', color: '#666' },
  taskActions: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  statusBadge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6 },
  statusBadgeText: { fontSize: 10, fontWeight: '700' },
  deleteBtn: { padding: 4 },
  deleteBtnText: { fontSize: 16 },
});

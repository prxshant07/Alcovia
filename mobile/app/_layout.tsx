// studyapp/mobile/app/_layout.tsx
import { Tabs } from 'expo-router';
import { Text } from 'react-native';
import { AppProvider } from '../src/shared/hooks/useApp';

export default function RootLayout() {
  return (
    <AppProvider>
      <Tabs
        screenOptions={{
          headerShown: false,
          tabBarStyle: { backgroundColor: '#1a1a2e', borderTopColor: '#ffffff11' },
          tabBarActiveTintColor: '#7c6af7',
          tabBarInactiveTintColor: '#555',
        }}
      >
        <Tabs.Screen
          name="focus"
          options={{ title: 'Focus', tabBarIcon: () => <Text>⏱</Text> }}
        />
        <Tabs.Screen
          name="syllabus"
          options={{ title: 'Syllabus', tabBarIcon: () => <Text>📚</Text> }}
        />
        <Tabs.Screen
          name="dev"
          options={{ title: 'Dev', tabBarIcon: () => <Text>🛠</Text> }}
        />
      </Tabs>
    </AppProvider>
  );
}
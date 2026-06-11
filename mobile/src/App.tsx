import React from 'react';
import { NavigationContainer } from '@react-navigation/native';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { Text } from 'react-native';
import { AppProvider } from '../shared/hooks/useApp';
import { FocusScreen } from '../features/focus/FocusScreen';
import { SyllabusScreen } from '../features/syllabus/SyllabusScreen';
import { DevPanel } from '../features/devpanel/DevPanel';

const Tab = createBottomTabNavigator();

export default function App() {
  return (
    <AppProvider>
      <NavigationContainer>
        <Tab.Navigator
          screenOptions={{
            headerShown: false,
            tabBarStyle: {
              backgroundColor: '#1a1a2e',
              borderTopColor: '#ffffff11',
            },
            tabBarActiveTintColor: '#7c6af7',
            tabBarInactiveTintColor: '#555',
          }}
        >
          <Tab.Screen
            name="Focus"
            component={FocusScreen}
            options={{ tabBarIcon: ({ color }) => <Text style={{ fontSize: 20 }}>⏱</Text> }}
          />
          <Tab.Screen
            name="Syllabus"
            component={SyllabusScreen}
            options={{ tabBarIcon: ({ color }) => <Text style={{ fontSize: 20 }}>📚</Text> }}
          />
          <Tab.Screen
            name="Dev"
            component={DevPanel}
            options={{ tabBarIcon: ({ color }) => <Text style={{ fontSize: 20 }}>🛠</Text> }}
          />
        </Tab.Navigator>
      </NavigationContainer>
    </AppProvider>
  );
}

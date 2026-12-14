import Ionicons from '@expo/vector-icons/Ionicons';
import { DarkTheme, NavigationContainer, useIsFocused } from '@react-navigation/native';
import { createNativeStackNavigator, type NativeStackScreenProps } from '@react-navigation/native-stack';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, BackHandler, Pressable, StatusBar, StyleSheet, Text, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider, SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { MobileProvider, useMobile } from './context';
import { FeedScreen } from './FeedScreen';
import { LibraryScreen, type OpenQueue } from './LibraryScreen';
import { homeSessionKey, type HomeChannel, type Scope, type Session } from './model';
import { colors, ui } from './ui';
import { HistoryScreen } from './HistoryScreen';
import { SettingsScreen } from './SettingsScreen';
import { feedFooterHeight } from './layout';
import { MoreScreen } from './MoreScreen';
import { SwipeBack } from './SwipeBack';
import { MeScreen } from './MeScreen';
import { syncLibrary } from './sync-engine';
import { readSyncSettings } from './sync-settings';

type PlaybackQueue = { session: Session; scope: Scope; title: string };
type Routes = { Main: undefined; Work: PlaybackQueue; Search: undefined; More: undefined; History: undefined; Settings: undefined };
const Stack = createNativeStackNavigator<Routes>();
const navigationTheme = { ...DarkTheme, colors: { ...DarkTheme.colors, background: colors.background, card: colors.background } };
const swipeOptions = { fullScreenGestureEnabled: true, gestureEnabled: true, fullScreenGestureShadowEnabled: false, animationMatchesGesture: true };
export default function MobileApp() {
  return <GestureHandlerRootView style={{ flex: 1, backgroundColor: colors.background }}><SafeAreaProvider style={{ flex: 1, backgroundColor: colors.background }}><MobileProvider>
    <AutoSync /><RootNavigator />
  </MobileProvider></SafeAreaProvider></GestureHandlerRootView>;
}
// 启动后静默同步：只在开启自动同步、且能发现电脑时动作，失败不打扰。
function AutoSync() {
  const { store, changed } = useMobile();
  useEffect(() => {
    const timer = setTimeout(() => {
      void (async () => {
        const settings = await readSyncSettings();
        if (!settings.enabled) return;
        const result = await syncLibrary(store);
        if (result.status === 'synced') changed();
      })().catch(() => undefined);
    }, 1500);
    return () => clearTimeout(timer);
  }, [store]);
  return null;
}
function RootNavigator() {
  const { epoch } = useMobile();
  return <NavigationContainer key={epoch} theme={navigationTheme}><Stack.Navigator initialRouteName="Main" screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.background }, animation: 'slide_from_right' }}>
    <Stack.Screen name="Main" component={Main} /><Stack.Screen name="Work" component={WorkDetail} /><Stack.Screen name="Search" component={Search} options={swipeOptions} /><Stack.Screen name="More" component={More} options={swipeOptions} /><Stack.Screen name="History" component={History} /><Stack.Screen name="Settings" component={Settings} />
  </Stack.Navigator></NavigationContainer>;
}
function Main({ navigation }: NativeStackScreenProps<Routes, 'Main'>) {
  const insets = useSafeAreaInsets(); const focused = useIsFocused();
  const { preferences, ready, pick, importing, importVersion, store, initialTab } = useMobile(); const { counts } = store;
  const [tab, setTab] = useState<'home' | 'me'>(initialTab); const [channel, setChannel] = useState<HomeChannel>(preferences.channel); const [overlay, setOverlay] = useState(false);
  // 偏好设置是异步读取的：就绪后只对齐一次，之后用户在频道栏的切换不再被覆盖。
  const channelApplied = useRef(false);
  useEffect(() => {
    if (!ready || channelApplied.current) return;
    channelApplied.current = true;
    setChannel(preferences.channel);
  }, [ready, preferences.channel]);
  const [temporaryClear, setTemporaryClear] = useState(false);
  // 双指捏放带出来的清屏：也要让底部导航让位，画面才真的铺满。
  const [pinchClear, setPinchClear] = useState(false);
  // 横屏观看页盖在最上层：底部导航也得让开，不然会露在横屏页底下。
  const [fullscreen, setFullscreen] = useState(false);
  const [homeQueue, setHomeQueue] = useState<(PlaybackQueue & { launch: number }) | null>(null);
  // 从「我」点进去的播放，第一次返回回「我」；之后这一层就不再拦返回键，
  // 免得在「我」和「首页」之间来回弹、退不出去。
  const [queueBackUsed, setQueueBackUsed] = useState(false);
  // 从「我」点进去之前停在哪个频道：退回来要回到原来的频道，不能永远落在「全部」。
  const channelRef = useRef(channel); channelRef.current = channel;
  const returnChannel = useRef<HomeChannel>(preferences.channel);
  const open = useCallback<OpenQueue>((session, scope, title) => navigation.push('Work', { session, scope, title }), [navigation]);
  const playOnHome = useCallback<OpenQueue>((session, scope, title) => {
    const queue = session.index > 0 ? { ...session, ids: session.ids.slice(session.index), index: 0 } : session;
    returnChannel.current = channelRef.current;
    setHomeQueue(previous => ({ session: queue, scope, title, launch: (previous?.launch ?? 0) + 1 }));
    setQueueBackUsed(false);
    setChannel(scope.source);
    setTab('home');
  }, []);
  const selectHomeChannel = useCallback((value: HomeChannel) => {
    setHomeQueue(null);
    setChannel(value);
  }, []);
  const search = useCallback(() => navigation.navigate('Search'), [navigation]);
  const importList = useCallback(async () => {
    const before = await counts().catch(() => ({ all: -1 })); const success = await pick();
    if (success && before.all === 0) { setTab('home'); selectHomeChannel('recommendation'); }
  }, [counts, pick, selectHomeChannel]);
  useEffect(() => {
    if (!focused || tab !== 'me') return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => { setTab('home'); return true; }); return () => subscription.remove();
  }, [focused, tab]);
  const clear = tab === 'home' && preferences.clear;
  const footerVisible = tab === 'me' || !clear && !temporaryClear && !pinchClear && !overlay && !fullscreen;
  const footerHeight = feedFooterHeight(insets.bottom);
  const sessionKey = homeSessionKey(channel);
  const selectedQueue = homeQueue?.scope.source === channel ? homeQueue : null;
  const feedKey = selectedQueue ? `${sessionKey}:${selectedQueue.launch}` : channel === 'recommendation' ? `${sessionKey}:${importVersion}` : sessionKey;
  if (!ready) return <SafeAreaView style={ui.screen}><ActivityIndicator color="#fff" style={{ flex: 1 }} /></SafeAreaView>;
  return <View style={[ui.screen, { backgroundColor: tab === 'home' && !overlay ? '#000' : '#151723' }]}>
    <StatusBar barStyle="light-content" hidden={(clear || temporaryClear) && focused && tab === 'home'} />
    <View collapsable={false} pointerEvents="box-none" style={styles.main}>
      <View style={[StyleSheet.absoluteFill, { display: tab === 'home' ? 'flex' : 'none' }]}><FeedScreen key={feedKey}
        channel={channel} initial={selectedQueue?.session} scope={selectedQueue?.scope} title={selectedQueue?.title}
        sessionKey={sessionKey} visible={tab === 'home'} onChannel={selectHomeChannel} onChoosePlaylist={() => setTab('me')}
        onBack={selectedQueue && !queueBackUsed ? () => { setQueueBackUsed(true); setHomeQueue(null); setChannel(returnChannel.current); setTab('me'); } : undefined}
        bottomInset={clear || pinchClear ? 0 : footerHeight} onImport={() => void importList()} onOpen={open} onOverlay={setOverlay} onTemporaryClear={setTemporaryClear} onClearScreen={setPinchClear} onFullscreen={setFullscreen} /></View>
      <SafeAreaView pointerEvents={tab === 'me' ? 'auto' : 'none'} accessibilityElementsHidden={tab !== 'me'} importantForAccessibility={tab === 'me' ? 'auto' : 'no-hide-descendants'} edges={['top','left','right']} style={[StyleSheet.absoluteFill, { bottom: footerHeight, opacity: tab === 'me' ? 1 : 0, zIndex: tab === 'me' ? 1 : -1 }]}><MeScreen visible={tab === 'me' && focused} onOpen={playOnHome} onImport={() => void importList()} onSearch={search} onMore={() => navigation.navigate('More')} /></SafeAreaView>
    </View>
    {footerVisible && <View style={[styles.footer, { position: 'absolute', bottom: 0, left: 0, right: 0, height: footerHeight, paddingBottom: Math.max(8, insets.bottom), paddingLeft: insets.left, paddingRight: insets.right }]}>
      <Pressable accessibilityRole="tab" accessibilityState={{ selected: tab === 'home' }} style={styles.tab} onPress={() => setTab('home')}><Text style={[styles.tabText, tab === 'home' && styles.selected]}>首页</Text></Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel="导入清单" disabled={importing} style={styles.tab} onPress={() => void importList()}><View style={styles.importButton}><Ionicons name="add" size={26} color="#fff" /></View></Pressable>
      <Pressable accessibilityRole="tab" accessibilityState={{ selected: tab === 'me' }} style={styles.tab} onPress={() => setTab('me')}><Text style={[styles.tabText, tab === 'me' && styles.selected]}>我</Text></Pressable>
    </View>}
  </View>;
}
function WorkDetail({ navigation, route }: NativeStackScreenProps<Routes, 'Work'>) {
  const { preferences, pick } = useMobile();
  const open = useCallback<OpenQueue>((session, scope, title) => navigation.push('Work', { session, scope, title }), [navigation]);
  return <View style={ui.screen}>
    <StatusBar barStyle="light-content" hidden={preferences.clear} />
    <FeedScreen sessionKey={`detail:${route.key}`} initial={route.params.session} scope={route.params.scope} title={route.params.title}
      onOpen={open} onBack={() => navigation.goBack()} onImport={() => { void pick(); }} />
  </View>;
}
function History({ navigation }: NativeStackScreenProps<Routes, 'History'>) {
  const open = useCallback<OpenQueue>((session, scope, title) => navigation.push('Work', { session, scope, title }), [navigation]);
  return <SafeAreaView edges={['top','bottom','left','right']} style={ui.screen}><StatusBar barStyle="light-content" hidden={false} /><HistoryScreen onBack={() => navigation.goBack()} onOpen={open} /></SafeAreaView>;
}
function Settings({ navigation }: NativeStackScreenProps<Routes, 'Settings'>) {
  return <SafeAreaView edges={['top','bottom','left','right']} style={ui.screen}><StatusBar barStyle="light-content" hidden={false} /><SettingsScreen onBack={() => navigation.goBack()} /></SafeAreaView>;
}
function Search({ navigation }: NativeStackScreenProps<Routes, 'Search'>) {
  const { pick } = useMobile(); const focused = useIsFocused();
  const open = useCallback<OpenQueue>((session, scope, title) => navigation.push('Work', { session, scope, title }), [navigation]);
  return <SwipeBack onBack={() => navigation.goBack()}><SafeAreaView edges={['top','bottom','left','right']} style={ui.screen}><StatusBar barStyle="light-content" hidden={false} /><LibraryScreen searchOnly visible={focused} onBack={() => navigation.goBack()} onOpen={open} onImport={() => { void pick(); }} /></SafeAreaView></SwipeBack>;
}
function More({ navigation }: NativeStackScreenProps<Routes, 'More'>) {
  const { pick } = useMobile(); const focused = useIsFocused();
  const open = useCallback<OpenQueue>((session, scope, title) => navigation.push('Work', { session, scope, title }), [navigation]);
  return <SwipeBack onBack={() => navigation.goBack()}><SafeAreaView edges={['top','bottom','left','right']} style={ui.screen}><StatusBar barStyle="light-content" hidden={false} /><MoreScreen visible={focused} onBack={() => navigation.goBack()} onOpen={open} onImport={() => { void pick(); }} onManage={page => navigation.navigate(page === 'history' ? 'History' : 'Settings')} /></SafeAreaView></SwipeBack>;
}
const styles = StyleSheet.create({
  main: { flex: 1 },
  footer: { zIndex: 20, elevation: 20, flexDirection: 'row', alignItems: 'center', backgroundColor: '#161616', borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: '#252525' },
  tab: { flex: 1, height: 50, alignItems: 'center', justifyContent: 'center' },
  tabText: { color: '#999', fontSize: 18, lineHeight: 24, fontWeight: '600' },
  selected: { color: '#fff', fontWeight: '700' },
  importButton: { width: 38, height: 30, borderWidth: 2.2, borderColor: '#fff', borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
});

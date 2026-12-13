import Ionicons from '@expo/vector-icons/Ionicons';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { ContinueCard } from './ContinueCard';
import { FolderSheet } from './FolderSheet';
import { useMobile } from './context';
import type { OpenQueue } from './LibraryScreen';
import { homeChannels } from './model';
import { Button, PageHeader, ui } from './ui';

export function MoreScreen({ onBack, onManage, onImport, onOpen, visible }: { onBack: () => void; onManage: (page: 'history' | 'settings') => void; onImport: () => void; onOpen: OpenQueue; visible: boolean }) {
  const [folders, setFolders] = useState(false);
  const { preferences, setPreferences } = useMobile();
  const links = [
    { label: '观看历史', icon: 'time-outline' as const, action: () => onManage('history') },
    { label: '管理收藏夹', icon: 'folder-outline' as const, action: () => setFolders(true) },
    { label: '导入清单', icon: 'download-outline' as const, action: onImport },
    { label: '设置', icon: 'settings-outline' as const, action: () => onManage('settings') },
  ];
  return <View style={ui.screen}><PageHeader title="更多" back={onBack} /><ScrollView contentContainerStyle={{ paddingBottom: 30 }}>
    <ContinueCard visible={visible} onOpen={onOpen} />
    {links.map(link => <Pressable key={link.label} accessibilityRole="button" onPress={link.action} style={styles.link}><Ionicons name={link.icon} size={23} color="#eee" /><Text style={[ui.text, { flex: 1, fontSize: 16 }]}>{link.label}</Text><Ionicons name="chevron-forward" size={19} color="#888" /></Pressable>)}
    <View style={styles.block}>
      <Text style={styles.blockTitle}>打开 App 默认进入</Text>
      <View style={styles.chips}>{homeChannels.map(([key, label]) => <Button key={key} title={label} selected={preferences.channel === key} onPress={() => { void setPreferences({ channel: key }); }} />)}</View>
      <Text style={ui.muted}>下次打开 App 时生效；在首页顶部点频道仍可随时切换。</Text>
    </View>
  </ScrollView>{folders && <FolderSheet manage onClose={() => setFolders(false)} />}</View>;
}
const styles = StyleSheet.create({ link: { marginHorizontal: 20, minHeight: 64, flexDirection: 'row', alignItems: 'center', gap: 16, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: '#ffffff12' }, block: { marginTop: 18, paddingHorizontal: 20, gap: 10 }, blockTitle: { color: '#a9acb6', fontSize: 13 }, chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 } });
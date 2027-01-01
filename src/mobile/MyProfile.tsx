import Ionicons from '@expo/vector-icons/Ionicons';
import { useRef, useState, type ComponentRef } from 'react';
import { Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { AccountPicker } from './AccountPicker';
import { useMobile } from './context';
import { NameEditor } from './NameEditor';
import { meColors as c } from './me-theme';

export function MyProfile({ onSearch, onMore }: { onSearch?: () => void; onMore?: () => void }) {
  const { nickname, rename } = useMobile();
  const { width } = useWindowDimensions();
  const [editing, setEditing] = useState(false);
  const [anchor, setAnchor] = useState<{ top: number; right: number } | null>(null);
  const button = useRef<ComponentRef<typeof View>>(null);
  function switchAccount() {
    button.current?.measureInWindow((_x, y, _w, h) => {
      setAnchor({ top: y + h + 8, right: Math.max(12, width - 336) });
    });
  }
  return <View style={styles.profile}>
    <Pressable style={styles.avatar} accessibilityRole="button" accessibilityLabel="编辑本机 ID" onPress={() => setEditing(true)}>
      <Ionicons name="person" size={24} color={c.accentText} />
    </Pressable>
    <Pressable style={styles.nameButton} accessibilityRole="button" accessibilityLabel={`编辑本机 ID，当前为 ${nickname}`} onPress={() => setEditing(true)}>
      <Text numberOfLines={1} style={styles.name}>{nickname}</Text>
    </Pressable>
    <Pressable ref={button} style={styles.switcher} accessibilityRole="button" accessibilityLabel="切换本机账号" accessibilityState={{ expanded: Boolean(anchor) }} onPress={switchAccount}>
      <Ionicons name="chevron-down" size={17} color={c.secondary} />
    </Pressable>
    <View style={styles.spacer} />
    {onSearch && <Pressable accessibilityRole="button" accessibilityLabel="搜索我的内容" onPress={onSearch} style={styles.action}>
      <Ionicons name="search-outline" size={23} color={c.text} />
    </Pressable>}
    {onMore && <Pressable accessibilityRole="button" accessibilityLabel="更多" onPress={onMore} style={styles.action}>
      <Ionicons name="menu-outline" size={26} color={c.text} />
    </Pressable>}
    {editing && <NameEditor value={nickname} onSave={rename} onClose={() => setEditing(false)} />}
    {anchor && <AccountPicker anchor={anchor} onClose={() => setAnchor(null)} />}
  </View>;
}
const styles = StyleSheet.create({
  profile: { flexDirection: 'row', alignItems: 'center', paddingLeft: 16, paddingRight: 6, paddingVertical: 12 },
  avatar: { width: 44, height: 44, borderRadius: 22, backgroundColor: c.accentSoft, alignItems: 'center', justifyContent: 'center' },
  nameButton: { flexShrink: 1, minHeight: 44, justifyContent: 'center', marginLeft: 12 },
  name: { fontSize: 21, fontWeight: '700', color: c.text },
  switcher: { width: 38, height: 44, alignItems: 'center', justifyContent: 'center' },
  spacer: { flex: 1 },
  action: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
});
